# 03 — Guard program spec

Pinocchio program; all Phoenix calls via `phoenix_rise::ix::cpi::phoenix::*` with `invoke_signed` using the guard authority PDA. Proven pattern: `programs/example-program/src/guarded.rs` in the gate patch.

## PDAs
| PDA | seeds | purpose |
|---|---|---|
| Guard authority | `["guard", trader_account]` | Phoenix position authority for that trader account; signs CPIs. (Matches gate test.) |
| Limits | `["limits", trader_account]` | the owner's rules + live counters |
| Caller | `["caller", trader_account, caller_pubkey]` | allowlisted key (agent, operator, copy engine) + its own sub-caps |
| CopyLink | `["copy", trader_account, leader_trader_account]` | follow relationship |
| Operator | `["operator", operator_pubkey]` | operator profile, builder code, fee |
| Config | `["config"]` | program admin-free config (pause flag owned by nobody; constants only) |

## State
```rust
struct Limits {
  version: u8,
  owner: Pubkey,                 // trader wallet or smart-account vault
  trader_account: Pubkey,
  allowed_markets: [u64; 16],    // asset ids; 0 = empty slot; empty list = none allowed
  max_base_lots_per_order: [u64;16], // per market
  max_notional_usd: u64,         // per order, in quote lots
  max_position_notional_usd: u64,
  price_band_bps: u16,           // max deviation of limit/worst price vs mark
  max_leverage_x100: u16,
  daily_loss_budget_quote: u64,  // max drop in equity per rolling window
  loss_window_secs: u32,         // default 86_400
  window_start_ts: i64,
  window_start_equity: i64,      // equity snapshot at window start (from Hawkeye)
  weekend_mode: u8,              // 0 off, 1 block risk-increase, 2 reduced caps
  weekend_max_leverage_x100: u16,
  cooloff_after_liq_secs: u32,   // optional cool-off module; 0 = off
  cooloff_until_ts: i64,
  pending: PendingChange,        // loosening queued with delay
  loosen_delay_secs: u32,        // default 72h for follower accounts, 24h for owners' own
  paused: u8,                    // owner kill switch
  total_allowed: u64, total_refused: u64,
}
struct PendingChange { kind: u8, value: [u8; 64], ready_ts: i64 }
struct Caller { key: Pubkey, role: u8 /*agent|operator|copy_engine*/, max_notional_usd: u64, expires_ts: i64 }
struct CopyLink { follower_trader: Pubkey, leader_trader: Pubkey, size_ratio_bps: u16, max_loss_quote: u64, start_equity: i64, active: u8 }
struct Operator { authority: Pubkey, builder_code: Pubkey, fee_bps: u16, name: [u8; 32] }
```

## Instructions
| ix | signer | does |
|---|---|---|
| `init_limits` | owner | create Limits with initial (tight) rules |
| `tighten_limits` | owner | apply immediately (any change that only reduces risk) |
| `queue_loosen` | owner | queue a loosening; `ready_ts = now + loosen_delay` |
| `apply_pending` | anyone | applies queued change after `ready_ts` |
| `register_caller` / `remove_caller` | owner | allow an agent/operator/copy-engine key with sub-caps and expiry |
| `guarded_market_order` | allowed caller | run checks → CPI `PlaceMarketOrder` signed by guard PDA |
| `guarded_limit_order` | allowed caller | run checks → CPI `PlaceLimitOrder` |
| `guarded_cancel` | allowed caller or owner | CPI cancel (always allowed — reducing risk is never blocked) |
| `guarded_reduce_only` | allowed caller | close/reduce; allowed even when paused/weekend/cool-off |
| `follow` / `unfollow` | follower owner | create/close CopyLink, snapshot `start_equity` |
| `register_operator` | operator | create Operator with builder code + fee |
| `pause` / `unpause` | owner | kill switch (unpause is a loosening → delay) |
| `revoke` | owner | mark paused, close callers; owner then re-delegates Phoenix authority to self |
| `snapshot_equity` | anyone | roll the loss window: read Hawkeye margin, reset window |

## Checks, in order (each refusal = error + event)
1. Caller allowed and not expired (6002); account not paused (6003).
2. Market in allowlist (6004).
3. Size ≤ per-market cap and notional ≤ caps, incl. caller sub-cap (6001 size, 6005 notional).
4. Price band: worst acceptable price vs mark ≤ `price_band_bps` (6006). Market orders must carry a price limit.
5. Post-trade leverage ≤ cap (6007) — from Hawkeye margin view.
6. Loss budget: current equity ≥ window_start_equity − budget (6008); CopyLink max loss (7001).
7. Weekend mode (6009) — see `07-WEEKEND-MODE.md`.
8. Cool-off active (6010) — optional module.
Risk-reducing orders (reduce-only, cancels) skip 3–8.

## Errors
| code | name |
|---|---|
| 6001 | OverSizeCap (gate-tested) |
| 6002 | CallerNotAllowed |
| 6003 | Paused |
| 6004 | MarketNotAllowed |
| 6005 | OverNotional |
| 6006 | OutsidePriceBand |
| 6007 | OverLeverage |
| 6008 | LossBudgetHit |
| 6009 | WeekendRiskBlocked |
| 6010 | CoolOffActive |
| 6011 | LoosenNotReady |
| 6012 | BadGuardPda |
| 7001 | CopyMaxLossHit |
| 7002 | CopyLinkInactive |
| 8001 | EscapeNotAuthorized |

## Events (logged via `sol_log_data`, decoded by indexer)
`OrderAllowed{trader, caller, market, side, base_lots, price, ts}`, `OrderRefused{trader, caller, market, code, ts}`, `LimitsChanged`, `LoosenQueued`, `Followed`, `Unfollowed`, `Paused`, `Revoked`, `EquitySnapshot`.

## Builder fee passthrough
Operator/copy orders go through Flight builder accounts (see `close-position-and-withdraw` example's `_with_builders` variant). The guard passes the operator's/leader's builder code untouched and never takes a fee itself.

## Verified while building (section 1, 2026-12-05; details in `10-TESTING.md`)
- Mark price inside a CPI: Hawkeye `ViewBbo` return data (`mark_price_ticks`, `index_price_ticks`, last-updated slots, best bid/ask). Use the slot for staleness.
- Limit order + cancel via PDA authority: both work and are tested.
- Compute for checks + Hawkeye reads + CPI: 211,808 CU worst-case prototype path (limit 1.4M).
- Errors are enforced against the table above by `programs/guard/tests/spec.rs` (it parses this file).

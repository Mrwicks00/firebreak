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
| Exit | `["exit", owner]` | escape-hatch exit authority: Phoenix authority of an opt-in trader account; holds `home`, queued home change, delay (docs/08) |
| Config | `["config"]` | program admin-free config (pause flag owned by nobody; constants only) |

## State
```rust
struct Limits {
  version: u8,
  owner: Pubkey,                 // trader wallet or smart-account vault
  trader_account: Pubkey,
  allowed_markets: [u64; 16],    // asset ids. A slot is occupied iff its max_base_lots_per_order > 0 (asset id 0 is a real market); no occupied slot = nothing allowed
  max_base_lots_per_order: [u64;16], // per market; 0 = empty slot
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
// An isolated link (follow_isolated) is LEN + CopyLinkExt bytes; follow links stay LEN and are read exactly as before.
struct CopyLinkExt { child_trader: Pubkey, child_subaccount_index: u8, isolated: u8, funded_quote: u64, pending_top_up: u64, top_up_ready_ts: i64 }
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
| `escape_enable` (18) | owner | opt in: bind exit PDA + home wallet (delay >= 24h), delegate Phoenix position authority to the guard PDA |
| `escape_deposit` (19) | owner | vault token account -> Phoenix deposit, signed by the exit PDA |
| `escape_withdraw` (20) | owner or keeper (role 3) | Phoenix withdraw to the vault, forwarded to `home`'s token account in the same tx (8001 / 8002); keeper path also pauses |
| `trigger_cooloff` (24) | anyone | start the cool-off when Hawkeye shows the account liquidatable or equity below the open loss window's budget (6015 otherwise); never shortens a running one |
| `follow_isolated` (28) | owner | copy in its own Phoenix box (docs/14): checks the child, records the link keyed by the PARENT |
| `queue_top_up` (29) | owner | record money the wallet added to a box; a loosening, waits the owner's delay (orders get 7004 meanwhile) |
| `apply_top_up` (30) | anyone | after the delay, raise the link's funded amount, max loss and start equity (6011 before) |
| `unfollow_isolated` (31) | owner | close an isolated link, rent to the owner (the wallet closes and sweeps the box itself) |
| `set_event_risk` (27) | owner or role-4 signaler | open/extend an event-risk window (clamped to the owner's cap, never shortened) |
| `set_pyth` (25) / `apply_pyth` (26) | owner / anyone | configure the Pyth cross-check (stricter = at once, looser or off = after the loosen delay, 6011 early) |
| `escape_home_queue` (21) / `escape_home_apply` (22) / `escape_home_cancel` (23) | owner / anyone (after delay, 8003) / owner | delayed home-wallet change |

## Section 3 implementation notes (2026-12-05)
- Instruction data = 1-byte tag + borsh params (tags in `programs/guard/src/ix/mod.rs`). No 8-byte hashed discriminators (saves CU).
- A refusal returns the error and logs an `OrderRefused` event; the failed tx reverts state, so `total_refused` can never be incremented on-chain. It is kept for layout stability and stays 0; count refusals from events.
- Checks 5 (leverage) and the per-position notional cap run **after** the Phoenix CPI using Hawkeye `ViewMargin` + `ViewMarginForAsset`; a breach returns the error and the whole transaction (including the order) reverts. Leverage is the traded market's position value over account equity (other markets' exposure is not summed).
- Loss window: starts unset (`window_start_ts = 0`); the first guarded order or `snapshot_equity` opens it. It rolls only when `loss_window_secs` have elapsed.
- One pending change at a time. `tighten_limits` and `cancel_pending` clear it. Kinds: SET_MARKET(asset,cap), MAX_NOTIONAL, MAX_POSITION_NOTIONAL, PRICE_BAND, MAX_LEVERAGE, LOSS_BUDGET, LOSS_WINDOW (shorter = looser), WEEKEND_MODE, WEEKEND_MAX_LEV, COOLOFF (shorter = looser), LOOSEN_DELAY (shorter = looser), UNPAUSE.
- `tighten_limits` takes a full new rule set and refuses (6011 LoosenNotReady) if any field is looser: use `queue_loosen`. Weekend strictness: off < reduced(2) < block(1).
- Caller `max_notional_usd = 0` means no extra sub-cap; `expires_ts = 0` means no expiry.
- Market orders must carry a price limit (else 6006). `guarded_reduce_only` forces Phoenix `OrderFlags::ReduceOnly` itself and skips checks 3-8; cancels and reduce-only stay allowed when paused.
- Mark freshness: `MAX_MARK_AGE_SLOTS = 40`, below Phoenix's own limit (its margin views fail between 40 and 60 slots in the local fixture). Freshness and the band run right after the mark read and before any margin read; a Phoenix `OracleMarkPriceUnavailable` (12289) from the margin read is mapped to 6013 with an event.
- Pipeline stages: static checks (paused, market, size, notional) -> mark read -> freshness + band -> margin read -> loss window + loss budget -> Phoenix CPI -> post-trade position cap + leverage.
- Open design question (reduce-only): `guarded_reduce_only` skips the price band (spec: reduce-only skips 3-8), so a compromised caller key could flatten a position at any price. Phoenix's ReduceOnly flag stops it growing risk, but not from giving away slippage. Decide whether to apply the band to reduce-only calls that carry a price.
- To reduce an account that is already over its leverage cap, use `guarded_reduce_only`: a normal `guarded_market_order` is checked for leverage after the trade and refuses.
- Weekend (6009) and cool-off (6010) checks are wired in sections 4 and 9.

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
| 6002 | CallerNotAllowed (also: a keeper trying to open risk) |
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
| 6013 | MarkPriceStale (mark older than `MAX_MARK_AGE_SLOTS`, so the band cannot be verified) |
| 6014 | LoosenDelayTooShort (`follow` needs the follower's loosen delay >= 72h) |
| 6015 | CoolOffNotWarranted (`trigger_cooloff` when the module is off or no verified trigger) |
| 6016 | PythDrift (Phoenix mark differs from the Pyth price by more than `max_drift_bps` while the session is closed) |
| 6017 | PythUnavailable (cross-check on but no usable Pyth price: missing accounts, wrong feed or owner, stale, low confidence) |
| 6018 | EventRiskOff (event-risk signal sent while the owner has the module off) |
| 6019 | NotIsolatedChild (a copy-engine order carries an isolated link but targets the parent / a non-child account) |
| 6020 | ChildMismatch (the isolated link belongs to a different child of this wallet than the account the order targets) |
| 7001 | CopyMaxLossHit |
| 7002 | CopyLinkInactive |
| 7003 | CopyBuilderMissing (link carries a leader fee but the order has no Flight builder accounts) |
| 7004 | TopUpNotReady (a box topped up by its owner is still inside the loosen delay; the copy engine may not trade it yet) |
| 8001 | EscapeNotAuthorized (signer is neither owner nor registered keeper) |
| 8002 | WrongDestination (not a token account of `exit.home` with the vault's mint) |
| 8003 | HomeChangeNotReady (delay not over, or nothing queued) |
| 8004 | EscapeDelayTooShort (home change delay < 24h at enable) |

## Events (logged via `sol_log_data`, decoded by indexer)
`OrderAllowed{trader, caller, market, side, base_lots, price, ts}`, `OrderRefused{trader, caller, market, code, ts}`, `LimitsChanged`, `LoosenQueued`, `Followed`, `Unfollowed`, `Paused`, `Revoked`, `EquitySnapshot`, `IsolatedOpened` (tag 17), `TopUpQueued` (18), `TopUpApplied` (19).

## Builder fee passthrough
Operator/copy orders go through Flight builder accounts (see `close-position-and-withdraw` example's `_with_builders` variant). The guard passes the operator's/leader's builder code untouched and never takes a fee itself.

## Verified while building (section 1, 2026-12-05; details in `10-TESTING.md`)
- Mark price inside a CPI: Hawkeye `ViewBbo` return data (`mark_price_ticks`, `index_price_ticks`, last-updated slots, best bid/ask). Use the slot for staleness.
- Limit order + cancel via PDA authority: both work and are tested.
- Compute for checks + Hawkeye reads + CPI: 211,808 CU worst-case prototype path (limit 1.4M).
- Errors are enforced against the table above by `programs/guard/tests/spec.rs` (it parses this file).

### Section 4 implementation notes
- Weekend "closed" = Phoenix asset flags `is_commodity && is_commodities_after_hours` in the perp asset map (account 6, must be Phoenix-owned). `reopen` is not closed.
- Check 7 (6009, mode 1) runs right after the loss check. Mode 2 halves `price_band_bps` in the band check and uses `min(max_leverage, weekend_max_leverage)` in the post-trade leverage check.
- `guarded_reduce_only`: owner = no band; registered caller must send a price inside the band (fresh mark required), else 6006 / 6013.
- Gap: leverage is checked for the traded market only (Hawkeye's ViewMargin has no account-wide notional).

### Section 5 implementation notes
- `follow` (tag 15): owner signs in the caller slot of the usual account layout, then `[copy_link (w), system_program]` after the Phoenix tail. It snapshots Hawkeye effective equity as `start_equity`. Terms: ratio 1..=50_000 bps, max loss > 0, leader != follower. The follower's `loosen_delay_secs` must already be >= 72h (`DEFAULT_FOLLOWER_LOOSEN_DELAY_SECS`); raising it is a tightening, so the owner does that first. A shorter delay refuses with 6014 `LoosenDelayTooShort` (logged by name; `follow` is not an order, so no `OrderRefused` event). Following the same leader twice fails (link exists); re-follow after `unfollow`.
- `unfollow` (tag 16): owner closes the link, rent returns, `Unfollowed` event.
- A caller with role `copy_engine` must pass its link as one optional trailing account on `guarded_market_order` / `guarded_limit_order`. Missing, not program-owned, not the `["copy", trader, leader]` PDA of this trader, or `active = 0` -> 7002 (with an event). Equity below `start_equity - max_loss_quote` -> 7001, checked right after the loss budget (6008) and before weekend (6009). Agent/operator callers ignore links. Reduce-only and cancels never need a link.
- The guard cannot see the leader's trades, so `size_ratio_bps` is stored for the engine and not enforced on-chain; the on-chain protection is the follower's own limits plus the max loss.
- The link's loss baseline is per link; a follower with several links must pass the matching link, and the engine can only choose among the owner's own links.

### Section 6 implementation notes
- `register_operator` (tag 17): operator signs, creates `["operator", operator_key]` with `builder_code` (the operator's Flight builder authority), `fee_bps` (<= 100, guard's own cap on top of Flight's) and a name; emits `OperatorRegistered` (event tag 10). **Immutable**: no update instruction, and a second registration of the same key fails. A customer who allowlists the key as a `ROLE_OPERATOR` caller therefore knows the price and the operator cannot raise it later; to change terms the operator registers a new key.
- Fee passthrough: an operator-role caller may append 8 accounts after the Phoenix tail: `[operator_pda, flight_program, flight_global_state, builder_authority, builder_trader_account (w), flight_builder_state, collateral_transfer_authority, collateral_permission (w)]`. With none, the order is a plain guarded order and pays no fee. With them, the guard checks the operator PDA, that `builder_authority == operator.builder_code`, the Flight program id and the three Flight PDAs, that the permission account is Phoenix-owned, then wraps the Phoenix order in Flight's `proxy_instruction_with_fee_override(Some(operator.fee_bps))`, signed by the guard PDA (Flight CPIs into Phoenix; position-authority path). Flight enforces its global cap and moves the fee as collateral to the builder's trader account. Every guard check (caller, size, notional, band, loss, weekend, leverage) runs exactly as for any order, and the fee comes out of the customer's equity so it counts toward their loss budget.
- Limit orders use the same wrapper. Cancel and reduce-only are never wrapped (no fee).
- The guard takes no fee itself.
- Section 5 follow-up: `follow` now refuses a short loosen delay with 6014 `LoosenDelayTooShort`.

### Copy orders pay the leader (added after section 6)
- The leader registers once with `register_operator` (builder + fee, immutable). At `follow` the follower names that registration (`leader_operator`, plus its PDA as a third extra account); the guard reads its fee and stores `leader_operator` and `fee_bps` in the `CopyLink` (`LEN` now 117). `Followed` carries both. All-zero `leader_operator` = no leader fee. The follower can name any registration; the app presents the leader's own.
- A copy-engine order for a link with a leader fee must carry `[copy_link, <8 builder accounts>]`. The guard validates the builder accounts against the stored registration (operator PDA, builder authority, Flight PDAs, `fee_bps` equal to the agreed fee) and wraps the order in Flight exactly like an operator order. Without the builder accounts the order is refused with 7003 `CopyBuilderMissing` (+ `OrderRefused`), so the engine cannot skip paying the leader or redirect the fee. Other guard checks apply unchanged.


### Section 8 implementation notes (escape hatch, docs/08)
- `Exit` state: owner, trader_account, home, pending_home, pending_ready_ts, home_delay_secs, bump (`Exit::LEN` = 141). Instruction tags 18-23; event tags 11 `EscapeEnabled`, 12 `EscapeExit`, 13 `EscapeRefused`, 14 `HomeChange` (kind 0 queued, 1 applied, 2 cancelled). Caller role 3 = keeper (`ROLE_KEEPER`); `register_caller` accepts it.
- `init_limits` accepts the signer's own exit PDA as the trader authority (otherwise an exit-authority trader could never get limits).
- `run_guarded` refuses a keeper with 6002 right after authorization; reduce-only and cancel stay open to any registered caller as before.
- The escape instructions need the Phoenix account tail with explicit counts (`global_trader_index_count`, `active_trader_buffer_count`) like the order path.

### Section 9 implementation notes: cool-off (docs/09 B)
- Check 8 (after weekend) in `pre_loss`: `cooloff_until_ts != 0 && now < cooloff_until_ts` -> 6010. `PreTrade` gained `now`. Reduce-only and cancels skip it like every other risk check.
- Event tag 15 `CoolOffStarted { trader, until_ts, reason (0 loss budget, 1 liquidatable), ts }`; instruction tag 24.
- A refused order reverts, so it cannot record a cool-off itself; `trigger_cooloff` is the separate, permissionless write. It fires only on what the program reads from Hawkeye: `is_liquidatable`, or equity below the *open* window's budget (a stale window never triggers). A liquidation that already happened is not provable on-chain, so it is not a trigger.

### Section 9 implementation notes: Pyth cross-check (docs/09 D)
- State: PDA `["pyth", trader_account]` = `PythConfig { trader_account, rules, pending, pending_ready_ts }` (`LEN` 696); `Limits.pyth_on` (u8, last field) tells the order path the check is mandatory, so omitting the accounts cannot skip it. Only `set_pyth` / `apply_pyth` change the flag.
- Order path: after the mark read, if `pyth_on` and Phoenix has the session closed, the order must end with `[pyth_config PDA, pyth price account]` (stripped from `ctx.extra` before the copy link / builder accounts are parsed). A market with no feed in the config is exempt. Refusals: 6017 (anything unusable, fail closed), 6016 (usable price, too far from the mark). Reduce-only and cancels never need it.
- Price account rules: owned by the Pyth receiver `rec5EKM…`, discriminator `22f123639d7ef4cd`, fully verified, feed id equal to the owner's configured id for that market, `publish_time` within `max_age_secs` and not >60 s in the future, confidence <= `max_conf_bps`, drift compared by cross-multiplication (exact). Phoenix mark in micro-USD = `ticks x tick_size x 10^base_lots_decimals` (checked against the SDK's `usdToTicks`).
- Verified against the real mainnet `Equity.US.NVDA/USD` push account (fixture `tests/fixtures/pyth_nvda_us_push.bin`, 134 bytes, read-only copy). That account was last published 2026-08-26, so nobody keeps it fresh: callers must post a fresh update (Pyth pull model) before the order.

### Section 9 implementation notes: event-risk mode (docs/09 A)
- Owner rules (in `Rules`, so they follow tighten-now / loosen-later): `event_max_leverage_x100` (0 = module off) and `event_window_cap_secs` (60 s..7 d). Runtime field `Limits.event_until_ts`.
- `set_event_risk` (tag 27) is callable by the owner or a **ROLE_EVENT (4)** caller. It sets `event_until_ts = max(current, min(requested, now + cap))`: it can only tighten, only for a bounded time, never shortens a running window, and expires by itself. 6018 when the module is off, 6002 for any other caller, invalid data for an end in the past.
- While `now < event_until_ts` the leverage cap is `min(max_leverage, weekend cap if closed, event cap)`. The check is in `effective_max_leverage_x100`, so it also bounds copy followers. Reduce-only and cancels are unaffected.
- ROLE_EVENT and ROLE_KEEPER can never add risk: the order path refuses both with 6002 (a test caught the event role missing from this check before it shipped).
- Pending-change kinds 13 (event leverage cap) and 14 (event window cap) exist for loosening through the delay.

### Isolated subaccounts (docs/14; gates in docs/10)
- `follow_isolated` takes the CHILD as `trader_account` (its Limits and guard PDA) plus `[copy_link, system_program, parent, operator?]`. The link is `["copy", parent, leader]` so a wallet has one follow per leader; the copy engine trades the child. The wallet does the Phoenix steps (register child with `max_positions = 1`, sync, `transfer_collateral`, delegate the child to its own guard PDA, `init_limits` for it) before this instruction; the guard moves no money. It checks: the child is Phoenix-owned, `authority` is the owner, index >= 1, its position authority is its own guard PDA (6012), `max_positions == 1`, the parent is that wallet's index-0 account, a 72h loosen delay (6014), and `max_loss <= the box's equity`.
- Copy-engine order paths: an isolated link presented for the parent -> 6019 NotIsolatedChild; for another child of the same wallet -> 6020 ChildMismatch; a box with an unapplied top-up inside the delay -> 7004 TopUpNotReady. Each has an `OrderRefused` event. A cross-margin link keeps working unchanged.
- The program contains no Phoenix `TransferCollateral`, sweep, register or sync call (static test `the_guard_has_no_path_to_transfer_collateral`): Phoenix would accept a transfer signed by the parent's position authority, which is the guard PDA.

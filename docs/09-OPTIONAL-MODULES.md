# 09 — Optional modules (in scope, build after the core)

## A. World event-risk mode
- Idea: World (world.xyz, Solana prediction market, a judge) prices big events (Fed decisions, elections, earnings). Before a high-stakes event, tighten agents'/followers' leverage automatically.
- Mechanism: read World outcome markets on-chain (program `prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM`, Token-2022 YES/NO mints; prices from Manifest order books or split/merge) or via an off-chain reader that posts an `event_risk` flag to the guard Config through a keeper; guard applies `event_max_leverage` while the flag is on.
- Caveat: World quotes are key-gated (Phantom only); read on-chain/Manifest data, don't depend on World's API.
- Built (section 9): the guard side, via the off-chain-signaler route. Owner rules `event_max_leverage_x100` + `event_window_cap_secs`; `set_event_risk` (owner or ROLE_EVENT=4) opens a window clamped to the owner's cap, never shortened, self-expiring; the cap is `min`'d into the leverage check (so followers are covered too). Off-chain: `services/event/signaler.ts` turns readings (a probability + liquidity, or a scheduled event) into a window end, with lead/tail times and a thin-book filter.
- Verified about World (read-only, mainnet): program `prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM` is live and executable, last tx on the day of checking, ~78k program accounts. It publishes **no on-chain Anchor IDL**, so its market/order-book account layout is unverified.
- Not built: a World reader. Decoding its accounts (or its Manifest books) without the layout would be guessing, so no source is shipped that claims to read World. Readings can come from any source (a calendar file works today); a World source needs the layout from World's docs/SDK first.
- Trust model: a ROLE_EVENT key can only lower the owner's leverage for at most the owner's window cap, so a compromised or wrong signaler costs the owner a bounded, temporary trading restriction and nothing else. It cannot trade (6002).

## B. Cool-off (tilt) mode
- Problem: retail re-enters right after liquidation (one wallet: 28 liquidations, 7 re-entries within an hour — claimed).
- Rule: after a liquidation on the account or the daily loss budget hit, refuse risk-increasing orders for `cooloff_after_liq_secs` (default 24h). Loosening is delayed 72h.
- Built (section 9): `trigger_cooloff` (anyone) + check 8 (6010). Triggers are only what the program can verify on-chain: account liquidatable now (Hawkeye `is_liquidatable`), or equity below the open loss window's budget. Not a trigger: a past liquidation (unprovable on-chain; a claimed one would be a griefing lever), a stale window. A keeper/indexer calls `trigger_cooloff` when it sees either condition; a stranger calling it early just gets 6015.
- Known gap, closed for opted-in accounts: the owner can trade Phoenix directly with the owner key. On an exit-authority account (docs/08) the authority is the exit PDA, Phoenix refuses the owner's direct order (tested with a control), so the cool-off binds the owner too. Ordinary accounts keep the gap.
- Honest limit: with a loss budget of 0 or tiny, ordinary fill slippage can breach it; the owner chooses the budget.

## C. Venue adapters
- Put the order/margin calls behind a `Venue` trait so the same limits work on Velocity (Drift v2 fork, open source) and other CPI-able perps. Phoenix first; adapters later.
- Built (section 9): `programs/guard/src/venue.rs`, a read-side `Venue` trait (`market`, `session_closed`, `mark`, `margin`, `position_value`) in venue-neutral types. `Ctx` (Phoenix + Hawkeye) is the only implementation, and its Phoenix-specific reads are now private, so the order pipeline, reduce-only, cancel, snapshot, follow and cool-off go through the trait. Order placement stays venue-specific: `run_guarded` already takes the CPI as a closure. Behaviour is unchanged (all 12 existing suites pass identically).
- Enforced, not just intended: `tests/venue.rs` fails if any file outside the adapter list (`phoenix.rs`, `builder.rs`, `escape*`, `init_limits`, the two place-order instructions) names a Phoenix or Hawkeye type, and a fake non-Phoenix venue drives the real `post_trade` and `cooloff_trigger` checks.
- Not built: a Velocity adapter. I have not verified Velocity's program id, account layouts or margin math, and the account-validation, escape (withdraw pinning) and placement parts are per-venue work, not just reads. Adding a venue means: implement `Venue` for its account context, write its place/cancel CPIs and its `Ctx` loader, and add its own escape module. The trait does not make that free; it makes the limits venue-independent.

## D. Pyth cross-check (Xorr-style)
- Before any stock-perp entry while closed, compare Phoenix mark with Pyth `Equity.US.<TICKER>/USD` (read from its Solana price account); refuse if drift > N bps. Complements weekend mode.
- Built (section 9): owner-set `PythConfig` (feed per market, `max_drift_bps`, `max_age_secs`, `max_conf_bps`), `set_pyth` / `apply_pyth` (stricter now, looser after the loosen delay), `Limits.pyth_on` so the check cannot be skipped by omitting accounts. Refusals 6016 (drift) and 6017 (anything unusable, fail closed). Verified on the real mainnet NVDA account bytes.
- Finding: the Solana price account for `Equity.US.NVDA/USD` (`2w1Tg1X…`, shard 0 push oracle) was last published 2026-08-26. Pyth Solana is pull-based, so an agent/keeper must post a fresh `PriceUpdateV2` (Hermes update through the receiver program) before the order. The guard only accepts receiver-owned, fully verified accounts, so it trusts Pyth's own verification, not the caller. During a closed session the newest publish is the last close, so `max_age_secs` should cover a long weekend (the tests use 3 days).
- Not built: posting the Hermes update (needs the Wormhole/receiver instruction chain). The guard side is complete and tested with planted accounts; the posting side is client work to do and test on the fork.

## E. Explaining sample agent
- Demo agent (momentum or LLM) that sends orders through the guard and writes a plain-language reason for each order and each refusal; shown in the app next to the event log.

## F. Verify-it-yourself
- Script that reproduces the on-chain proofs on a local mainnet clone in ~10 minutes, no keys or money: delegate → allowed order → refused order (each code) → weekend refusal → revoke → escape. See `10-TESTING.md`.

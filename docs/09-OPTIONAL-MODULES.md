# 09 — Optional modules (in scope, build after the core)

## A. World event-risk mode
- Idea: World (world.xyz, Solana prediction market, a judge) prices big events (Fed decisions, elections, earnings). Before a high-stakes event, tighten agents'/followers' leverage automatically.
- Mechanism: read World outcome markets on-chain (program `prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM`, Token-2022 YES/NO mints; prices from Manifest order books or split/merge) or via an off-chain reader that posts an `event_risk` flag to the guard Config through a keeper; guard applies `event_max_leverage` while the flag is on.
- Caveat: World quotes are key-gated (Phantom only); read on-chain/Manifest data, don't depend on World's API.

## B. Cool-off (tilt) mode
- Problem: retail re-enters right after liquidation (one wallet: 28 liquidations, 7 re-entries within an hour — claimed).
- Rule: after a liquidation on the account or the daily loss budget hit, refuse risk-increasing orders for `cooloff_after_liq_secs` (default 24h). Loosening is delayed 72h.
- Known gap: the owner can still trade directly with the owner key. Fix = smart-account owner (same as escape hatch) whose policy blocks direct trades during cool-off.

## C. Venue adapters
- Put the order/margin calls behind a `Venue` trait so the same limits work on Velocity (Drift v2 fork, open source) and other CPI-able perps. Phoenix first; adapters later.

## D. Pyth cross-check (Xorr-style)
- Before any stock-perp entry while closed, compare Phoenix mark with Pyth `Equity.US.<TICKER>/USD` (read from its Solana price account); refuse if drift > N bps. Complements weekend mode.

## E. Explaining sample agent
- Demo agent (momentum or LLM) that sends orders through the guard and writes a plain-language reason for each order and each refusal; shown in the app next to the event log.

## F. Verify-it-yourself
- Script that reproduces the on-chain proofs on a local mainnet clone in ~10 minutes, no keys or money: delegate → allowed order → refused order (each code) → weekend refusal → revoke → escape. See `10-TESTING.md`.

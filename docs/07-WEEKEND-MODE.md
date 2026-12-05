# 07 — Weekend mode

## Why
When the US market is closed, Phoenix prices stock perps from its own order-book impact price inside a closed-period bound (5–20% depending on market; 5% on 20x markets = the whole margin). A thin book can be pushed: a ~3.54% weekend TWAP short on another venue's Nasdaq-100 perp liquidated ~$13M of longs (claimed, whale-alert / The Defiant). Followers and agents shouldn't add stock-perp risk into that.

## Rules (per Limits.weekend_mode)
- `1` block: refuse risk-increasing orders on stock/ETF markets while closed; reduce-only and cancels allowed.
- `2` reduced: allow, but cap leverage at `weekend_max_leverage_x100` and tighten `price_band_bps` ×0.5.
- Crypto markets unaffected.

## Detecting "closed" on-chain (pick the first that works, verify in this order)
1. Phoenix market state: check whether the market account exposes a closed/session flag or the closed-period bound is active (inspect `rust/accounts` market structs and Phoenix docs "market calendar").
2. Phoenix oracle/spline account: index window status or last index update age.
3. Fallback: fixed US equity session schedule (Mon–Fri 09:30–16:00 ET plus holidays table) evaluated against the Solana clock; table stored in Config and updated by a timelocked instruction (or immutable for the hackathon).

## Market classification
Stock/ETF vs crypto by Phoenix asset metadata (asset id → symbol; equity markets listed in Phoenix market specs). Keep a static map in Config for the hackathon.

## Tests
- Saturday clock + stock market + increase → 6009.
- Saturday + reduce-only → allowed.
- Saturday + crypto market → allowed.
- Mode 2 → leverage cap applied.

# 04 — Copy engine

Off-chain TypeScript service that mirrors a leader's Phoenix fills into each follower's account through the guard.

## Inputs
- Phoenix fills for leader trader accounts: Helius websocket (`logsSubscribe` on Eternal `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`) decoded with the Rise TS SDK; fallback poll.
- CopyLinks from chain (guard program accounts) and DB cache.

## Loop
1. Leader fill seen (market, side, base lots, price).
2. For each active CopyLink of that leader: size = leader_size × follower_equity / leader_equity × size_ratio, rounded to lot size; skip if below minimum.
3. Build `guarded_market_order` with price limit = leader fill price ± slippage band; reduce-only if the leader reduced.
4. Send with priority fee; confirm; record OrderAllowed/OrderRefused from logs.
5. Leader closes → mirror close (reduce-only always passes).

## Failure paths
- Refusal (6001–6010, 7001) → recorded, shown to follower, no retry.
- Network/confirm failure → retry with backoff up to 3, then mark "missed" and reconcile.
- Reconciler every 60 s: compare leader vs follower position ratio, fix drift with reduce-only or guarded orders.
- Leader halt/escape trigger → stop copying that venue.

## Keys
The copy engine key is registered per follower as a `Caller` with role `copy_engine`, a notional sub-cap and an expiry. It can never withdraw.

## Metrics
Copy latency (leader fill → follower fill), slippage vs leader, refusal counts by code, missed copies.

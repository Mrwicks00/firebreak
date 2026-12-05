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

## As built (section 7, `services/copy-engine`)
- Sizing: `leader_lots x follower_equity / leader_equity x ratio_bps / 10_000`, rounded down to whole lots; below the minimum is recorded as `skipped_small`. Limit price = leader fill price moved against the follower by `slippageBps` (default 100).
- A leader fill with `isReduce` is copied as `guarded_reduce_only` (no link, no fee). Otherwise `guarded_market_order` with the copy link as a trailing account, plus the 8 Flight builder accounts when the link names a leader operator (a link with a fee and no builder config is recorded `skipped_config`: the guard would refuse with 7003).
- Idempotent per (leader fill, follower) in `copy_jobs`; guard refusal = `refused` with its code, no retry; network failure = 3 retries with doubling backoff, then `missed` (a missed job may be copied again, and the reconciler covers it).
- Reconciler: target = leader position scaled by equity and ratio; drift moving against the follower's position is reduce-only (a flip is split: flatten now, open the other side next pass); dust under one lot is ignored; one failing read does not stop the pass.
- Senders: `DryRunSender` only. A live sender needs the copy-engine key and signing, which the operator wires; nothing in the repo signs or sends. Phoenix adapters (fills, equity, positions, market accounts) are interfaces with test fakes.

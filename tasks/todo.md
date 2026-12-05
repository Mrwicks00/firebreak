# Section 3 plan: guard core (single owner)

Design in docs/03 "Section 3 implementation notes". Order of work (each step ends green):
- [x] A. Pure logic + host tests: rules (validate, tighter-than), pending kinds, checks (pre/post), window roll
- [x] B. util/phoenix modules; limits admin ix: init_limits, tighten_limits, queue_loosen, cancel_pending, apply_pending (+ clock-warp tests)
- [x] C. register_caller / remove_caller; pause / unpause / revoke
- [x] D. guarded_market_order / guarded_limit_order / guarded_cancel / guarded_reduce_only (+ every check pass & refuse)
- [x] E. snapshot_equity + loss window; events asserted from tx logs
- [x] F. Compute measurement, docs/TASKS, commit

## Review
- 92 tests pass via scripts/ci.sh; allowed order = 135,602 CU.
- Found while testing: Phoenix refuses margin views on a stale mark with its own error (12289) before our freshness check could run -> reordered pipeline into stages, guard threshold 40 slots, 12289 mapped to 6013.
- Spec fixes made: market slot occupied iff cap>0 (asset id 0 is real), new code 6013, `total_refused` cannot be incremented on a reverted tx.
- Open for the owner: reduce-only skips the price band (see docs/03 notes).
- Known limits: leverage = traded market only; owner can still trade Phoenix directly (bypass); weekend/cool-off pending.

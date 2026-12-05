# Section 3 plan: guard core (single owner)

Design in docs/03 "Section 3 implementation notes". Order of work (each step ends green):
- [x] A. Pure logic + host tests: rules (validate, tighter-than), pending kinds, checks (pre/post), window roll
- [x] B. util/phoenix modules; limits admin ix: init_limits, tighten_limits, queue_loosen, cancel_pending, apply_pending (+ clock-warp tests)
- [x] C. register_caller / remove_caller; pause / unpause / revoke
- [ ] D. guarded_market_order / guarded_limit_order / guarded_cancel / guarded_reduce_only (+ every check pass & refuse)
- [ ] E. snapshot_equity + loss window; events asserted from tx logs
- [ ] F. Compute measurement, docs/TASKS, commit

## Review
(filled at the end)

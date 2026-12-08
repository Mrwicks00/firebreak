# Tasks (in order; each ends with passing tests)

## 0. Gate (done)
- [x] PDA as Phoenix position authority places a market order by CPI; over-cap refused (6001). See `docs/10-TESTING.md`.

## 0.5 No-money environment (see docs/10-TESTING.md)
- [x] Surfpool installed (v1.9.0, `.cache/bin`); local mainnet fork running on Helius RPC (`scripts/fork-start.sh`).
- [x] Firebreak program deploys to the fork (`surfnet_writeProgram`); collateral funding script (`surfnet_setTokenAccount`) in `scripts/fork-setup.sh`.
- [x] Phoenix trader account creatable on the fork without an invite: `register_trader` works; activation (capability flags) needs the delegated-onboarder step, emulated on the fork (docs/13).
- [x] Devnet checked 2026-12-08: Phoenix is NOT on devnet. `phDEVv4w6…` and the mainnet program `Etrn…` both return no account on devnet. `phDEVv4w6…` is Phoenix's "beta" deployment and exists on MAINNET (executable). So no devnet demo of the guard with real Phoenix; the fork stays the demo.

## 1. Harden the gate
- [x] Assert Phoenix's exact error before delegation (`IncorrectAuthority`, logged by Phoenix itself).
- [x] Limit order place + cancel through the guard PDA (cancel proven by Phoenix "Cancelling 1 orders", then re-cancel is a no-op).
- [x] Find and test the mark-price source inside a CPI (open question 1): Hawkeye `ViewBbo` return data.
- [x] Measure compute for check + Hawkeye read + CPI: 211,808 CU full path (see docs/10-TESTING.md).

## 2. Project scaffold
- [x] Repo = this folder (git, `main`); `programs/guard` (Pinocchio, `phoenix-rise` cpi via `third_party/rise-public`@eee611d); LiteSVM harness adapted from the Rise example (source declared in `tests/common/mod.rs`).
- [x] `seeds.rs`, `errors.rs` (codes parsed from docs/03 by a test; price band = 6006, Paused = 6003), `events.rs`, `state.rs`.
- [x] CI script: `scripts/ci.sh` (build SBF + tests, repo-local Phoenix binary cache, `HELIUS_RPC_URL` for refresh).

## 3. Guard core (single owner)
- [x] `init_limits`, `tighten_limits`, `queue_loosen`, `apply_pending`.
- [x] `register_caller` / `remove_caller` with sub-caps and expiry.
- [x] `guarded_market_order`, `guarded_limit_order`, `guarded_cancel`, `guarded_reduce_only`.
- [x] Checks: caller, paused, market allowlist, size, notional, price band, leverage, loss budget (+ mark freshness 6013). Weekend and cool-off land in sections 4 and 9.
- [x] `snapshot_equity` + rolling loss window.
- [x] `pause`, `unpause` (delayed), `revoke`.
- [x] Events for every allowed/refused order.
- [x] Tests for every code in this section (6001-6008, 6011-6013) + reduce-only always passes (92 tests; 6009/6010 come with their checks).

## 4. Weekend mode
- [x] Market classification: Phoenix's own `is_commodity` asset flag (no static map needed).
- [x] Closed-session detection: Phoenix's `is_commodities_after_hours` flag in the perp asset map (no schedule fallback; docs/13 Q5 answered).
- [x] Modes 1 (block, 6009) and 2 (band x0.5, weekend leverage cap); tests flip Phoenix's session flag (the signal is state, not wall clock, so no clock warp).
- [x] Reduce-only by a registered caller now needs an in-band price; the owner is exempt.

## 5. Copy trading (on-chain)
- [x] `follow` / `unfollow`, CopyLink with size ratio, max loss, start equity.
- [x] Max-loss check (7001) on copy-engine caller orders; missing/closed link = 7002.

## 6. Operator mode
- [x] `register_operator` with builder code + fee (immutable, fee <= 100 bps).
- [x] Builder fee passthrough on guarded orders (Flight proxy, fee override = operator's registered fee).
- [x] One operator key across multiple customer accounts, each with own limits (two-customer test).

## 7. Off-chain services
- [x] Indexer: guard events + fills (via a `FillSource`) → SQLite (`services/indexer`). Phoenix HTTP/Helius fill adapter not built (no network here).
- [x] Copy engine: fill → sized guarded orders, retries, reconciler (`services/copy-engine`); dry-run sender only, no live key wiring.
- [x] Leaderboard API: stats, ranking rules, PDA → wallet mapping, signed leader claim (`services/leaderboard`).
- [x] Sample agent that explains each order/refusal (`services/sample-agent`).

## 8. Escape hatch
- [x] Design chosen (user-approved): Firebreak exit authority (PDA as Phoenix authority, forward to a pre-registered home wallet in the same tx). Squads v4 / Swig destination pinning was not verified and is not used.
- [x] Owner setup flow (`escape_enable`, `escape_deposit`); home wallet registration with delayed change (`escape_home_queue/apply/cancel`).
- [x] Danger monitor: upgrade authority / redeploy (real ProgramData), Squads threshold/time_lock/members (parser unverified on mainnet), durable nonces, admin param toggles, halts, insurance outflow (the last four need venue-specific feeds; interface in place).
- [x] Keeper: optional reduce-only close, then `escape_withdraw` to home (guard paused in the same tx).
- [x] Local-fork demo: simulated venue admin change → exit next slot on real Phoenix (`./scripts/fork-e2e.sh escape`); tests incl. 8001, 8002, keeper trade 6002.
- [ ] Before any public deploy: replace the dev program id and freeze the upgrade authority (`verify-immutable.ts` must say FROZEN).

## 9. Optional modules
- [x] Cool-off mode: `trigger_cooloff` (verified triggers only) + check 8 (6010); owner bypass closed for exit-authority accounts (tested with a control).
- [x] Pyth cross-check for closed-session stock entries: `set_pyth`/`apply_pyth`, `Limits.pyth_on`, 6016/6017, verified on the real mainnet NVDA account (posting a fresh Hermes update is client work, not built).
- [x] World event-risk mode: guard side built and tested (`set_event_risk`, ROLE_EVENT, owner-bounded window, 6018); off-chain signaler logic built; a World market reader is NOT built (no public IDL, layout unverified).
- [x] Fee-paying copy on the fork (fix 1): real Phoenix + Flight, builder earned $0.1244 vs $0.1237 expected, skipping the builder is refused 7003 (`fork-e2e.sh copyfee`).
- [x] Cool-off watcher service (fix 2): fires `trigger_cooloff` automatically; proven on real Phoenix on the fork (`fork-e2e.sh cooloff`), 10 Rust-parity cases + 9 unit tests.
- [x] Venue adapter trait: read-side `Venue` trait, Phoenix is the only implementation, boundary enforced by test. Velocity adapter NOT built (layouts unverified).

## 10. App
- [x] App built as 3 pages (`app/`, Next.js + Tailwind + motion; see `app/README.md`): Product (verify content included), Discover (+ follow flow with max-loss slider), My account (feed, limits, pending loosening countdown, stop all, revoke, escape hatch). Screens load, filter, slide, open/close and typecheck; production build passes; checked at 1440 and 390 px.
- [x] `/account` live: read-only account API + page on real Limits/Hawkeye/guard events (no mock data), checked on the fork for normal, cool-off and queued-loosening states.
- [x] `/discover` live: leader cards from real copy links, claims, fills and sampled equity; no mock leaders; blank where data does not exist yet (return on the fork).
- [x] Wallet: Wallet Standard connect, wallet-signed follow / stop all / queued resume / revoke through unsigned-tx builders + relay; proven on the fork with a fresh-key script and the real UI + a mock wallet (not Phantom/Solflare themselves).
- [ ] Not built: dedicated leader profile page, operator console, agent page; testing with the real Phantom/Solflare extensions; the escape-hatch "On" card not yet checked against a real account.

## 10.5 Isolated subaccounts (docs/14)
- [x] Gates G1-G6 run on LiteSVM and the fork; results in docs/10 and docs/12 (G3 partial: liquidation/bad debt unproven).
- [x] `follow_isolated` (28), `queue_top_up` (29), `apply_top_up` (30), `unfollow_isolated` (31); CopyLink extension (old links unchanged); events 17-19.
- [x] Order path: 6019 NotIsolatedChild, 6020 ChildMismatch, 7004 TopUpNotReady, each with refusal event and a passing twin (`tests/isolated.rs`, 12 tests); static test: the guard has no path to Phoenix `TransferCollateral`.
- [x] Stop/sweep at chain level: unfollow closes the link; the wallet closes the box (reduce-only) and sweeps it with Phoenix's wallet-only sweep (tested).
- [x] Escape hatch with boxes: decided with the owner: escape-hatch accounts do not get boxes (only the guard could sign for them, and the guard never moves money between accounts). Stated on the product page and in docs/06.
- [x] App: tx builders for the box steps (`follow_box`, `box_top_up`, `box_stop`), "Put $X in this copy's box" slider, per-box cards (top-up countdown, top up, stop), wording per G3 caveat; copy engine and indexer trade/record the box. Proven on the fork with a fresh key and in the real UI with a mock wallet.
- [x] Demo on the fork (`services/phoenix/e2e-box-copy.ts`): a leader trade copied into a box while the main account is untouched. A live liquidation cannot be shown here (G3).

## 11. Proof and ship
- [ ] `scripts/verify/run.sh` (local mainnet clone, no keys/money).
- [ ] Full demo on the local mainnet fork (record video there).
- [ ] Optional: mainnet smoke only if the owner funds it.
- [x] Name: Firebreak (check domain, X handle, GitHub)
- [ ] README, demo video, submission text.

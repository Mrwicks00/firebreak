# 10 — Testing

## Gate result (2026-12-05, passed)
Run on the owner's machine: Solana CLI 4.4.2, `rise-public@eee611d` + `phoenix-guard-gate.patch`, LiteSVM with Phoenix mainnet binaries.
- `guard_pda_places_order_and_enforces_cap ... ok`
- Guard (`Hguafk…`, example program id) logged `guard: allowed, placing Phoenix market order as position authority`; Phoenix Eternal logged `Place Market Order` / `Successfully added position to selected trader`; response `quote_in=241284420 base_out=24` (24 base lots filled via PDA-signed CPI).
- Over-cap order failed with exactly `InstructionError(1, Custom(6001))`.
- Weak spot (fixed in section 1): pre-delegation check now asserts `InstructionError(1, IncorrectAuthority)` and that the failing program is Phoenix (`... failed: Incorrect authority provided`).
- Limits: LiteSVM with repo fixtures, not live mainnet state; happy path only.

## Test plan (LiteSVM, every check pass + refuse)
1. Pre-delegation rejection with exact Phoenix error.
2. Limit order + cancel via guard PDA.
3. Each error 6001–6012, 7001–7002, 8001.
4. Reduce-only always passes (paused, weekend, cool-off, loss budget hit).
5. Loosen queued → refused before `ready_ts` → applied after (clock warp).
6. Loss window: equity drop past budget → 6008; window roll resets.
7. Weekend: warp to Saturday → 6009 on stock market, allowed on crypto.
8. Copy: leader order → follower guarded order sized correctly; max loss → 7001.
9. Operator: one operator key, two customers with different limits.
10. Builder fee path present and unchanged.
11. Escape hatch: keeper withdraw to home wallet only.
12. Compute: worst-case tx under 1.4M CU.

## Off-chain tests
Copy engine sizing, reconciler drift fix, retry/backoff, event decoding, leaderboard stats on recorded fills.

## Verify-it-yourself script (`scripts/verify/run.sh`)
Builds the program, fetches Phoenix binaries once (RPC URL env), runs the proof sequence, prints each step with the log line that proves it. No keys, no money.

## No-money setup (default path)
The owner has no mainnet funds, so everything is built, tested and demoed without them.
1. **LiteSVM** (`phoenix-rise-litesvm-test`) for every program test: Phoenix mainnet binaries, fake funds, clock warp for weekend/loosen-delay tests.
2. **Surfpool local mainnet fork** for the live app and the demo video: `surfpool start` forking mainnet (Helius RPC), deploy the Firebreak program locally, airdrop SOL, mint/override fake USDC balances, use real Phoenix market accounts. Point the app, copy engine, sample agent and danger monitor at the local RPC.
   - Verify early: Phoenix trader registration works on the fork without an invite (invite is an off-chain API step; on a fork, create the trader account via the on-chain ix or clone an existing trader account).
   - Leader trades for the copy demo: a second local wallet trades on the forked market, or replay recorded mainnet fills.
3. **Devnet (optional):** check whether Phoenix's SDK constant `phDEVv4w6BcfkLrLNeXr8HhhgQxnxziVGXpGPcaadMf` is a live devnet deployment; Squads v4 and Swig both run on devnet for escape-hatch tests.
4. **Submission wording:** "runs on a local mainnet fork with Phoenix's real programs and markets; reproduce in ~10 minutes with scripts/verify/run.sh". Mainnet txs are optional.

## Mainnet smoke (optional, only if the owner funds it)
Phoenix invite → activate trader with guard as position authority → deposit ~$50 → allowed order → refused oversized order → weekend refusal (if weekend) → revoke → withdraw. Record Solscan links for the submission.

## Section 1 results (2026-12-05, LiteSVM, rise-public@eee611d + `phoenix-guard-gate.patch`)
Four tests in `guard_gate.rs`, all passing:
- `guard_pda_places_order_and_enforces_cap`: market order via PDA; over-cap = `Custom(6001)`; pre-delegation = Phoenix `IncorrectAuthority`.
- `guard_pda_places_and_cancels_limit_order`: limit order via PDA (cap enforced, 6001); cancel via PDA logs `Cancelling 1 orders`; a second cancel logs `cancel requested for cold trader; operation is a no-op` (proves the first removed it). Note: cancelling a missing order is a no-op, not an error.
- `mark_price_readable_in_cpi_and_tracks_oracle`: **mark price source = Hawkeye `ViewBbo` via CPI return data** (`mark_price_ticks`, `index_price_ticks`, both with last-updated slots, plus best bid/ask). Read 100000 ticks for a $100k fixture; after an oracle+book move to $101k the mark read 100988 (a composite, not the raw oracle) and the slot advanced 200 -> 210. Hawkeye costs ~5.5k CU. Use `mark_price_last_updated_slot` for staleness checks.
- `full_guard_path_band_and_compute`: size check + mark band + `ViewMargin` + market order + `ViewMargin`. Band refusal is `Custom(6006)` (OutsidePriceBand, per docs/03) at a price far from mark; in-band executes. **Compute: 211,808 CU for the whole transaction** (limit 1,400,000). Plain guarded market order: ~108k CU; guarded cancel ~140k CU (includes unoptimised `msg!`/`format!` in the prototype).
Run: see `RUN-gate-test.md`.

## Section 3 results (guard core, LiteSVM, Phoenix mainnet binaries)
`programs/guard/tests`: 92 tests, all passing (`scripts/ci.sh`).
- `logic.rs` (27, pure): rule validation, tighter/looser per field, pending kinds, every check at its boundary and in spec order, loss-window roll.
- `admin.rs` (22): init (authority check stops squatting, double init, bad rules, pre-funded PDA below/above rent), tighten (immediate, loosening refused 6011, owner only, clears pending), queue/apply/cancel with clock warps (one second early refused, then applied by anyone), pause / delayed unpause, register/remove caller, revoke.
- `orders.rs` (31): allowed order fills 25 lots through the guard PDA with the exact `OrderAllowed` event; refusals with exact code + exactly one `OrderRefused` event for 6001, 6002 (unregistered, expired, removed, owner-as-caller), 6003, 6004, 6005 (order, caller sub-cap, position cap reverted), 6006 (both sides, no price limit, limit order), 6007 (reverted), 6008 then window roll, 6012, 6013 (at 55 and 400 slots); limit order + cancel (agent and owner); reduce-only passes while paused, after the loss budget is blown, and by the owner after revoke, and is refused for strangers; Phoenix itself refuses a reduce-only that would grow a position; mismatched orderbook/spline cannot bypass the allowlist; another trader's limits cannot be used; `snapshot_equity` only rolls an expired window.
- Compute: allowed guarded market order (static checks, ViewBbo, ViewMargin, CPI, ViewMargin, ViewMarginForAsset) = **135,602 CU**.
- Fixture facts: BTC asset id 0 (tick 100), SOL asset id 2 (tick 10); default equity 1e13 quote lots. Phoenix's oracle-update helper exceeds 200k CU once a trader holds a position, so loss tests move the spline price only.
- Not covered yet: weekend (6009), cool-off (6010), copy (7xxx), escape hatch (8001); `total_refused` stays 0 by design (see docs/03).

## Section 4 results (weekend mode, LiteSVM, Phoenix mainnet binaries)
- Closed = Phoenix asset-map flags `is_commodity && is_commodities_after_hours`. Tests set those bits on the BTC entry (the byte is located by probing Phoenix's own decoder), so the market behaves as a closed stock perp.
- Mode 1: risk-increasing order on a closed stock market -> 6009 + one refusal event; reduce-only and open-session/crypto (flag without `is_commodity`) pass; mode 0 passes; refusal order is loss (6008) before weekend (6009).
- Mode 2: price band halves and the weekend leverage cap applies only while closed.
- Reduce-only by a registered caller needs a price inside the band (no price / outside / stale mark refuse); the owner is exempt.
- The perp asset map must be owned by Phoenix (else `IllegalOwner`), so a fake map cannot hide a closed session.
- Not covered: the flag only changes when Phoenix's market authority updates it; the guard trusts that state. Leverage is per-market because Hawkeye's margin view returns no account-wide notional (only aggregate margin).

## Section 5 results (copy trading, LiteSVM)
- follow: link created with start equity snapshot and `Followed` event; refuses 24h loosen delay, ratio 0 / >50_000, max loss 0, self-follow, strangers, duplicate link.
- Copy-engine order: passes with its link; no link / wrong account / closed link -> 7002 + event; plain agent unaffected.
- 7001 at the boundary (pure test) and in the VM after a price move; reduce-only still exits; unfollow closes the link and stops the engine.

## Section 6 results (operator mode, LiteSVM, real Flight binary)
- The default fixture lacks Flight's collateral permission (the SDK builder fixture creates it); the tests create it with the admin builder (`grant_flight_permission`), as the builder fixture does.
- register_operator: terms stored, event emitted, immutable, fee 100 bps passes / 101 refused.
- Operator order with builder accounts: Flight fee lands in the builder's trader account (<= 10 bps of notional), customer pays, `OrderAllowed` names the operator, guard limits still apply (6001); without the accounts no fee; wrong builder / wrong operator PDA / wrong account count refuse.
- Two customers, one operator key: each customer's own limits apply (30 vs 10 lots); removing the operator from customer 1 refuses it (6002) while customer 2 is still served.

## Copy orders pay the leader (LiteSVM, real Flight)
- Link stores the agreed operator and fee; copy order with link + builder accounts pays the leader's builder; without them 7003; a different builder or operator registration is refused; links without a leader fee need no builder accounts; unregistered operator at follow is refused.

## Section 7 results (services, `node --test`, no network)
- 50 tests, zero npm dependencies (Node 24 type stripping + `node:sqlite`). Rust writes `services/test/fixtures/golden.json` (events, instruction bytes, PDAs, Phoenix trader PDAs); the Rust golden test fails when it is stale and the TS tests decode/encode the same bytes and derive the same PDAs.
- Indexer: failed-transaction refusals, resume, idempotency, paging, unavailable-transaction gap handling, link table maintenance, fill cursor, retry/backoff.
- Copy engine: sizing, no double copy, refusal not retried, retry then success, missed then re-copy, reduce-only, builder accounts, per-follower sizing, reconciler drift cases.
- Leaderboard: stats, exclusion rules, risk-adjusted order, flags, signed claim (bad signature, wrong wallet, replay, takeover), HTTP routes and error codes.
- Agent: decisions, every guard code has an explanation and next step, refusals and network failures explained differently.
- Not verified here: anything against a live RPC, the Phoenix HTTP API or a real signer (no network, no key).

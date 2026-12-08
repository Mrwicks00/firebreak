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

## Task 0.5 results (2026-12-05): local mainnet fork with Phoenix's real programs and markets
Run it: `./scripts/fork-start.sh` (own terminal) then `./scripts/fork-e2e.sh setup | guard | copy`. Surfpool v1.9.0 forks mainnet through the Helius RPC (URL passed by environment variable only). Reproduced from a fresh fork.
- **Deploy and fund:** guard written to the fork with `surfnet_writeProgram`; throwaway wallets (keys in gitignored `.cache/fork-keys.json`) get SOL from the airdrop and Phoenix's collateral token from `surfnet_setTokenAccount`. No real funds anywhere.
- **Trader creation:** `register_trader` needs only a payer; the new trader has capabilities `CAN_PLACE_LIMIT | CAN_PLACE_MARKET` and a deposit fails (`CapabilityDenied`, 0x4001). Mainnet activates it through a delegated trader onboarder (invite flow). On the fork the onboarder permission account (PDA `["permission", risk_authority, onboarder]`, bit 4) is planted with `surfnet_setAccount` and the real `onboard_trader_delegated` instruction runs, so the program-side path is the real one.
- **Guard against live Phoenix state (`e2e-guard.ts`):** guarded SOL market order allowed and filled on the real order book; 50 SOL order refused 6001; NVDA order refused **6009** from the real mainnet asset-map flags (`is_commodity` and `is_commodities_after_hours` set; 59 of 115 markets closed on Saturday 2026-12-05).
- **Copy engine end to end (`e2e-copy.ts`), real adapters, no fakes:** follower owner raises the loosen delay to 72h (6014 otherwise), registers the copy engine as caller, follows the leader (50% size, $100 max loss); the real indexer reads the `Followed` event from the fork; the leader trades directly on Phoenix; the position-diff fill source sees it; the engine sizes from Hawkeye `ViewMargin` equity and sends through the guard. Open copied (follower +199/200 lots), close copied reduce-only, a 100 SOL leader position refused 6001 (recorded, not retried), reconciler refused 6001 as well.
- **Fork behaviours that matter:**
  1. Phoenix's margin view needs a compute limit well above 200k (set 1.4M).
  2. Oracle accounts are copied from mainnet on first read and do not refresh while the fork clock runs, so a free-running fork makes the mark price age past the guard's freshness window (**6013 MarkPriceStale**). `--block-production-mode transaction` (a slot per transaction) avoids it. A paused clock stops confirmations.
  3. Surfpool sometimes answers `Internal error` the first time a large Phoenix account is read; the setup retries.
  4. Phoenix's public API and WebSocket only know mainnet, so on the fork the adapters read on-chain state (SDK decoders + Hawkeye) and use the API only for market metadata.
- **Fee-paying copy, proven on the fork** (`./scripts/fork-e2e.sh copyfee`, real Phoenix + real Flight): the leader's builder trader registers with Flight (`register_builder`, 10 bps), the leader registers as a guard operator, the follower follows agreeing to that fee, the leader trades and the copy engine mirrors it through Flight. Measured on the run: follower position 2 SOL (~$123.71), expected fee $0.1237, builder collateral rose by $0.1244 (50,000,000 -> 50,124,403); a copy order that leaves the builder accounts out is refused 7003. The builder here is a dedicated trader (`leaderfees`) so its equity is not mixed with the leader's own trading; a leader can register their own trader as the builder.
- **Devnet (checked 2026-12-08, read-only RPC):** no Phoenix on devnet. `phDEVv4w6BcfkLrLNeXr8HhhgQxnxziVGXpGPcaadMf` and `Etrn...` have no account on devnet and no accounts owned by the first. The `phDEVv4w6...` address is the SDK's "BETA" deployment and is an executable program on mainnet. Devnet can host only the guard itself, with nothing to trade against.

## Section 8 results (escape hatch, 2026-12-05)
- LiteSVM against Phoenix's real mainnet binary: `tests/escape.rs` 18 passed, `tests/immutable.rs` 2 passed (no key literal besides the program's own id and the SPL Token id; exit seeds sign only in the escape module). Whole guard suite: 22 admin + 18 escape + 1 golden + 2 harness + 2 immutable + 30 logic + 1 mainnet flags + 63 orders + 1 probe + 10 spec, all passing.
- Services (`node --test`, no network): 75 passed (52 earlier + 22 escape + golden extension).
- Fork demo: `./scripts/fork-e2e.sh escape` (fork up, `ESCAPE_OWNER=<name>` for a fresh owner on a used fork). Real Phoenix: trader registered with the exit PDA as authority, activated through the emulated onboarder, funded via `escape_deposit`; refusals 8001 (stranger), 8002 (keeper and owner to a foreign token account), 6002 (keeper trade); simulated Phoenix upgrade-authority change → monitor → keeper exit about 1.1 s later; 2,000 collateral units at the home wallet, vault empty, guard paused.
- `services/escape/verify-immutable.ts <program-id> [rpc]`: `NOT FROZEN` on the fork deploy (placeholder authority), `FROZEN` once the authority is cleared; Phoenix's real authority is a single key today (`GPgAD…`), which is exactly what the monitor watches.

## Isolated-subaccount gates G1–G6 (docs/14), run 2026-12-06
Probes: LiteSVM `programs/guard/tests/probe_isolated.rs` (`cargo test -p firebreak-guard --test probe_isolated -- --nocapture --test-threads=1`, Phoenix's real mainnet binaries) and fork `services/phoenix/probe-isolated.ts` (real Phoenix on Surfpool, fresh wallet; `ISO_NAME=<name>` for a new wallet per run). Both print what Phoenix does; every line below was observed, not read from source.

| gate | result | evidence |
|---|---|---|
| **G1** child with its own position authority | **PASS** on both. `register_trader(max_positions=1, subaccount_index=1)` + `sync_parent_to_child` + owner `transfer_collateral`, then wallet `delegate_trader` on the child → guard PDA `["guard", child]`. A guarded market order through the guard program trades the child (LiteSVM 131,399 CU; fork OK). The parent's authority is untouched. `sync_parent_to_child` **copies the parent's position authority** into the child (`child.position_authority == parent.position_authority`), so the child must be re-delegated to its own guard PDA. The child's `authority` stays the wallet (the withdraw signer). | `g1_g5_g6_*` (probe_isolated.rs:170), probe-isolated.ts G1b/G1c |
| **G2** can a position authority move collateral | **YES, Phoenix allows it** — with a rule: `TransferCollateral` is accepted when signed by the **position authority of the SOURCE account**. A stranger is refused (`IncorrectAuthority`) in every direction. Position authority of the child moves child→parent (OK, fork and LiteSVM). A position authority of the *parent* moves parent→child (OK in LiteSVM when the parent was delegated; refused on the fork run only because there the parent was not delegated to it). The dedicated sweep `TransferCollateralChildToParent` (no amount) is **wallet-only**: refused for a position authority and for a stranger, OK for the wallet, and OK even while the box holds an open position (Phoenix keeps the margin). **Consequence:** because the guard PDA of the parent is the parent's position authority, Phoenix would let the guard move parent→child if it built that CPI. The guard must never contain it; a static test pins that (docs/14 test 4). | `g2_*` (:212), `g2b_*` (:328), `g2c_*` (:360), probe-isolated.ts (a)–(g) |
| **G3** loss reaching the parent | **PARTIAL. Not proven end to end.** Proven (LiteSVM): a $50 box with a 16× BTC long, BTC −8% → Phoenix reports the box liquidatable; the **parent is not** (`trigger_cooloff` on the parent refuses 6015); parent collateral is byte-identical before/after. **Not proven:** the actual liquidation, backstop and ADL handling. The SDK has no perp liquidation instruction (only the discriminant `liquidate_via_market_order`, `rust/ix/src/discriminants.rs:318`; events in `rust/events/src/market_events/liquidation.rs`), Eternal's source is closed, and neither LiteSVM nor the fork has a liquidator. Secondhand (Solana Compass, not Phoenix docs): Phoenix's ladder is market liquidation → backstop account → ADL. ADL force-closes opposite-side traders, so a follower's *other* positions could be hit if they sit opposite a bankrupt box; collateral is not touched by ADL itself. | `g3_*` (:284) |
| **G4** one position per child | **ENFORCED by Phoenix** (not convention). A second market in a `max_positions=1` child is refused with Phoenix error 16406 `TraderAccountMapFull` ("no free entry for a new position or balance", `rust/ix/src/diagnostics/catalog.rs:208`) on LiteSVM and the fork. So **v1 = one follow = one child = one market** (docs/14 design). Note the single slot is shared with collateral entries; opening native-SOL or spot collateral in the child would also use it. | `g4_*` (:247), probe-isolated.ts G4 |
| **G5** child activation | **No separate activation.** Right after register + sync (flags 62, same as a ready parent) the child traded on LiteSVM and on the fork (where the parent's activation is the emulated onboarder step). Onboarding stays: activate the parent, then children just work. | G1c on both |
| **G6** rent and count | One child = **280 bytes, 2,072,640 lamports (0.00207 SOL)** rent-exempt on the fork's mainnet rent (LiteSVM's default rent: 2,839,680); wallet paid 2,087,640 lamports for register + sync + transfer including fees. Child index is a `u8` with index 0 reserved for the parent → at most 255 children per authority (`register_subaccount_idempotent.rs:26,32`). Compute: register 14.5k CU, sync 7.9k, transfer 17.8k, sweep 17.5k, guarded order on a child 131k. | `g1_*`, probe-isolated.ts G6 |

Fork note: the fork's marks go stale (6013) after a few hundred slots of use; `surfnet_resetAccount` on the perp asset map plus the market orderbook and spline accounts re-fetches them from mainnet (used before running the probe). LiteSVM note: moving the oracle (`move_market_price_usd`) exhausts compute if the clock was set to 1.8e9 by `setup()`; the G3 probe keeps a small clock instead.

## Isolated boxes end to end on the fork (docs/14), 2026-12-06
- `services/phoenix/e2e-wallet-box.ts`: a fresh key against the account API: faucet, register, activate, deposit $1000, **open a $50 box** (3 wallet-signed batches), the Following row shows the box ($50 in it, $950 left in the main account), **top up $20** (pending, waits the owner's 72 h), an oversized top-up refused up front, **stop** (link closed, box swept, main account back to $1000). All checks ok.
- `services/phoenix/e2e-wallet-ui.ts`: the same through the real app in headless Chrome with a mock wallet: connect, follow into a box (5 transactions, 3 prompts), box card, top up (1 transaction), stop. OK. Phantom and Solflare themselves are not tested.
- `services/phoenix/e2e-box-copy.ts` (**the demo**): a fresh wallet opens a $50 box; the leader trades on real Phoenix; the real indexer and copy engine copy into the box through the deployed guard. Observed: box position 5 lots, main account position 0, main account collateral = $1000 minus the $50 put in; the leader's close is copied (box flat); a leader order 25x bigger is sized to the box's money (126 lots), main account untouched. Not shown, and not possible here: a liquidation of a box (docs/10 G3).
- Fork note: before the demo run `node reset-marks.ts` (refreshes the perp asset map and SOL/BTC market accounts); otherwise the leader's own order can find no liquidity and guarded orders refuse 6013. The demo's engine output also lists links left over from earlier runs on the same fork (other followers of the same leader); only this run's box is asserted.

- `services/phoenix/e2e-agent.ts`: a fresh wallet allows a fresh agent key ($100 cap, 24 h); the guard check says allowed for $25, 6005 for $300 (over the agent's cap), 6001 for $5,000 (over the account's size cap), 6002 for a key never allowed; the agent really trades (one order through Phoenix, one over its cap that lands and fails); the agents view counts 1 allowed + 1 refused with the reason; after removal the key is refused (6002). Finding: a refused order is only recorded if the transaction lands, so an agent must send with preflight off for its refusals to appear in the feed.
- `services/phoenix/e2e-agent-ui.ts`: the same through the real `/agents` page in headless Chrome with a mock wallet (3 wallet prompts to allow, 1 to remove).

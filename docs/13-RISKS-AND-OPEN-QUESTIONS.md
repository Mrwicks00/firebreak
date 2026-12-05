# 13 — Risks and open questions

## Check first (blocks building if wrong)
1. **[ANSWERED 2026-12-05: Hawkeye `ViewBbo` CPI return data, with slot for staleness; see docs/10-TESTING.md]** **Mark price inside the guard:** where to read it in a CPI context (Hawkeye margin return data, market spline/oracle account). Needed for price band, leverage and loss budget.
2. **[ANSWERED 2026-12-05: both work via PDA, tested]** **Limit orders + cancels via PDA:** gate proved market orders only.
3. **Mainnet activation:** can a PDA (and a smart-account vault) be the activated trader authority / position authority on mainnet? Invite POST takes `{authority, code}` unsigned — try with a real invite code.
4. **[ANSWERED 2026-12-05: 211,808 CU worst-case prototype path]** **Compute budget:** checks + Hawkeye read + Phoenix CPI in one tx.
5. **Closed-session flag:** ANSWERED (section 4): yes. Phoenix's perp asset map carries per-asset `is_commodity` / `is_commodities_after_hours` / `is_commodities_reopen` flags, written by Phoenix's `UpdateCommodityMarketState`. The guard reads them; no schedule or Config map is needed. `reopen` (post-only) is not treated as closed.
6. **Smart-account policy:** can Squads v4 or Swig pin a withdraw destination for a keeper role?

## Product risks
- Few copyable leaders on invite-gated Phoenix (~1,300 traders around its reward campaign) → seed with the top on-chain accounts, show honest stats.
- No confirmed operator customer yet → contact Phoenix bot/agent builders; ask Phoenix team.
- Similar pattern exists (Xorr on spot, Guardrail on Velocity) → pitch: leveraged perps, every check on-chain, copy trading with enforced max loss, weekend mode, escape hatch.
- Owner can bypass the guard by trading directly with the owner key (fine for copy/agents; matters for cool-off) → smart-account owner fixes it.
- Copy trading legal framing in some regions → non-custodial, user-set limits, no pooled funds.

## Technical risks
- Copy latency/slippage on thin books → price-limited orders, skip if moved.
- Escape keeper races attacker; single-tx exploits not covered → say so.
- Weekend schedule drift (holidays) → table + test.

## Open: Flight collateral permission on mainnet
Fee passthrough (operator and copy orders) needs Phoenix's collateral permission for Flight's collateral-transfer authority (bit 15), which the default local fixture lacks (tests create it). To verify against the real network when the Surfpool mainnet fork is set up (needs `HELIUS_RPC_URL`): derive `get_flight_authorized_collateral_transfer_permission_address(root_authority)` and check that the account exists, is Phoenix-owned and has bit 15 set. If not, fee passthrough cannot work on mainnet and the plan changes.

## Q6 finding (section 8, checked against the real Phoenix binary)
- Phoenix `WithdrawFunds` requires the destination token account to be owned by the signing trader authority (`AccountTokenOwnerMismatch`, code 269; `programs/guard/tests/probe_withdraw.rs`). So a withdraw can never reach a third party, but it also lands in the authority's own account, not in an arbitrary "home" wallet.
- Consequence: if a smart account is the authority, funds land in the smart account's token account and need a second hop to the home wallet. The destination pin has to be enforced on that hop (or by a Firebreak-owned authority), not by Phoenix.
- Squads v4 / Swig policy pinning of the second hop is NOT verified (no access to their programs here). From their public models, a keeper with execute rights can run any approved instruction, so "withdraw only to home" is not something a policy provides by itself. Needs a decision before building: see the section 8 report.

## Mainnet checks (2026-12-05, read-only, Helius RPC + Phoenix public API)
- **Flight collateral permission: EXISTS.** `services/scripts/check-flight-permission.ts`. Permission PDA `J1sGrEMLTyvRHjqcYTJ6jscpvN2J4hc6t9HXZW4LVZhb` (seeds `["permission", root_authority, flight_collateral_transfer_authority]`, root `GPgADQrh...`, Flight authority PDA `Hy4AQXWU...`): owner = Phoenix, permission bits `0x8000` (bit 15 set), no expiry, authority = root, user = Flight's collateral-transfer authority. Operator and leader fee passthrough is therefore possible on mainnet.
- **Weekend flags, real asset map (Saturday 2026-12-05, ~20:00 UTC).** `programs/guard/tests/mainnet_flags.rs` decodes the real mainnet perp asset map with the guard's own decoder: 115 markets, 59 with `is_commodity`, and all 59 have `is_commodities_after_hours = true`, so `session_closed` is true. NVDA (asset 39), AAPL (40), TSLA (42), TSM (57), SPY (78): `is_commodity=true after_hours=true`. SOL (0) and BTC (1): both false. The Phoenix API agrees: 59 markets `afterHours`, none `isReopen`. Asset ids on mainnet differ from the LiteSVM fixture (BTC is 1 on mainnet, 0 in the fixture): never hardcode ids.
- Phoenix applies its own after-hours price band (`afterHoursRadius`, `markPriceBand`) to closed stock markets: a second line of defence next to the guard's 6009.
- Phoenix exchange status: `gated: true`, i.e. trader registration on mainnet is still gated (invite).

## Fork findings (task 0.5)
- Trader registration is not gated on-chain; capability activation is. A fresh trader cannot deposit until a delegated onboarder activates it. Mainnet status says `gated: true`. A guard user on mainnet still needs an invite to get an activated trader; the fork emulates the onboarder.
- Leader fills on a fork come from position diffs (trades between polls coalesce; the reconciler covers the gap). On mainnet use Phoenix's fills stream.
- The oracle-staleness behaviour (6013 on a free-running fork) is a property of the fork, not the guard; on mainnet the oracle refreshes every few slots.

## Section 8 results (2026-12-05): escape hatch with a Firebreak exit authority
- Decision (user): option 3, a Firebreak exit authority, under four conditions: opt-in; same-tx forward to the pre-registered home wallet and nothing else; owner-only delayed home change; no admin key and frozen/timelocked upgrade. Q6 stands: Phoenix pins withdraw destinations to the signing authority's own token accounts, so the destination pin lives in Firebreak's program.
- Verified on the real Phoenix binary (LiteSVM, 18 tests; Surfpool fork demo): a trader registered with a PDA as authority can be activated, funded, delegated, and withdrawn from through the program. Phoenix does not require a program-owned PDA authority to be a system account.
- Fork demo shows the keeper exit ~1.1s after a simulated upgrade-authority change, funds at home, guard paused, plus 8001, 8002 (keeper and owner), 6002 (keeper trade). The fork's Phoenix ProgramData is edited for the simulation; `surfnet_resetAccount <ProgramData>` re-fetches the real account afterwards (checked with `verify-immutable.ts`).
- NOT verified: Squads v4 multisig layout against a mainnet account (parser is from the Squads source); Squads/Swig destination pinning (not needed any more); admin-instruction feed, halt flag and insurance-balance sources for Phoenix (interfaces exist, only ProgramData is real); what Phoenix does to withdrawals while halted.
- Known limits: the exit forwards the Phoenix collateral token, not USDC (Ember hop is left to the owner); with open positions Phoenix limits withdrawable collateral; the guard `pause` is bundled into the keeper's withdraw because `pause` is owner-only; the mainnet deployment is not frozen yet (dev id, dev deploy).

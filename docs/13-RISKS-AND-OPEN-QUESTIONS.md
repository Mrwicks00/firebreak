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

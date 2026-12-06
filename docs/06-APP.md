# 06 — Web app

Next.js + Tailwind, wallet adapter (Solflare first, Phantom). Mobile-first layout (Solflare users are mobile).

## Screens
1. **Discover:** leaderboard cards (return, drawdown, risk score, followers), filter by market (crypto / stocks).
2. **Leader profile:** equity curve, trade history with Solscan links, risk stats, "Follow".
3. **Follow flow:** amount context, **max loss** slider (headline), markets allowed, size ratio, weekend mode toggle (on by default), review → sign (delegate + init limits + follow).
4. **My account:** live positions, limits, loss used vs budget, allowed/refused order feed (from events), pending loosenings with countdown, **Stop all** (pause + unfollow), **Revoke**.
5. **Operator console:** register operator + builder code, list customers, per-customer limits, refusal stats, API key for agent.
6. **Agent page:** connect the sample agent, see its explanations next to each order.
7. **Escape hatch:** enable (create smart-account owner), registered home wallet, monitored venues, signal history, test-trigger on devnet/local.
8. **Verify:** links to on-chain proofs and the verify-it-yourself script.

## Built (section 10)
Consolidated into three pages by design (fewer, tighter screens): `/` product + verify, `/discover` leaderboard + follow flow, `/account` my account + escape hatch. Not built yet: leader profile page, operator console, agent page, wallet adapter. See `app/README.md`.

### `/account` reads live chain state
No mock data on this page. A read-only service (`services/phoenix/account-server.ts`, port 8787, `GET /api/accounts`, `GET /api/account/:trader`) decodes the `Limits` and `Exit` accounts, reads equity and liquidatable from Hawkeye, and builds the feed from indexed guard events. The pure part is `services/account/view.ts` (tested); the page polls every 4 s and keeps the last good data if a refresh fails. Run it: `cd services/phoenix && node account-server.ts` (needs the fork up).
- Loss meter = window-start equity - live equity, only while the window is open (budget units are quote lots, 1e-6 USD).
- Allowed/Refused are the program's lifetime counters (labelled "all time"; there is no per-day counter on chain).
- Pending loosening shows live -> queued value and a countdown on the CHAIN clock (the fork's clock is slot-driven, not the browser's).
- Without the service the page says so and shows how to start it. Stop / Revoke / escape opt-in need a wallet to sign: they are disabled in effect (the dialog says so) until the wallet adapter is built.
- Verified against real fork data: normal account (loss, counters, feed with the follow event and fee), cool-off started by the watcher (banner + countdown), queued 10x -> 12x loosening (3 d countdown). Not verified against a real account: the escape-hatch "On" card (the `Exit` decoder follows `state.rs`, unit-tested, but not yet checked against bytes the program wrote).
- The Product page still uses labelled sample data.

### `/discover` reads live leaders
`GET /api/leaders` returns one card per tracked leader (open copy links plus claimed profiles), built by the pure `services/leaderboard/view.ts` on top of the existing ranking. Nothing on a card is typed in:
- Name: only from a signature-checked claim (`POST /api/leaders/claim`, same `claimLeader` the leaderboard API uses). Unclaimed leaders show as "Unclaimed profile" with their address.
- Kind (Crypto / Stocks / Mixed / Other / New): Phoenix market metadata `assetClass` of the markets they actually traded. Logos are Phoenix's own `logoUri`.
- Followers: active copy links. Fee: the fee on the follower's link (what the guard will actually charge), else the claimed fee, else "no fee".
- Curve and drawdown: real Hawkeye equity samples (the service samples each tracked leader every 30 s); two flat samples draw "Equity flat so far", not a line.
- Return: from realized P&L on fills; **blank on the fork** because the fork's fill source infers fills from position changes and has no P&L. On mainnet the Phoenix fill stream carries it.
- Risk dots appear only once the leader has trades. Ranking needs 20 trades and 14 days, so fork leaders read "Not ranked yet: ..." with the reason; this is the real rule, not hidden.
- Missing numbers sort last in either direction.
- The follow drawer lists the leader's actual markets (with logos) and their real fee. Its last step still cannot sign (no wallet adapter yet).
- Fork-only: `services/phoenix/seed-leader.ts` makes funded throwaway leaders that claim a profile and trade on real Phoenix. It claims before trading because the fork's fill source only records changes made after it starts tracking an account.

## UX rules
- Every refusal shows the human reason ("blocked: over your $50 max loss").
- Tightening is instant; loosening shows "takes effect in 72h".
- Never ask for anything but a wallet signature; no deposits into our addresses.

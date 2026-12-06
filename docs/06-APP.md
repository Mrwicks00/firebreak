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
Consolidated into three pages by design (fewer, tighter screens): `/` product + verify, `/discover` leaderboard + follow flow, `/account` my account + escape hatch. Not built yet: leader profile page, operator console, agent page, wallet adapter, live data. See `app/README.md`.

## UX rules
- Every refusal shows the human reason ("blocked: over your $50 max loss").
- Tightening is instant; loosening shows "takes effect in 72h".
- Never ask for anything but a wallet signature; no deposits into our addresses.

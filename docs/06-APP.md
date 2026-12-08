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
Consolidated into three pages by design (fewer, tighter screens): `/` product + verify, `/discover` leaderboard + follow flow, `/account` my account + escape hatch. Also built: `/agents` (below). Not built yet: leader profile page, operator console. See `app/README.md`.

### `/account` reads live chain state
No mock data on this page. A read-only service (`services/phoenix/account-server.ts`, port 8787, `GET /api/accounts`, `GET /api/account/:trader`) decodes the `Limits` and `Exit` accounts, reads equity and liquidatable from Hawkeye, and builds the feed from indexed guard events. The pure part is `services/account/view.ts` (tested); the page polls every 4 s and keeps the last good data if a refresh fails. Run it: `cd services/phoenix && node account-server.ts` (needs the fork up).
- Loss meter = window-start equity - live equity, only while the window is open (budget units are quote lots, 1e-6 USD).
- Allowed/Refused are the program's lifetime counters (labelled "all time"; there is no per-day counter on chain).
- Pending loosening shows live -> queued value and a countdown on the CHAIN clock (the fork's clock is slot-driven, not the browser's).
- Without the service the page says so and shows how to start it. Stop / Revoke / escape opt-in need a wallet to sign: they are disabled in effect (the dialog says so) until the wallet adapter is built.
- Verified against real fork data: normal account (loss, counters, feed with the follow event and fee), cool-off started by the watcher (banner + countdown), queued 10x -> 12x loosening (3 d countdown). Not verified against a real account: the escape-hatch "On" card (the `Exit` decoder follows `state.rs`, unit-tested, but not yet checked against bytes the program wrote).
- The Product page is static: no invented numbers, and the pipeline and refusal examples are labelled as illustrations.

### Wallet: connect, follow, stop, revoke
- **Connection:** Wallet Standard (`app/lib/wallet.tsx`), so Phantom, Solflare and any standard wallet appear on their own; nothing else is bundled. Quiet reconnect to the last wallet; follows an account switch inside the wallet.
- **Who signs:** only the wallet. The server (`services/phoenix/tx-api.ts`) builds UNSIGNED transactions, the browser asks the wallet to sign them (the person approves), and `POST /api/tx/send` relays signed bytes to the fork. No key is ever on the server. Requests are shape-checked before anything is built.
- **Follow flow** (`app/lib/follow.ts`): checks what the wallet still needs and shows only those steps. Real steps: create the Phoenix account, one wallet batch for init limits + delegate + register the copy engine, then follow (with the leader's operator key, so the fee the follower sees is the fee on chain). Rerunning after a failure is safe.
- **Fork-only steps, labelled "local fork only" in the UI:** free test funds (airdrop + fake USDC cheatcodes), activation (stands in for Phoenix's invite flow), and the $1,000 test deposit. On mainnet these do not exist; the person funds their own Phoenix account.
- The account switcher chips ("Other accounts on this fork") only show when the connected wallet has no guard of its own; they list every guarded account on the fork, which includes throwaway test wallets.
- **Stop all** = `pause` (immediate). **Resume** = a queued `unpause`; it waits out the owner's loosening delay (3 d) by design, so a hijacked key cannot resume quickly. **Revoke** = `unfollow` for each active copy link + `revoke` (pause, clear queued change, close the copy-engine registration) then Phoenix `delegate_trader` back to the wallet: two approvals. Other caller registrations cannot be listed on chain (a caller account has no trader field); they stay but are inert.
- These buttons only work when the connected wallet owns the account on screen.
- **Proven with:** `services/phoenix/e2e-wallet-follow.ts` (a script playing the wallet with a fresh key) and `e2e-wallet-ui.ts` (the real app in headless Chrome with a mock Wallet Standard wallet: connect, follow a no-fee leader and a fee-paying leader, pause, queued resume, revoke). **Not tested:** Phantom or Solflare themselves (they need their browser extensions); the mock wallet exercises the app's wallet code, not theirs.

### `/discover` reads live leaders
`GET /api/leaders` returns one card per tracked leader (open copy links plus claimed profiles), built by the pure `services/leaderboard/view.ts` on top of the existing ranking. Nothing on a card is typed in:
- Name: only from a signature-checked claim (`POST /api/leaders/claim`, same `claimLeader` the leaderboard API uses). Unclaimed leaders show as "Unclaimed profile" with their address.
- Kind (Crypto / Stocks / Mixed / Other / New): Phoenix market metadata `assetClass` of the markets they actually traded. Logos are Phoenix's own `logoUri`.
- Followers: active copy links. Fee: the fee on the follower's link (what the guard will actually charge), else the claimed fee, else "no fee".
- Curve and drawdown: real Hawkeye equity samples (the service samples each tracked leader every 30 s); two flat samples draw "Equity flat so far", not a line.
- Return: from realized P&L on fills; **blank on the fork** because the fork's fill source infers fills from position changes and has no P&L. On mainnet the Phoenix fill stream carries it.
- Risk dots appear only once the leader has trades. Ranking needs 20 trades and 14 days, so fork leaders read "Not ranked yet: ..." with the reason; this is the real rule, not hidden.
- Missing numbers sort last in either direction.
- A leader you already copy shows "Following" instead of the Follow button, and My account has a "Following" card (leader, size, max loss, fee) from `GET /api/following/:trader`, read from indexed copy links.
- The follow drawer lists the leader's actual markets (with logos) and their real fee. Its last step still cannot sign (no wallet adapter yet).
- Fork-only: `services/phoenix/seed-leader.ts` makes funded throwaway leaders that claim a profile and trade on real Phoenix. It claims before trading because the fork's fill source only records changes made after it starts tracking an account.

## UX rules
- Every refusal shows the human reason ("blocked: over your $50 max loss").
- Tightening is instant; loosening shows "takes effect in 72h".
- Never ask for anything but a wallet signature; no deposits into our addresses.

### Copy boxes (docs/14)
- **What changed in the app:** following now opens a **box**: a separate Phoenix account holding only the amount the person picks ("Put $X in this copy's box"). One box copies one market. The drawer signs three wallet batches: open the box (register + sync + move the money, all Phoenix, wallet-signed), put the guard on it (delegate, limits, copy-engine registration), start copying (`follow_isolated`).
- **My account** finds a wallet's boxes through its main account's copy links, so a wallet that only copies (no guard on its main account) still lands on its own box. The Following card shows, per copy: money in the box, "Your main account: not part of this copy", the pending top-up with its countdown, **Top up** (wallet moves the money, program records it; copying waits out the 72 h delay) and **Stop and bring the money back** (closes the position if open, closes the link, sweeps the box home). Stop all / Revoke are for the main account's guard and are off while a box is shown.
- **Wording:** "Worst case: the box." The program does not promise a hard cap: how Phoenix closes a box that falls below its margin (liquidation, bad debt) is Phoenix's rule and could not be tested here (docs/10, gate G3). The card says so.
- **Escape hatch:** boxes are separate accounts; the hatch covers only the account it is turned on for. An escape-hatch account cannot create boxes, because only the guard could sign for it and the guard never moves money between accounts. The product page says this.
- **Proven with:** `services/phoenix/e2e-wallet-box.ts` (fresh key against the account API on the fork: open, top up, refuse an oversized top-up, stop, money back) and `e2e-wallet-ui.ts` (the real app in headless Chrome with a mock wallet: connect, follow into a box, top up, stop). The older `follow`/`pause`/`revoke` flows still exist in the API and `e2e-wallet-follow.ts`; the app no longer offers the cross-margin follow.
- **Copy engine:** a link with a box trades the box (equity read from the box, so size follows the box's money); the link stays keyed by the parent.

## Agents page (`/agents`)
How an AI agent, bot or manager trades through Firebreak. Real data, wallet-signed, no key in the app.
- **Allow an agent** (`agent_connect`): paste the agent's public key, set the largest single order and how long the permission lasts. One wallet batch: if the account has no guard yet it also creates the limits and delegates to the guard (same rules as the follow flow), then `register_caller` (role agent, cap, expiry). Refuses your own wallet as the agent key and a key that is already allowed.
- **Test an order** (`POST /api/tx/check`): simulates a guarded market order from a chosen key against the live guard and live price. Nothing is sent and no key is needed. Returns allowed, or the guard's code, name, plain reason and what to change; a key that was never allowed shows 6002.
- **Your agents** (`GET /api/agents/:trader`): every allowed agent with cap, expiry, allowed/refused counts and its most common refusal. Callers cannot be listed from chain (a caller account has no trader field), so the keys come from the account's own order events plus keys this browser remembers. Orders from an unallowed key are flagged.
- **What your agents did**: the order events by agent, each refusal with its reason and next step.
- **Stop allowing** (`agent_remove`): `remove_caller`, one signature. The next order from that key is refused (6002).
- An agent can place and cancel orders and reduce positions. It cannot withdraw, change limits or add keys (owner-only instructions).
- Refusals are recorded only when the failed transaction lands: an agent that sends with preflight on gets the error back but leaves no event. The page says so.
- Test: `services/phoenix/e2e-agent.ts` (API, fresh keys on the fork) and `e2e-agent-ui.ts` (the real page with a mock wallet).

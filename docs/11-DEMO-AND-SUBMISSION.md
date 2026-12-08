# 11 — Demo and submission

## Rules that matter (event page)
- One main track ($50k, 6 places), judged on: real user and problem, working end-to-end demo, why Solana, quality of execution.
- Submit with at least one link (GitHub, live demo, or video). Only work built during the hackathon counts; say what's new; open-source components are fine if declared (we build on Phoenix's `rise-public` example code — declare it).
- No sponsor bounty fits (Spark's is pm-AMM). Mention Helius RPC if used (free hackathon plan).

## Demo video (under 3 min, recorded on the live test-network demo)
Say "test network, fake money" once, early. Nothing here uses real funds; mainnet Solscan links do not exist, so show the verify script instead.

Before recording: run `reset-marks.ts` on the server (fresh prices), open the site with a funded test wallet, have `./scripts/verify/run.sh` output ready in a terminal.

| time | screen | say |
|---|---|---|
| 0:00 | Title, then Discover page | "Letting someone trade for you means trusting them with everything. On Phoenix a delegate key can trade any size at any price. Firebreak puts a guard in between. This is a test network with fake money." |
| 0:15 | Discover: Fork BTC and Fork SOL leaders, verified stats | "These traders' records come from real Phoenix fills, not claims." |
| 0:30 | Follow drawer: pick leader, set box to $50, size ratio, weekend mode on, approve in wallet | "I choose exactly how much this copy can use: $50. Firebreak opens a separate Phoenix box with only that money. My main account is untouched. My wallet signs every step." |
| 1:00 | Account page: the box row | "Worst case for this copy is the box, not my account." |
| 1:10 | Leader trades (run `e2e-box-copy.ts` in a side terminal) then the box shows the mirrored position | "The leader trades, my box copies it through the guard, sized to my ratio." |
| 1:30 | Leader sends an oversized order; box row shows the refusal with error code and plain reason | "Oversized for my limits: refused on-chain, with a code and a reason. Every refusal is an event." |
| 1:50 | Weekend: stock-perp order refused (fork clock warp or the `guard` e2e output) | "Stock perps on a closed session: refused." |
| 2:05 | Stop the copy: box closes, money back | "One click ends the copy and returns the money to my account." |
| 2:20 | Escape hatch: `fork-e2e.sh escape` output: simulated venue admin change, keeper exits to the owner's wallet only | "If the venue shows danger signs, a keeper pulls funds out, only to my own pre-registered wallet." |
| 2:40 | Terminal: `./scripts/verify/run.sh` passing, then README | "Every check has a test that proves it allows and refuses. Verify it yourself in ten minutes, no keys, no money." |
| 2:55 | Close card: repo and live URL | "Firebreak: copy traders, with a hard limit on what each copy can use." |

Say honestly if asked: liquidation of a box is untested (Phoenix has no public liquidation instruction), so the claim is "worst case: the box", and it is not on mainnet or audited.

## Submission text skeleton
- **Problem**, **What it does**, **How it works** (guard PDA as Phoenix position authority; checks; events), **Why Solana**, **What's real** (mainnet txs, verify script), **What's new during the hackathon**, **Built with** (Phoenix Rise SDK/CPI, Pinocchio, LiteSVM, Helius, Squads/Swig, Next.js), **Roadmap** (World event-risk mode, venue adapters, Solflare embed).

## Checklist
- Public repo with README, docs, verify script.
- Mainnet Solscan links.
- Video uploaded.
- Live app URL.
- Clear "built during hackathon" statement.

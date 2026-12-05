# 11 — Demo and submission

## Rules that matter (event page)
- One main track ($50k, 6 places), judged on: real user and problem, working end-to-end demo, why Solana, quality of execution.
- Submit with at least one link (GitHub, live demo, or video). Only work built during the hackathon counts; say what's new; open-source components are fine if declared (we build on Phoenix's `rise-public` example code — declare it).
- No sponsor bounty fits (Spark's is pm-AMM). Mention Helius RPC if used (free hackathon plan).

## Demo video (≤3 min)
1. **Hook (15s):** "Letting someone trade for you on Solana means trusting them with everything. On Phoenix, a delegate key can trade any size at any price. We fixed that."
2. **Follow (40s):** pick a verified leader → set max loss $50, weekend mode on → one signature. Show money stays in the follower's own Phoenix account.
3. **Copy live (40s):** leader trades → follower copied within limits (Solscan link). Leader goes oversized → follower's copy refused `6001/7001` with the human reason.
4. **Weekend (20s):** stock-perp entry refused on a closed session (local fork with clock warp if not a weekend).
5. **Operator + agent (25s):** sample agent explains an order; refused order shows why.
6. **Escape hatch (25s):** local fork simulates a venue admin change → keeper pulls funds to the home wallet in the next slot.
7. **Close (15s):** "Every check on-chain. Verify it yourself in 10 minutes." Show the script.

## Submission text skeleton
- **Problem**, **What it does**, **How it works** (guard PDA as Phoenix position authority; checks; events), **Why Solana**, **What's real** (mainnet txs, verify script), **What's new during the hackathon**, **Built with** (Phoenix Rise SDK/CPI, Pinocchio, LiteSVM, Helius, Squads/Swig, Next.js), **Roadmap** (World event-risk mode, venue adapters, Solflare embed).

## Checklist
- Public repo with README, docs, verify script.
- Mainnet Solscan links.
- Video uploaded.
- Live app URL.
- Clear "built during hackathon" statement.

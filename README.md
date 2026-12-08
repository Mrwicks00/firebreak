# Firebreak

**Copy the best Phoenix traders, with a hard limit on what each copy can risk.**

Firebreak is a Solana program that sits between you and your Phoenix perps account. It becomes the account's trading key and checks every order against rules you set. It cannot move your money. On top of that sit copy trading, an operator layer for bots and agents, and an escape hatch.

Built for the Solana Foundation Perps and Prediction Markets hackathon.

**Live demo (test network, fake money):** https://firebreak-demo-beryl.vercel.app/

## The problem

Perps traders lose money to three things: their own oversized orders, copy trading that gives a stranger control of the account, and venues that fail. Firebreak addresses all three without taking custody.

## How it works

1. **Guard.** You delegate trading on your Phoenix account to the Firebreak program. Every order passes through it first. It refuses orders that break your rules: allowed markets, order size, price band, daily loss budget, weekend mode for stock perps. A refused order returns a specific error code and emits an event.
2. **Copy boxes.** When you follow a trader, Firebreak opens one isolated Phoenix sub-account (a *box*) funded with only the amount you choose. The copy engine trades inside that box. Worst case, you lose the box, not the rest of your account. Stopping a copy closes the box.
3. **Escape hatch.** A keeper can pull funds out of a venue when on-chain warning signs appear. Funds can only go to the wallet you registered in advance.
4. **Operators.** One operator key (a bot, an agent, a manager) can trade for many customers, each with their own limits.

The guard never holds your funds and cannot withdraw to anyone but you.

## Verify it yourself

You need no keys and no money. Everything runs on a local simulator against Phoenix's real mainnet programs.

Requirements: Rust, Solana/Agave CLI 4.4.x, Node 20+, and an RPC URL (a free Helius key works) used once to download Phoenix's programs.

```bash
export HELIUS_RPC_URL=...        # never printed or stored
./scripts/verify/run.sh          # builds the guard, runs all program and service tests
```

To also run the proofs against a local mainnet fork (Surfpool):

```bash
./scripts/fork-start.sh          # terminal 1
./scripts/verify/run.sh fork     # terminal 2
```

Other useful commands:

| command | what it shows |
|---|---|
| `./scripts/fork-e2e.sh copy` | a leader trade mirrored into a follower through the guard |
| `./scripts/fork-e2e.sh escape` | escape hatch exit to the owner's wallet |
| `node services/phoenix/e2e-box-copy.ts` | copy trading with an isolated box, end to end |

## What is in the repo

| path | what |
|---|---|
| `programs/guard` | the on-chain program (Rust, Pinocchio) and its LiteSVM tests |
| `services` | copy engine, indexer and leaderboard, account API, keepers, sample agent (TypeScript) |
| `app` | the web app (Next.js): discover traders, follow, manage boxes |
| `deploy` | setup for the public test-network demo |
| `scripts` | build, test, fork and verify scripts |
| `docs` | design and specs |

Architecture of the live demo: browser (Vercel) → account server (HTTPS) → local mainnet fork running Phoenix's real programs. The server builds unsigned transactions and your wallet signs them. Nothing signs on your behalf.

## Known limits

- **Test network only.** The demo runs on a local mainnet fork. It has not been deployed to mainnet. Phoenix is not on devnet.
- **Box losses are not proven bounded.** A box is funded with a fixed amount, but liquidation, bad debt and auto-deleveraging of a box could not be tested because Phoenix has no public liquidation instruction and its code is closed. So the promise is "worst case: the box", not a hard guarantee.
- **Escape-hatch accounts get no boxes.**
- **Development program ID.** Mainnet needs a new program ID, an upgrade-authority freeze and an independent audit. None of that has happened.
- **Not audited.** Do not use with real funds.

## Docs

| file | what |
|---|---|
| `CLAUDE.md` | build rules |
| `TASKS.md` | build checklist and status |
| `docs/01-PRODUCT.md` | problem, users, competitors |
| `docs/02-ARCHITECTURE.md` | components and data flows |
| `docs/03-PROGRAM-SPEC.md` | accounts, instructions, checks, error codes, events |
| `docs/04-COPY-ENGINE.md` | how leader fills are mirrored |
| `docs/05-LEADERBOARD.md` | verified trader stats |
| `docs/06-APP.md` | the web app |
| `docs/07-WEEKEND-MODE.md` | closed-session protection |
| `docs/08-ESCAPE-HATCH.md` | automatic exit |
| `docs/09-OPTIONAL-MODULES.md` | event-risk mode, cool-off, adapters, explaining agent |
| `docs/10-TESTING.md` | test plan, gates, fork setup |
| `docs/11-DEMO-AND-SUBMISSION.md` | demo script and submission text |
| `docs/12-PHOENIX-REFERENCE.md` | Phoenix program IDs, layouts, gotchas |
| `docs/13-RISKS-AND-OPEN-QUESTIONS.md` | what could break |
| `docs/14-ISOLATED-SUBACCOUNTS.md` | copy boxes design |

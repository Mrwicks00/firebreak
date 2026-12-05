# Firebreak

**Firebreak: copy the best Phoenix traders. Never lose more than you set.**

A Solana program that becomes the trading key of a user's Phoenix perps account and checks every order against limits the user sets (markets, size, price band, daily loss, weekend mode). On top of it: non-custodial copy trading of traders with verified on-chain records, an operator layer for agents and bots, and an escape hatch that pulls funds out of a venue when on-chain danger signs appear.

Built for the Solana Foundation **Perps and Prediction Markets** hackathon (main track; judges Phoenix, World, Solflare).

## Status
- Go/no-go test **passed** (2026-12-05): a program PDA holding Phoenix position authority placed a market order by CPI (24 base lots filled) and refused an over-cap order with `Custom(6001)` before Phoenix saw it. See `docs/10-TESTING.md`.

## Docs (read in order)
| file | what |
|---|---|
| `CLAUDE.md` | rules for whoever builds this (agent or human) |
| `TASKS.md` | ordered build checklist, everything in scope incl. optional modules |
| `docs/01-PRODUCT.md` | problem, users, headline, evidence, competitors, why we win |
| `docs/02-ARCHITECTURE.md` | components and data flows |
| `docs/03-PROGRAM-SPEC.md` | on-chain program: accounts, PDAs, instructions, checks, errors, events |
| `docs/04-COPY-ENGINE.md` | off-chain service that mirrors leader fills into followers |
| `docs/05-LEADERBOARD.md` | verified trader stats from Phoenix fills |
| `docs/06-APP.md` | web app (follower, leader, operator screens) |
| `docs/07-WEEKEND-MODE.md` | closed-session protection for stock perps |
| `docs/08-ESCAPE-HATCH.md` | auto-exit when a venue shows exploit warning signs |
| `docs/09-OPTIONAL-MODULES.md` | World event-risk mode, cool-off mode, venue adapters, Pyth cross-check, explaining sample agent |
| `docs/10-TESTING.md` | gate result, test plan, verify-it-yourself script |
| `docs/11-DEMO-AND-SUBMISSION.md` | demo script, video, submission text |
| `docs/12-PHOENIX-REFERENCE.md` | program IDs, verified code refs, gotchas |
| `docs/13-RISKS-AND-OPEN-QUESTIONS.md` | what could break and what to check first |

## Files already here
- `phoenix-guard-gate.patch` — the gate test as a patch on `Ellipsis-Labs/rise-public@eee611d`.
- `RUN-gate-test.md` — how the gate test was run.

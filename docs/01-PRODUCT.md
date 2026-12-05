# 01 — Product (Firebreak)

## One line
Firebreak: copy the best Phoenix traders, or let an agent trade for you, and never lose more than you set: limits enforced on-chain, money never leaves your account.

## Three-line definition
1. Enforceable trading limits for agents, bots and copy-trading on Phoenix, Solana's perps exchange.
2. Users keep funds in their own Phoenix account and set limits (market, size, price band, daily loss, weekend mode); a Solana program checks every order and refuses anything over the line.
3. Leaders and operators keep their builder fees and get a provable on-chain record, so followers no longer trust a server or a screenshot.

## The problem
- Letting someone else trade for you (an AI agent, a bot, a copy-trading leader) means handing over a key or funds.
- Phoenix's delegate key can't withdraw, but it can trade **anything, any size, any price, any hour**. Phoenix delegate permissions are on/off bits plus an expiry and an action count — no size, market, price or loss limits (verified: `rise-public` `rust/accounts/src/permission.rs:24-35`, `rust/accounts/src/trader/capabilities.rs:13-23`).
- Copy trading elsewhere has two famous failures: fake track records and no downside control (pooled custodial vaults; exchange custody).
- Retail on Phoenix mostly loses: one sample found 247 of 317 random Phoenix wallets lost money after fees (claimed, hackathon entrant).
- Weekend stock-perp pricing is thin: Phoenix prices stock perps from its own book when the US market is closed (bounded 5–20%); a ~3.5% weekend move liquidated ~$13M of longs on another venue (TradeXYZ XYZ100, claimed).
- Venues get exploited, and depositors lose: Drift (~$295M, 2026-04-01; attack setup visible on-chain days before), Velocity insurance drain (2026-11-25).

## Users
| user | job | what they get |
|---|---|---|
| Follower (retail, often in Solflare) | let a better trader trade for me without losing everything | pick a verified leader, set max loss, follow, stop in one tap |
| Leader (profitable Phoenix trader) | get paid for being good | builder fee on every copied trade, verified profile |
| Operator (agent/bot runner) | prove to customers my agent can't blow them up | on-chain enforced limits per customer, one operator key, fee intact |
| Depositor (anyone with funds on a perp venue) | don't be in the venue when it gets drained | escape hatch moves funds home on danger signs |

## Headline features
1. Guard program as Phoenix position authority with per-account limits.
2. Non-custodial copy trading with a hard max loss per follower.
3. Verified leaderboard from on-chain Phoenix fills.
4. Operator mode: one operator key, many customer accounts, builder fee passthrough.
5. Weekend mode for stock perps.
6. On-chain log of every allowed and refused order.
7. Escape hatch (smart-account owner + keeper that can only withdraw to the owner).
Optional modules (we build them too): World event-risk mode, cool-off (tilt) mode, venue adapters, Pyth cross-check, explaining sample agent — see `09-OPTIONAL-MODULES.md`.

## Why Solana / why Phoenix
- Phoenix separates trading authority from withdrawal on-chain and exposes CPI, so a program can be the trading key (proven by our gate test).
- Every Phoenix fill is on-chain, so leader records can't be faked.
- Phoenix is a judge; Solflare (judge) routes in-wallet perps to Phoenix.

## Competitors and how we differ
| product | covers | gap we fill |
|---|---|---|
| Phoenix delegate permissions | trade-only key, expiry, action count | no size/market/price/loss limits |
| Xorr Finance (Stocklana 5th, $15k) | agents trade spot xStocks via SPL approvals; server enforces daily cap/end date; Pyth off-hours guard | spot only; limits partly server-side; we do leveraged perps with every check on-chain, for any operator |
| Guardrail (this hackathon) | on-chain limits for one owner's agent on Velocity | one owner, Velocity, no weekend mode, no copy trading |
| Brake (this hackathon) | loss limits, custodial | custody |
| GLAM delegate ACLs | allow/deny whole operations on Drift/Jupiter/Kamino | no Phoenix, no size/price/loss |
| Cobo Pact / WAIaaS | off-chain policy engines for Hyperliquid/Drift | off-chain, custodial or server-trusted |
| Memecoin copy bots (GMGN etc.) | spot copy trading | hold keys; no perps; no enforced max loss |
| Hyperliquid vaults | perps copy via pooled vault | custodial, pooled, leader can blow it up |
| SolGuard / Helius Watchtower / SF Microscope | alert on program admin changes | alerts only; escape hatch acts on them for depositors |

## Judge fit
- Phoenix: more safe flow and builder-fee economy on Phoenix.
- Solflare: a "copy with max loss" button is a natural in-wallet feature.
- World: event-risk mode reads World market odds as a risk signal (optional module).

## Evidence ids (chain-brain)
sig-0308 (Phoenix delegate primitives; operator limits off-chain), sig-0310 (weekend thin-book liquidations), sig-0313 (retail losses), sig-0187/0203/0264 (Drift admin + durable nonce), sig-0197 (Velocity insurance drain), sig-0306 (each venue own risk engine). Recon: `chain-brain/pages/recon/2026-12-03-solana-perps-pm.md`.

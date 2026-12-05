# 05 — Verified leaderboard

Stats computed only from on-chain Phoenix fills, so nobody can fake a record.

## Data
- Indexer stores every fill for tracked trader accounts (Bitquery Phoenix API or own Helius indexer; Bitquery `Trader` is a position PDA — map PDA → owner wallet via Phoenix trader account derivation `["trader", authority, pda_index, subaccount]`).
- Daily equity snapshots from Hawkeye margin views.

## Stats per leader
30/90-day PnL and return, max drawdown, win rate, average leverage, liquidations count, trades per week, markets traded, weekend exposure, time since last liquidation, follower count and follower PnL.

## Ranking rules
- Exclude accounts with < 20 trades or < 14 days history.
- Penalize liquidations and leverage > 10x; show risk score next to return.
- Flag self-trade/linked-wallet patterns (same funding source both sides) as "unverified volume".

## Leader onboarding
Leader claims a profile by signing a message with the trader wallet; sets display name, builder code (Flight), fee.

## As built (section 7, `services/leaderboard`)
- Stats (30 and 90 day) come from indexed fills, equity snapshots and copy links: PnL (sum of fills' realised PnL), return (PnL over equity at window start), max drawdown over snapshots, win rate over closing fills, average leverage, liquidations, time since last liquidation, trades per week, markets, weekend share (UTC Sat/Sun, display only), follower count and follower PnL (latest follower equity minus the equity snapshotted at follow time).
- Rules: at least 20 trades in 90 days and 14 days of history, else listed as excluded with the reason. `riskScore = min(100, 15 x liquidations + 5 x (avg leverage - 10x) + half the max drawdown in %)`; `score = 90-day return x (100 - riskScore) / 100`. The risk score is always shown beside the raw return.
- Unverified volume: the `wallet_flags` table removes a leader from the ranked list with its reason. Nothing populates it yet (needs funding-source analysis).
- PDA -> wallet: `["trader", authority, [pda_index, subaccount]]` under Phoenix, checked against Rust-generated fixtures. Claiming a profile = `POST /leaders/claim` with an ed25519 signature by the trader wallet over a message with a fresh nonce (10 min window); the wallet must derive the trader account; a profile cannot be taken over by another wallet; fee <= 100 bps and needs a builder code.
- API: `GET /leaders`, `/leaders/:trader`, `/followers/:trader/jobs`, `/traders/:trader/events`, `POST /leaders/claim`, `/health`.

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

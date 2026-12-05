# 02 — Architecture

## Components
```
                 ┌──────────────── off-chain ─────────────────┐
 Phoenix fills ─▶│ Indexer ──▶ Leaderboard API ──▶ Web app    │◀── follower / leader / operator
 (Helius WS)     │    │                                       │
                 │    └──▶ Copy engine ──┐   Sample agent ──┐ │
                 │                       │                  │ │
                 │  Danger monitor ──▶ Escape keeper        │ │
                 └───────────────────────┼──────────────────┼─┘
                                         ▼                  ▼
 ┌──────────────────────── on-chain (Solana) ──────────────────────────┐
 │ Guard program                                                        │
 │   Limits PDA (per trader account)   Guard authority PDA (signs CPI)  │
 │   CopyLink PDA (follower→leader)    Operator PDA                     │
 │        │ CPI invoke_signed as position authority                     │
 │        ▼                                                             │
 │ Phoenix Eternal (EtrnLz…)  Hawkeye (RiSeVw3…, margin views)          │
 │ Flight (F1ight…, builder fees)                                        │
 │ Smart-account owner (Squads v4 / Swig) ── escape-hatch policy        │
 └──────────────────────────────────────────────────────────────────────┘
```

## Who signs what
| action | signer | path |
|---|---|---|
| set/loosen/tighten limits | owner (trader wallet or smart account) | guard `init_limits` / `update_limits` |
| delegate trading to guard | owner | Phoenix `DelegateTrader` → guard authority PDA |
| place/cancel order (agent, operator, copy engine) | allowed caller key (agent/operator/copy engine) | guard `guarded_*` → CPI signed by guard PDA |
| withdraw | owner only (Phoenix requires trader wallet signer) | Phoenix directly |
| revoke | owner | guard `revoke` + Phoenix `DelegateTrader` back to owner / close |
| escape | keeper key allowed by smart-account policy | smart account executes Phoenix withdraw to owner's registered wallet |

## Data flows
1. **Follow:** follower connects wallet → delegates Phoenix position authority to guard PDA → creates Limits + CopyLink (leader, size ratio, max loss) in one or two txs.
2. **Copy:** leader trades on Phoenix normally → indexer sees the fill (Helius websocket/logs on Eternal) → copy engine computes follower size → sends `guarded_market_order` per follower → guard checks limits → CPI to Phoenix or refuse.
3. **Agent/operator:** agent decides → calls guard with operator key → same checks.
4. **Weekend:** guard reads closed-session state (see `07`) → refuses risk-increasing orders on stock markets or applies lower caps.
5. **Escape:** danger monitor watches venue program authority, Squads config, durable nonces, admin params → keeper triggers smart-account withdraw to owner.
6. **Leaderboard:** indexer stores fills per trader account → stats API → app.

## Repo layout (target)
```
programs/guard/            Pinocchio program
  src/{lib,seeds,state,errors,events,checks}.rs
  src/ix/{init_limits,update_limits,apply_pending,register_caller,guarded_market_order,
          guarded_limit_order,cancel_order,follow,unfollow,revoke,set_weekend,log_*}.rs
  tests/                   LiteSVM tests (Phoenix mainnet binaries)
services/indexer/          Phoenix fill indexer → Postgres
services/copy-engine/      mirrors leader fills into guarded follower orders
services/danger-monitor/   escape-hatch signals + keeper
services/sample-agent/     demo agent that explains its orders
app/                       Next.js web app
scripts/verify/            "verify it yourself" local-fork script
docs/
```

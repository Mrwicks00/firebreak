# Section 7 plan: off-chain services (TypeScript, dependency-free)

Environment: no network (npm/RPC/Helius unreachable), no bun/tsc. So: Node 24 native TS type stripping,
`node:sqlite`, `node:test`, `fetch`; zero npm dependencies. Anything needing Phoenix's HTTP SDK or a live RPC sits
behind an interface (`RpcClient`, `FillSource`, `Sender`) with fakes in tests; adapters are written but only
exercised against fakes and golden fixtures generated from the Rust program.

- [x] A. Golden fixtures from Rust (events, ix data, PDAs) + `services/lib`: base58, PDA, borsh, events, errors, ix encoders
- [x] B. Indexer: SQLite schema, RPC poller (cursor, retries), guard-event ingestion, fill ingestion via FillSource
- [x] C. Copy engine: sizing, guarded-order builder, retry/backoff, refusal handling (no retry), reconciler
- [x] D. Leaderboard: stats from fills, ranking rules, API (node:http), PDA -> wallet mapping
- [x] E. Sample agent that explains each order/refusal
- [x] F. Docs, TASKS, commit

Rules kept: no keys in repo (engine key read from env at run time, never logged), nothing signs/sends unless a
`Sender` with a key is configured by the operator; dry-run is the default.

## Review
- 50 TS tests + Rust golden test; services run offline. Built to interfaces where Phoenix HTTP/live RPC/signing are needed.
- Found: Node's strip-only TS mode rejects constructor parameter properties; use explicit fields.
- Not built: live Sender, Phoenix adapters, wallet-link detection (documented in services/README.md).

# Section 8: escape hatch via a Firebreak exit authority (user-approved design)

Findings that drove it: Phoenix withdraw only pays into a token account owned by the signing authority (tests/probe_withdraw.rs), and Squads/Swig cannot pin the destination of a keeper's withdraw. So a Firebreak PDA becomes the Phoenix *authority* of an opt-in trader account and is the only thing that can sign for it.

User's four conditions (each needs a test or a verifiable check):
1. Opt-in only: a normal account is untouched; only `escape_enable` creates an exit-authority trader.
2. The program forwards the withdrawal to the owner's pre-registered home wallet in the same transaction; nothing else is possible (no instruction signs for the exit PDA except register / deposit / delegate-to-guard / withdraw-to-home).
3. Only the owner can change the home wallet, and only with a delay (queue -> wait -> apply; cancel).
4. No admin key; program upgrade frozen. Verified by a script that reads the ProgramData upgrade authority (must be none) and a test that no instruction takes a hardcoded signer.

Design
- `Exit` PDA `["exit", owner]` = the Phoenix authority. Holds owner, trader_account, home, pending_home, pending_ready_ts, home_delay_secs (>= 24h, fixed at enable).
- Vault = the exit PDA's ATA of the collateral mint (transient; swept to home on every withdraw).
- Instructions 18-24: escape_enable, escape_delegate (position authority -> guard PDA only), escape_deposit, escape_withdraw (owner or keeper; keeper = Caller role 3), escape_home_queue / apply / cancel.
- Keeper (role 3) may only reduce-only close, cancel and escape_withdraw (never open risk, 6002). Keeper-triggered withdraw also pauses the guard.
- Errors 8001 EscapeNotAuthorized (signer not owner/keeper), 8002 WrongDestination (not the home ATA), 8003 HomeChangeNotReady, 8004 EscapeDelayTooShort. Every refusal emits EscapeRefused.
- `init_limits` accepts the exit PDA as trader authority only if it is the signer's own.
- Side effect: with an exit trader the owner can only trade through the guard, closing the "owner bypasses the guard" gap.

Tasks
- [x] A. Rust: state, errors (+docs/03 +TS table), events, seeds, 7 instructions, init_limits relax, keeper role rules
- [x] B. LiteSVM tests: opt-in, enable/deposit/withdraw to home (funds land at home), 8001 stranger/unregistered, 8002 wrong destination, keeper cannot open risk (6002), keeper exit pauses guard, home change needs delay (8003 early, ok after) and owner only, delay floor 8004, exit PDA cannot be made to sign anything else
- [x] C. TS: encoders + golden, danger monitor (signals), keeper (close -> withdraw), tests with fakes
- [ ] D. Fork demo: venue admin change simulated -> monitor fires -> keeper exits next slot, funds at home (real Phoenix on the fork)
- [ ] E. Immutability: verify script (upgrade authority none) on the fork, docs/08 + docs/03 + docs/13, TASKS.md, commit

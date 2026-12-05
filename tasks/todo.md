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

# Firebreak services (TypeScript, zero dependencies)

Node >= 24 (native TypeScript type stripping, `node:sqlite`, `node:test`). No npm install.

```
npm test                      # 50 tests; golden fixtures come from the Rust program
node run.ts                   # indexer loop + leaderboard API (needs HELIUS_RPC_URL, GUARD_PROGRAM_ID)
```

| dir | what |
|---|---|
| `lib/` | base58, PDA derivation, borsh, guard events and errors, instruction encoders, SQLite store, RPC client |
| `indexer/` | guard events from the program's transactions (resumable, idempotent) + fills via a `FillSource` |
| `copy-engine/` | sizing, guarded-order builder, retry/refusal policy, reconciler |
| `leaderboard/` | stats, ranking rules, signed leader claim, HTTP API |
| `sample-agent/` | demo momentum agent that explains every order and refusal |

`test/fixtures/golden.json` is written by `programs/guard/tests/golden.rs` (`UPDATE_GOLDEN=1 cargo test -p firebreak-guard --test golden`): events, instruction bytes and PDAs. The Rust test fails if the file is stale and the TS tests decode the same bytes, so the two sides cannot drift.

Safety: nothing here holds or loads a private key. Senders are an interface; the shipped one is a dry run. The RPC URL (it may carry an API key) is never logged.

## `phoenix/` (real adapters and fork tooling, has npm dependencies)
`@ellipsis-labs/rise` and `@solana/kit` live only in `services/phoenix` so the core stays dependency-free. Real adapters (`adapters.ts`): on-chain trader positions via the SDK decoder, Hawkeye `ViewMargin` equity, position-diff fill source, market resolver from Phoenix metadata, a `ForkSender` that signs with a throwaway fork key. Scenarios: `scripts/fork-e2e.sh setup|guard|copy` (see docs/10-TESTING.md).

## Not built (needs network or the operator's key)
- A mainnet `Sender`: `ForkSender` signs with a throwaway fork key and only talks to the local fork; nothing signs on mainnet.
- Mainnet fills stream (Phoenix WebSocket) for `FillSource`; the fork adapter uses position diffs. Equity, positions and markets adapters are real and run on the fork.
- Wallet-link ("same funding source") detection: the `wallet_flags` table and its ranking effect exist; nothing fills it yet.

# Firebreak — build rules

## Read first
`README.md`, then `TASKS.md`, then the doc for the task you're on. `docs/12-PHOENIX-REFERENCE.md` for every Phoenix detail; never guess an account layout or program ID.

## Stack
- On-chain: Rust, **Pinocchio** (same as Phoenix's example program), `phoenix-rise` with `features = ["cpi"]`, edition 2024. Build with `cargo-build-sbf` from Agave/Solana CLI 4.4.x (older platform-tools lack edition 2024).
- Tests: LiteSVM via `phoenix-rise-litesvm-test`, Phoenix mainnet binaries fetched with `PHOENIX_MAINNET_BPF_PROGRAMS=1` and an RPC URL (Helius free hackathon plan).
- Off-chain: TypeScript (Node 20+), `@solana/kit` or web3.js, Phoenix TS SDK from `rise-public/ts`, Postgres (or SQLite for the hackathon).
- App: Next.js + Tailwind, Solana wallet adapter (Solflare + Phantom).

## Non-negotiables
- The guard never holds user funds and can never withdraw to anyone but the owner (escape hatch: only to the owner's pre-registered wallet).
- Every refusal returns a specific error code and emits an event; every allowed order emits an event.
- Every check has a LiteSVM test that proves both pass and refuse.
- No keys or secrets in the repo; test keys generated at runtime; `.env` gitignored.
- No mainnet funds: build, test and demo on LiteSVM and a Surfpool local mainnet fork (docs/10-TESTING.md); devnet optional; nothing signs or sends on the owner's behalf without asking.
- Full error handling, retries and failure paths in the copy engine and keepers.

## Conventions
- Errors: `6000+` guard, `7000+` copy, `8000+` escape hatch (see `docs/03-PROGRAM-SPEC.md`).
- Seeds are byte-string constants in one `seeds.rs`.
- One instruction per file; account validation in a `load()` like the Rise example.
- Commit small; each task in `TASKS.md` ends with passing tests.

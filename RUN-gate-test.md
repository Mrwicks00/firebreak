# Phoenix limits guard: go/no-go test

What it proves, on a local copy of Phoenix's real mainnet programs, with no money:
1. A guard program address (PDA) can hold a trader's Phoenix trading permission and place a market order.
2. The guard refuses an order over its size cap before Phoenix sees it (error 6001).
3. Phoenix rejects the guard before the owner delegates to it.

## Run it (on your machine)

Needs Rust and a recent Agave/Solana CLI (platform-tools with Rust edition 2024 support).

```sh
git clone https://github.com/Ellipsis-Labs/rise-public
cd rise-public
git checkout eee611d
git apply /path/to/phoenix-guard-gate.patch

cargo-build-sbf --manifest-path programs/example-program/Cargo.toml

PHOENIX_MAINNET_BPF_PROGRAMS=1 \
PHOENIX_MAINNET_RPC_URL=https://api.mainnet-beta.solana.com \
cargo test --manifest-path programs/example-program/Cargo.toml --test guard_gate -- --nocapture
```

`PHOENIX_MAINNET_BPF_PROGRAMS=1` downloads Phoenix, Ember, Hawkeye and Flight program binaries from mainnet once and caches them under `target/deploy/.cache`. A Helius or other RPC URL works too.

## Reading the result
- `test guard_pda_places_order_and_enforces_cap ... ok` → the idea is buildable. The patch now has four tests (add `guard_pda_places_and_cancels_limit_order`, `mark_price_readable_in_cpi_and_tracks_oracle`, `full_guard_path_band_and_compute`); all must be `ok`.
- A line saying tests were skipped → the Phoenix binaries or the example .so were not found; check the build step and the RPC URL.
- Failure on the "within cap" step → Phoenix refused the PDA as position authority; send me the printed logs.

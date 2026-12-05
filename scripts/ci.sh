#!/usr/bin/env bash
# Build the guard (SBF) and run all tests against Phoenix's real mainnet binaries in LiteSVM.
#
# RPC: set HELIUS_RPC_URL (or PHOENIX_MAINNET_RPC_URL). Only needed when the binary cache in
# .cache/phoenix-bpf is missing or older than 24h. The URL contains a key: it is never printed.
# Offline escape hatch: ALLOW_STALE_PHOENIX_CACHE=1 re-stamps the cache so old binaries are
# reused (fine for logic tests; refresh before judging Phoenix-version-sensitive behavior).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"

command -v cargo-build-sbf >/dev/null || { echo "cargo-build-sbf not found: install Solana/Agave CLI 4.4.x"; exit 1; }
ver="$(solana --version 2>/dev/null | awk '{print $2}')"
case "$ver" in 4.4.*) ;; *) echo "need Solana CLI 4.4.x (older platform-tools lack edition 2024), found '${ver:-none}'"; exit 1;; esac

CACHE="$PWD/.cache/phoenix-bpf"
mkdir -p "$CACHE"
export PHOENIX_MAINNET_BPF_PROGRAMS=1
export PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR="$CACHE"
RPC="${PHOENIX_MAINNET_RPC_URL:-${HELIUS_RPC_URL:-}}"
[ -n "$RPC" ] && export PHOENIX_MAINNET_RPC_URL="$RPC"

fp="$CACHE/mainnet-bpf-programs.fingerprint"
if [ -f "$fp" ]; then
  age=$(( $(date +%s) - $(stat -c %Y "$fp") ))
  if [ "$age" -gt 86400 ]; then
    if [ -n "$RPC" ]; then echo "phoenix cache is $((age/3600))h old: refreshing via RPC"
    elif [ "${ALLOW_STALE_PHOENIX_CACHE:-0}" = 1 ]; then touch "$fp"; echo "WARNING: reusing $((age/3600))h-old Phoenix binaries (ALLOW_STALE_PHOENIX_CACHE=1)"
    else echo "Phoenix cache is $((age/3600))h old and no RPC set: export HELIUS_RPC_URL=... (or ALLOW_STALE_PHOENIX_CACHE=1)"; exit 2; fi
  fi
elif [ -z "$RPC" ]; then
  echo "no Phoenix binary cache and no RPC: export HELIUS_RPC_URL=..."; exit 2
fi

echo "== build SBF =="
cargo-build-sbf --manifest-path programs/guard/Cargo.toml
echo "== test =="
cargo test -p firebreak-guard -- "$@"
if [ $# -eq 0 ] && command -v node >/dev/null; then
  echo "== services (node $(node -v)) =="
  (cd services && node --test --experimental-sqlite test/*.test.ts)
fi

#!/usr/bin/env bash
# Start a local mainnet fork (Surfpool) on 127.0.0.1:8899. Foreground; run it in its own terminal.
#   ./scripts/fork-start.sh        (reads HELIUS_RPC_URL from .env; the URL is passed by env var, never on the command line)
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; [ -f .env ] && . ./.env; set +a
: "${HELIUS_RPC_URL:?set HELIUS_RPC_URL in .env}"
BIN=.cache/bin/surfpool
[ -x "$BIN" ] || { echo "surfpool not found at $BIN (see docs/10-TESTING.md: download the v1.9.0 linux-x64 release)"; exit 2; }
mkdir -p .cache/fork && cd .cache/fork
export SURFPOOL_DATASOURCE_RPC_URL="$HELIUS_RPC_URL"
# Slots advance per transaction, not with the wall clock: Phoenix's oracle accounts are copied from mainnet
# when first read and do not refresh, so a free-running clock would age them past the guard's freshness window.
exec ../../"$BIN" start --no-tui --no-studio --no-deploy --ci --port 8899 --ws-port 8900 --block-production-mode transaction

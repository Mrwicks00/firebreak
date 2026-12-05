#!/usr/bin/env bash
# Prepare the running fork: deploy guard, freeze clock, register + activate + fund a Phoenix trader.
set -euo pipefail
cd "$(dirname "$0")/../services/phoenix"
export NODE_OPTIONS="--dns-result-order=ipv4first"
[ -d node_modules ] || npm install --no-audit --no-fund --loglevel=error
node setup.ts
node register.ts alice
node activate.ts alice
node deposit.ts alice 2000000000

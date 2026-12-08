#!/usr/bin/env bash
# Run ON the server once, after setup.sh: makes two demo leaders the Discover page can list (they trade on the fork).
set -euo pipefail
cd ~/firebreak/services/phoenix
set -a; . ../../.env; set +a
export NODE_OPTIONS=--dns-result-order=ipv4first
node reset-marks.ts
node seed-leader.ts lead-btc BTC 150 "Fork BTC"
node seed-leader.ts lead-sol SOL 150 "Fork SOL"
echo "leaders seeded"

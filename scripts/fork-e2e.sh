#!/usr/bin/env bash
# End-to-end on the local fork (start it first with ./scripts/fork-start.sh in another terminal):
#   1. ./scripts/fork-e2e.sh setup   deploy guard, create + activate + fund the two Phoenix traders (fresh fork only)
#   2. ./scripts/fork-e2e.sh guard   guard vs live Phoenix state: allowed order, 6001, 6009 on real NVDA flags
#   3. ./scripts/fork-e2e.sh copy    leader trades on Phoenix; indexer + copy engine mirror it through the guard
#   4. ./scripts/fork-e2e.sh escape  escape hatch: exit-authority trader, refusals, simulated venue admin change -> keeper exit
set -euo pipefail
cd "$(dirname "$0")/../services/phoenix"
set -a; [ -f ../../.env ] && . ../../.env; set +a
export NODE_OPTIONS="--dns-result-order=ipv4first"
case "${1:-}" in
  setup) ../../scripts/fork-setup.sh ;;
  guard) node e2e-guard.ts ;;
  copy)  node e2e-copy.ts ;;
  escape) node setup.ts && node e2e-escape.ts ;;
  *) echo "usage: $0 setup|guard|copy|escape"; exit 2 ;;
esac

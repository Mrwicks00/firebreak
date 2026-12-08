#!/usr/bin/env bash
# Verify Firebreak yourself. No keys, no money: everything runs on LiteSVM (and optionally a local fork).
#
#   export HELIUS_RPC_URL=...        # only to download Phoenix's mainnet programs once; never printed
#   ./scripts/verify/run.sh          # build + every program test + every service test
#   ./scripts/verify/run.sh fork     # also run the live-fork proofs (needs ./scripts/fork-start.sh running)
set -uo pipefail
cd "$(dirname "$0")/../.."
[ -f .env ] && { set -a; . ./.env; set +a; }

pass=0; fail=0
step() { # step "what it proves" command...
  local what="$1"; shift
  printf '\n== %s ==\n' "$what"
  if "$@" 2>&1 | sed -E 's/(api-key=)[^&" ]+/\1***/g' | tail -n 12; [ "${PIPESTATUS[0]}" -eq 0 ]; then
    printf 'PASS  %s\n' "$what"; pass=$((pass+1))
  else
    printf 'FAIL  %s\n' "$what"; fail=$((fail+1))
  fi
}

step "Guard builds and all program tests pass (every check proven to allow and to refuse, on Phoenix's real binaries)" ./scripts/ci.sh

if [ "${1:-}" = fork ]; then
  curl -s -m 3 -X POST 127.0.0.1:8899 -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' >/dev/null \
    || { echo "No fork on 127.0.0.1:8899. Start it first: ./scripts/fork-start.sh"; exit 2; }
  step "Fork: fresh setup (deploy guard, create and fund two Phoenix traders)" ./scripts/fork-e2e.sh setup
  step "Fork: guard allows a good order and refuses a bad one on live Phoenix state" ./scripts/fork-e2e.sh guard
  step "Fork: leader trade is mirrored into a follower through the guard" ./scripts/fork-e2e.sh copy
  step "Fork: escape hatch exits to the owner's wallet only" ./scripts/fork-e2e.sh escape
fi

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

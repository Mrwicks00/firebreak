#!/usr/bin/env bash
# Prepare the running fork: deploy guard, register + activate + fund two Phoenix traders (alice = follower,
# leader). Surfpool sometimes answers "Internal error" the first time it reads a large Phoenix account, so every
# step is retried.
set -euo pipefail
cd "$(dirname "$0")/../services/phoenix"
export NODE_OPTIONS="--dns-result-order=ipv4first"
[ -d node_modules ] || npm install --no-audit --no-fund --loglevel=error
retry() { for i in 1 2 3 4; do if out=$("$@" 2>&1); then echo "$out" | cut -c1-140; return 0; fi; sleep 2; done; echo "$out" | tail -5 | cut -c1-200; return 1; }
retry node setup.ts
for who in alice leader; do
  retry node register.ts "$who"
  retry node activate.ts "$who"
  retry node deposit.ts "$who" 2000000000
done

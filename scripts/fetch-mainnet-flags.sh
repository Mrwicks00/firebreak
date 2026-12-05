#!/usr/bin/env bash
# Read-only: fetch the real mainnet Phoenix perp asset map for programs/guard/tests/mainnet_flags.rs.
#   set -a; . ./.env; set +a; ./scripts/fetch-mainnet-flags.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${HELIUS_RPC_URL:?set HELIUS_RPC_URL}"
API=${PHOENIX_API_URL:-https://perp-api.phoenix.trade}
MAP=$(curl -s -m 30 "$API/exchange/keys" | python3 -c 'import sys,json;print(json.load(sys.stdin)["perpAssetMap"])')
mkdir -p .cache/mainnet
curl -s -m 120 -X POST -H 'content-type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getAccountInfo\",\"params\":[\"$MAP\",{\"encoding\":\"base64\"}]}" \
  "$HELIUS_RPC_URL" -o .cache/mainnet/am.json
python3 - <<'PY'
import json,base64
r=json.load(open('.cache/mainnet/am.json'))['result']; v=r['value']
assert v['owner']=='EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih','asset map is not Phoenix-owned'
b=base64.b64decode(v['data'][0]); open('.cache/mainnet/perp_asset_map.bin','wb').write(b)
print('asset map slot',r['context']['slot'],'bytes',len(b))
PY
rm -f .cache/mainnet/am.json
echo "now: (cd programs/guard && cargo test --test mainnet_flags -- --nocapture)"

#!/usr/bin/env bash
# One-shot setup for the public demo server (Ubuntu, AWS EC2). Run ON the server as the ubuntu user:
#   bash deploy/setup.sh <public-ip-with-dashes>      e.g. bash deploy/setup.sh 3-134-111-180
# The API is served at https://<that>.sslip.io (free name that points at the IP; Caddy gets the certificate).
# Before running: put the project in ~/firebreak and a file ~/firebreak/.env containing
#   HELIUS_RPC_URL=...        (the RPC key lives ONLY here, never in git)
#   ALLOWED_ORIGIN=https://<your-vercel-site>
set -euo pipefail
HOST="${1:?usage: setup.sh <ip-with-dashes>, e.g. 3-134-111-180}.sslip.io"
cd ~/firebreak
[ -f .env ] || { echo "missing ~/firebreak/.env"; exit 1; }
chmod 600 .env

sudo apt-get update -y
sudo apt-get install -y curl ca-certificates debian-keyring debian-archive-keyring apt-transport-https gnupg
# Node 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
# Caddy (HTTPS in front of the API)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
sudo apt-get update -y && sudo apt-get install -y caddy

# Surfpool (the fork) v1.9.0
mkdir -p .cache/bin
if [ ! -x .cache/bin/surfpool ]; then
  curl -fsSL -o /tmp/surfpool.tgz https://github.com/solana-foundation/surfpool/releases/download/v1.9.0/surfpool-linux-x64.tar.gz
  tar -xzf /tmp/surfpool.tgz -C .cache/bin surfpool && chmod +x .cache/bin/surfpool
fi

(cd services/phoenix && npm install --no-audit --no-fund --loglevel=error)

sed "s/__HOST__/$HOST/" deploy/Caddyfile | sudo tee /etc/caddy/Caddyfile >/dev/null
for u in firebreak-fork firebreak-api firebreak-refresh; do sed "s|__HOME__|$HOME|g;s|__USER__|$USER|g" "deploy/$u.service" | sudo tee "/etc/systemd/system/$u.service" >/dev/null; done
sudo systemctl daemon-reload
sudo systemctl enable --now firebreak-fork
sleep 20
(cd services/phoenix && NODE_OPTIONS=--dns-result-order=ipv4first node setup.ts)   # deploys the guard onto the fork
sudo systemctl enable --now firebreak-api firebreak-refresh
sudo systemctl restart caddy
echo "API: https://$HOST/api/leaders"

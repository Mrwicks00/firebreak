# Public demo (docs/15)

Website on Vercel, API + fork on one AWS server. Test network only: free pretend funds, no real money.

## You do (about 15 minutes)
1. **Build the program** on your computer: `cargo-build-sbf --manifest-path programs/guard/Cargo.toml` (see scripts/ci.sh for PATH).
2. **Copy the project to the server** (key file stays on your computer; replace the path and IP):
   `rsync -az -e "ssh -i ~/firebreak-demo.pem" --exclude node_modules --exclude .git --exclude app --exclude .cache ./ ubuntu@3.134.111.180:~/firebreak/`
   Also send the built program: `scp -i ~/firebreak-demo.pem target/deploy/guard.so ubuntu@3.134.111.180:~/firebreak/target/deploy/` (make the folder first with `ssh ... mkdir -p ~/firebreak/target/deploy`).
3. **Create `~/firebreak/.env` on the server** with `HELIUS_RPC_URL=...` and `ALLOWED_ORIGIN=https://<your-vercel-site>` (edit it there; never commit it).
4. On the server: `bash deploy/setup.sh 3-134-111-180` then `bash deploy/seed.sh`.
5. **Vercel:** import the repo, root directory `app`, env var `NEXT_PUBLIC_API_URL=https://3-134-111-180.sslip.io`.
6. Put your Vercel address in `ALLOWED_ORIGIN` on the server and run `sudo systemctl restart firebreak-api`.

## What runs
- `firebreak-fork`: Surfpool fork of mainnet (port 8899, closed to the internet).
- `firebreak-api`: account API on 8787, behind Caddy HTTPS. Rate-limited; only ALLOWED_ORIGIN may call it from a browser.
- `firebreak-refresh`: refreshes stale market data every 20 min.

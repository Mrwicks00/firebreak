// Leaderboard + follower API (node:http). Read-only except `POST /leaders/claim`, which needs a wallet signature.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Store } from "../lib/db.ts";
import { claimMessage, matchTraderAccount, verifyWalletSignature } from "../lib/wallets.ts";
import { leaderboard, rankOne } from "./rank.ts";

const MAX_FEE_BPS = 100; // same cap the guard enforces on operator registrations
const NONCE_WINDOW_SECS = 600;

export interface ClaimRequest {
  ownerWallet: string;
  traderAccount: string;
  displayName: string;
  builderCode?: string;
  feeBps?: number;
  /** Unix seconds as a string; must be recent so a signature cannot be replayed later. */
  nonce: string;
  /** base64 ed25519 signature of `claimMessage(traderAccount, displayName, nonce)` by `ownerWallet`. */
  signature: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function claimLeader(store: Store, r: ClaimRequest, now: number): { traderAccount: string; displayName: string } {
  const name = (r.displayName ?? "").trim();
  if (name.length < 2 || name.length > 32) throw new ApiError(400, "display name must be 2-32 characters");
  if (r.feeBps !== undefined && (r.feeBps < 0 || r.feeBps > MAX_FEE_BPS)) throw new ApiError(400, `fee must be 0-${MAX_FEE_BPS} bps`);
  if ((r.feeBps ?? 0) > 0 && !r.builderCode) throw new ApiError(400, "a fee needs a builder code");
  const nonce = Number(r.nonce);
  if (!Number.isFinite(nonce) || Math.abs(now - nonce) > NONCE_WINDOW_SECS) throw new ApiError(400, "stale or invalid nonce");
  if (!matchTraderAccount(r.ownerWallet, r.traderAccount)) throw new ApiError(400, "trader account does not belong to that wallet");
  const ok = verifyWalletSignature(r.ownerWallet, claimMessage(r.traderAccount, name, r.nonce), Uint8Array.from(Buffer.from(r.signature, "base64")));
  if (!ok) throw new ApiError(401, "bad signature");
  const existing = store.db.prepare("SELECT owner_wallet FROM leaders WHERE trader_account = ?").get(r.traderAccount) as { owner_wallet: string } | undefined;
  if (existing && existing.owner_wallet !== r.ownerWallet) throw new ApiError(409, "already claimed by another wallet");
  store.db
    .prepare(
      `INSERT INTO leaders (trader_account, owner_wallet, display_name, builder_code, fee_bps, claimed_ts) VALUES (?,?,?,?,?,?)
       ON CONFLICT(trader_account) DO UPDATE SET display_name = excluded.display_name, builder_code = excluded.builder_code, fee_bps = excluded.fee_bps`,
    )
    .run(r.traderAccount, r.ownerWallet, name, r.builderCode ?? null, r.feeBps ?? null, now);
  return { traderAccount: r.traderAccount, displayName: name };
}

const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

async function readBody(req: IncomingMessage, limit = 16_384): Promise<string> {
  let n = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new ApiError(413, "body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createApi(store: Store, opts: { now?: () => number } = {}): Server {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(toJson(body));
  };
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const parts = url.pathname.split("/").filter(Boolean);
      if (req.method === "OPTIONS") {
        res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST", "access-control-allow-headers": "content-type" });
        return void res.end();
      }
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
      if (req.method === "GET" && url.pathname === "/leaders") return send(res, 200, { leaders: leaderboard(store, now()) });
      if (req.method === "GET" && parts[0] === "leaders" && parts.length === 2) {
        if (!store.trackedLeaders().includes(parts[1])) throw new ApiError(404, "unknown leader");
        return send(res, 200, rankOne(store, parts[1], now()));
      }
      if (req.method === "POST" && url.pathname === "/leaders/claim") {
        let body: ClaimRequest;
        try {
          body = JSON.parse(await readBody(req)) as ClaimRequest;
        } catch (e) {
          if (e instanceof ApiError) throw e;
          throw new ApiError(400, "invalid JSON");
        }
        return send(res, 200, claimLeader(store, body, now()));
      }
      if (req.method === "GET" && parts[0] === "followers" && parts[2] === "jobs" && parts.length === 3) {
        const rows = store.db.prepare("SELECT leader_fill, status, attempts, code, signature, detail, updated_ts FROM copy_jobs WHERE follower = ? ORDER BY updated_ts DESC LIMIT 100").all(parts[1]);
        return send(res, 200, { jobs: rows });
      }
      if (req.method === "GET" && parts[0] === "traders" && parts[2] === "events" && parts.length === 3) {
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
        const rows = store.db.prepare("SELECT signature, slot, ts, type, body FROM guard_events WHERE trader = ? ORDER BY ts DESC, slot DESC LIMIT ?").all(parts[1], limit) as { body: string }[];
        return send(res, 200, { events: rows.map((r) => ({ ...r, body: JSON.parse(r.body) })) });
      }
      throw new ApiError(404, "not found");
    } catch (e) {
      if (e instanceof ApiError) return send(res, e.status, { error: e.message });
      return send(res, 500, { error: "internal error" }); // never leak internals
    }
  });
}

// Read-only account API for the web app (node:http). Nothing here signs or sends; it decodes chain state and
// guard events into the shape the account page draws.
//   GET /api/accounts          -> guarded trader accounts the program knows about (owner + trader)
//   GET /api/account/:trader   -> AccountView
import { createServer, type Server } from "node:http";
import type { Store } from "../lib/db.ts";
import type { Limits } from "../lib/limits.ts";
import type { ExitAccount } from "../lib/exit.ts";
import { ApiError, claimLeader, type ClaimRequest } from "../leaderboard/api.ts";
import type { LeaderCard } from "../leaderboard/view.ts";
import { buildAccountView, type AccountView, type EventRow, type MarketMeta } from "./view.ts";

export interface AccountPorts {
  traders(): Promise<{ trader: string; owner: string }[]>;
  limits(trader: string): Promise<Limits | null>;
  exit(owner: string): Promise<ExitAccount | null>;
  margin(trader: string): Promise<{ equity: bigint; liquidatable: boolean } | null>;
  markets(): Promise<Map<number, MarketMeta>>;
  now(): Promise<bigint> | bigint;
  /** Pull new guard events into the store (throttled by the server). */
  sync(): Promise<void>;
  /** Discover cards: tracked leaders ranked from indexed data. */
  leaders(): Promise<LeaderCard[]>;
}

async function readBody(req: import("node:http").IncomingMessage, limit = 16_384): Promise<string> {
  let n = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new ApiError(413, "body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function accountView(ports: AccountPorts, store: Store, trader: string): Promise<AccountView | null> {
  const limits = await ports.limits(trader);
  if (!limits) return null;
  // A venue read failing must not hide the owner's own limits: show them without live equity.
  const [margin, exit, markets, now] = await Promise.all([
    ports.margin(trader).catch(() => null),
    ports.exit(limits.owner).catch(() => null),
    ports.markets().catch(() => new Map<number, MarketMeta>()),
    ports.now(),
  ]);
  const rows = store.db.prepare("SELECT type, ts, body FROM guard_events WHERE trader = ? ORDER BY ts DESC, slot DESC, idx DESC LIMIT 80").all(trader) as unknown as { type: string; ts: number; body: string }[];
  const events: EventRow[] = rows.map((r) => ({ type: r.type, ts: r.ts, body: JSON.parse(r.body) }));
  const mine = exit && exit.traderAccount === trader ? exit : null; // an Exit for another account is not this one's
  return buildAccountView({ limits, equity: margin?.equity ?? null, liquidatable: margin?.liquidatable ?? false, exit: mine, events, markets, now: Number(now) });
}

export function createAccountServer(ports: AccountPorts, store: Store, o: { origin?: string; syncEveryMs?: number } = {}): Server {
  // Local app only: echo the caller's origin when it is a loopback address (localhost and 127.0.0.1 are different origins).
  const allowed = (h: string | undefined) => (o.origin ? (h === o.origin ? h : undefined) : /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(h ?? "") ? h : undefined);
  let lastSync = 0;
  let syncing: Promise<void> | null = null;
  const sync = () => {
    if (syncing) return syncing;
    if (Date.now() - lastSync < (o.syncEveryMs ?? 2_000)) return Promise.resolve();
    syncing = ports.sync().catch(() => {}).finally(() => { lastSync = Date.now(); syncing = null; });
    return syncing;
  };
  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "access-control-allow-methods": "GET,POST", "access-control-allow-headers": "content-type", ...(allowed(req.headers.origin) ? { "access-control-allow-origin": allowed(req.headers.origin) as string, vary: "origin" } : {}), "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === "OPTIONS") return send(204, {});
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (req.method === "POST" && path === "/api/leaders/claim") {
        // Signature-checked inside claimLeader: only the wallet that owns the trader account can name it.
        const body = JSON.parse(await readBody(req)) as ClaimRequest;
        return send(200, claimLeader(store, body, Math.floor(Date.now() / 1000)));
      }
      if (req.method !== "GET") return send(405, { error: "read-only" });
      if (path === "/api/leaders") return send(200, await ports.leaders());
      if (path === "/api/accounts") return send(200, await ports.traders());
      const m = /^\/api\/account\/([^/]+)$/.exec(path);
      if (m) {
        if (!BASE58.test(m[1])) return send(400, { error: "not a trader account address" });
        await sync();
        const v = await accountView(ports, store, m[1]);
        return v ? send(200, v) : send(404, { error: "no guard on that account" });
      }
      return send(404, { error: "not found" });
    } catch (e) {
      if (e instanceof ApiError) return send(e.status, { error: e.message });
      if (e instanceof SyntaxError) return send(400, { error: "invalid JSON" });
      // Never echo internals (an RPC url can carry a key).
      console.error("account api:", e instanceof Error ? e.message.replace(/api-key=[^&\s"]+/g, "api-key=***") : "error");
      return send(502, { error: "could not read chain state" });
    }
  });
}

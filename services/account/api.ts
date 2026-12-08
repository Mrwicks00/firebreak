// Read-only account API for the web app (node:http). Nothing here signs or sends; it decodes chain state and
// guard events into the shape the account page draws.
//   GET /api/accounts          -> guarded trader accounts the program knows about (owner + trader)
//   GET /api/account/:trader   -> AccountView
//   GET /api/agents/:trader    -> AgentsView (keys allowed to trade on it, what they did, refusals explained)
import { createServer, type Server } from "node:http";
import type { Store } from "../lib/db.ts";
import type { Limits } from "../lib/limits.ts";
import type { ExitAccount } from "../lib/exit.ts";
import { ApiError, claimLeader, type ClaimRequest } from "../leaderboard/api.ts";
import type { LeaderCard } from "../leaderboard/view.ts";
import type { CallerAcct } from "../lib/callers.ts";
import { buildAgentsView, callersSeen, type AgentsView } from "./agents.ts";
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
  /** The isolated box behind a copy link keyed by `parent`, or null for a cross-margin copy. Absent = no box reads. */
  box?(parent: string, leader: string): Promise<BoxView | null>;
  /** Caller registrations for these keys on this trader account (absent keys are skipped). Absent = the agents route answers 404. */
  callers?(trader: string, keys: string[]): Promise<CallerAcct[]>;
  /** Wallet transactions (unsigned builders + relay). Absent = those routes answer 404. */
  tx?: TxPorts;
}

export interface WalletStatus {
  wallet: string; trader: string; registered: boolean; collateralUsd: number | null;
  guard: boolean; engineAllowed: boolean; solLamports: number;
}
export type BuildRequest =
  | { action: "register"; wallet: string }
  | { action: "deposit"; wallet: string; amountUsd: number }
  | { action: "pause" | "resume"; wallet: string }
  | { action: "revoke"; wallet: string; unfollow: string[] }
  | { action: "follow_box"; wallet: string; leaderTrader: string; leaderOperator?: string; sizeRatioBps: number; boxUsd: number; market: string; weekendReduced: boolean }
  | { action: "box_top_up"; wallet: string; leaderTrader: string; amountUsd: number }
  | { action: "box_stop"; wallet: string; leaderTrader: string }
  | { action: "agent_connect"; wallet: string; agentKey: string; maxOrderUsd: number; expiresHours: number; markets: string[]; maxLossUsd: number; weekendReduced: boolean }
  | { action: "agent_remove"; wallet: string; agentKey: string }
  | { action: "follow"; wallet: string; leaderTrader: string; leaderOperator?: string; sizeRatioBps: number; maxLossUsd: number; markets: string[]; weekendReduced: boolean };
/** Would the guard let this agent's order through right now? Read-only: simulated, never sent. */
export interface OrderCheck { wallet: string; agentKey: string; market: string; side: "buy" | "sell"; sizeUsd: number }
export interface OrderVerdict {
  verdict: "allowed" | "refused" | "unavailable";
  code: number | null; name: string | null; explain: string; next: string | null;
  /** What was tested, in plain words. */
  tested: string;
}
export interface TxPorts {
  status(wallet: string): Promise<WalletStatus>;
  faucet(wallet: string): Promise<void>;
  activate(wallet: string): Promise<void>;
  build(req: BuildRequest): Promise<{ label: string; tx: string }[]>;
  send(signedTxBase64: string): Promise<{ signature: string }>;
  /** Simulate an agent order against the live guard. Absent = the check route answers 404. */
  checkOrder?(req: OrderCheck): Promise<OrderVerdict>;
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const SYMBOL = /^[A-Za-z0-9]{1,12}$/;

/** Strict shape check of an untrusted build request; throws ApiError(400). */
export function parseBuildRequest(raw: unknown): BuildRequest {
  const r = raw as Record<string, unknown>;
  const bad = (m: string) => new ApiError(400, m);
  if (!r || typeof r !== "object") throw bad("body must be an object");
  if (typeof r.wallet !== "string" || !BASE58.test(r.wallet)) throw bad("wallet must be a base58 address");
  const wallet = r.wallet;
  if (r.action === "register") return { action: "register", wallet };
  if (r.action === "pause" || r.action === "resume") return { action: r.action, wallet };
  if (r.action === "revoke") {
    const list = r.unfollow ?? [];
    if (!Array.isArray(list) || list.length > 8 || !list.every((x) => typeof x === "string" && BASE58.test(x))) throw new ApiError(400, "unfollow must be up to 8 leader accounts");
    return { action: "revoke", wallet, unfollow: list as string[] };
  }
  if (r.action === "deposit") {
    if (typeof r.amountUsd !== "number" || !(r.amountUsd > 0) || r.amountUsd > 100_000) throw bad("amountUsd must be between 0 and 100,000");
    return { action: "deposit", wallet, amountUsd: r.amountUsd };
  }
  if (r.action === "follow_box") {
    if (typeof r.leaderTrader !== "string" || !BASE58.test(r.leaderTrader)) throw bad("leaderTrader must be a base58 address");
    if (r.leaderOperator !== undefined && r.leaderOperator !== "" && (typeof r.leaderOperator !== "string" || !BASE58.test(r.leaderOperator))) throw bad("leaderOperator must be a base58 address");
    if (typeof r.sizeRatioBps !== "number" || !Number.isInteger(r.sizeRatioBps) || r.sizeRatioBps < 100 || r.sizeRatioBps > 20_000) throw bad("sizeRatioBps must be 100-20000");
    if (typeof r.boxUsd !== "number" || !(r.boxUsd >= 5) || r.boxUsd > 100_000) throw bad("boxUsd must be 5-100,000");
    if (typeof r.market !== "string" || !SYMBOL.test(r.market)) throw bad("a box copies exactly one market");
    return { action: "follow_box", wallet, leaderTrader: r.leaderTrader, leaderOperator: (r.leaderOperator as string) || undefined, sizeRatioBps: r.sizeRatioBps, boxUsd: r.boxUsd, market: r.market, weekendReduced: r.weekendReduced === true };
  }
  if (r.action === "box_top_up") {
    if (typeof r.leaderTrader !== "string" || !BASE58.test(r.leaderTrader)) throw bad("leaderTrader must be a base58 address");
    if (typeof r.amountUsd !== "number" || !(r.amountUsd >= 1) || r.amountUsd > 100_000) throw bad("amountUsd must be 1-100,000");
    return { action: "box_top_up", wallet, leaderTrader: r.leaderTrader, amountUsd: r.amountUsd };
  }
  if (r.action === "box_stop") {
    if (typeof r.leaderTrader !== "string" || !BASE58.test(r.leaderTrader)) throw bad("leaderTrader must be a base58 address");
    return { action: "box_stop", wallet, leaderTrader: r.leaderTrader };
  }
  if (r.action === "agent_connect") {
    if (typeof r.agentKey !== "string" || !BASE58.test(r.agentKey)) throw bad("agentKey must be a base58 address");
    if (r.agentKey === wallet) throw bad("the agent key must be different from your own wallet");
    if (typeof r.maxOrderUsd !== "number" || !(r.maxOrderUsd >= 0) || r.maxOrderUsd > 1_000_000) throw bad("maxOrderUsd must be 0-1,000,000 (0 = no extra cap)");
    if (typeof r.expiresHours !== "number" || !Number.isInteger(r.expiresHours) || r.expiresHours < 0 || r.expiresHours > 8_760) throw bad("expiresHours must be 0-8760 (0 = never)");
    if (typeof r.maxLossUsd !== "number" || !(r.maxLossUsd >= 1) || r.maxLossUsd > 100_000) throw bad("maxLossUsd must be 1-100,000");
    if (!Array.isArray(r.markets) || r.markets.length === 0 || r.markets.length > 16 || !r.markets.every((x) => typeof x === "string" && SYMBOL.test(x))) throw bad("markets must be 1-16 symbols");
    return { action: "agent_connect", wallet, agentKey: r.agentKey, maxOrderUsd: r.maxOrderUsd, expiresHours: r.expiresHours, markets: r.markets as string[], maxLossUsd: r.maxLossUsd, weekendReduced: r.weekendReduced === true };
  }
  if (r.action === "agent_remove") {
    if (typeof r.agentKey !== "string" || !BASE58.test(r.agentKey)) throw bad("agentKey must be a base58 address");
    return { action: "agent_remove", wallet, agentKey: r.agentKey };
  }
  if (r.action === "follow") {
    if (typeof r.leaderTrader !== "string" || !BASE58.test(r.leaderTrader)) throw bad("leaderTrader must be a base58 address");
    if (r.leaderOperator !== undefined && r.leaderOperator !== "" && (typeof r.leaderOperator !== "string" || !BASE58.test(r.leaderOperator))) throw bad("leaderOperator must be a base58 address");
    if (typeof r.sizeRatioBps !== "number" || !Number.isInteger(r.sizeRatioBps) || r.sizeRatioBps < 100 || r.sizeRatioBps > 20_000) throw bad("sizeRatioBps must be 100-20000");
    if (typeof r.maxLossUsd !== "number" || !(r.maxLossUsd >= 1) || r.maxLossUsd > 100_000) throw bad("maxLossUsd must be 1-100,000");
    if (!Array.isArray(r.markets) || r.markets.length === 0 || r.markets.length > 16 || !r.markets.every((x) => typeof x === "string" && SYMBOL.test(x))) throw bad("markets must be 1-16 symbols");
    return { action: "follow", wallet, leaderTrader: r.leaderTrader, leaderOperator: (r.leaderOperator as string) || undefined, sizeRatioBps: r.sizeRatioBps, maxLossUsd: r.maxLossUsd, markets: r.markets as string[], weekendReduced: r.weekendReduced === true };
  }
  throw bad("unknown action");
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

/** Strict shape check of an untrusted order check; throws ApiError(400). */
export function parseOrderCheck(raw: unknown): OrderCheck {
  const r = raw as Record<string, unknown>;
  const bad = (m: string) => new ApiError(400, m);
  if (!r || typeof r !== "object") throw bad("body must be an object");
  if (typeof r.wallet !== "string" || !BASE58.test(r.wallet)) throw bad("wallet must be a base58 address");
  if (typeof r.agentKey !== "string" || !BASE58.test(r.agentKey)) throw bad("agentKey must be a base58 address");
  if (typeof r.market !== "string" || !SYMBOL.test(r.market)) throw bad("market must be a symbol");
  if (r.side !== "buy" && r.side !== "sell") throw bad("side must be buy or sell");
  if (typeof r.sizeUsd !== "number" || !(r.sizeUsd > 0) || r.sizeUsd > 10_000_000) throw bad("sizeUsd must be above 0");
  return { wallet: r.wallet, agentKey: r.agentKey, market: r.market, side: r.side, sizeUsd: r.sizeUsd };
}

/** Agents allowed on an account, what each did, and the refusals explained. Keys come from the account's own events plus any the owner names. */
export async function agentsView(ports: AccountPorts, store: Store, trader: string, extraKeys: string[]): Promise<AgentsView | null> {
  const limits = await ports.limits(trader);
  if (!limits || !ports.callers) return null;
  const rows = store.db.prepare("SELECT type, ts, body FROM guard_events WHERE trader = ? ORDER BY ts DESC, slot DESC, idx DESC LIMIT 400").all(trader) as unknown as { type: string; ts: number; body: string }[];
  const events: EventRow[] = rows.map((r) => ({ type: r.type, ts: r.ts, body: JSON.parse(r.body) }));
  const keys = [...new Set([...extraKeys, ...callersSeen(events.filter((e) => e.body.caller !== limits.owner))])].slice(0, 24);
  const [callers, markets, now] = await Promise.all([ports.callers(trader, keys), ports.markets().catch(() => new Map<number, MarketMeta>()), ports.now()]);
  return buildAgentsView({ trader, owner: limits.owner, callers, events, markets, now: Number(now) });
}

/** What a copy's own box looks like right now, read from chain (null = a cross-margin copy). */
export interface BoxView {
  child: string; index: number; fundedUsd: number; pendingTopUpUsd: number; topUpReadyTs: number;
  equityUsd: number | null; liquidatable: boolean; hasPosition: boolean | null;
}
export interface FollowingRow { leader: string; name: string | null; sizePct: number; maxLossUsd: number; feeBps: number; sinceTs: number; box?: BoxView | null }

/** Leaders this account is copying right now, from the indexed copy links (newest first). */
export function followingOf(store: Store, trader: string): FollowingRow[] {
  const rows = store.db.prepare(
    `SELECT c.leader, c.size_ratio_bps, c.max_loss, c.fee_bps, c.opened_ts, l.display_name AS name
       FROM copy_links c LEFT JOIN leaders l ON l.trader_account = c.leader
      WHERE c.follower = ? AND c.active = 1 ORDER BY c.opened_ts DESC`).all(trader) as unknown as { leader: string; size_ratio_bps: number; max_loss: string; fee_bps: number; opened_ts: number; name: string | null }[];
  return rows.map((r) => ({ leader: r.leader, name: r.name, sizePct: r.size_ratio_bps / 100, maxLossUsd: Number(r.max_loss) / 1e6, feeBps: r.fee_bps, sinceTs: r.opened_ts }));
}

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

/** Per-client request limiter (fixed window, in memory). Returns true when the request may go ahead. */
export function makeLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string): boolean => {
    const t = now();
    if (hits.size > 5_000) for (const [k, v] of hits) if (v.reset <= t) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.reset <= t) { hits.set(key, { n: 1, reset: t + windowMs }); return true; }
    return ++h.n <= max;
  };
}

export function createAccountServer(ports: AccountPorts, store: Store, o: { origin?: string; syncEveryMs?: number; trustProxy?: boolean } = {}): Server {
  // Public demo limits (docs/15): the free-money endpoints are the ones worth abusing; building and relaying are cheaper.
  const faucetOk = makeLimiter(3, 3_600_000), forkOk = makeLimiter(20, 3_600_000), txOk = makeLimiter(120, 60_000);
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
      if (req.method === "POST" && path.startsWith("/api/tx/") || req.method === "POST" && path.startsWith("/api/fork/")) {
        // Behind Caddy the real client is the first x-forwarded-for entry; otherwise it is the socket peer.
        const fwd = o.trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "";
        const who = fwd || req.socket.remoteAddress || "unknown";
        const allowedNow = path === "/api/fork/faucet" ? faucetOk(who) : path.startsWith("/api/fork/") ? forkOk(who) : txOk(who);
        if (!allowedNow) return send(429, { error: "Too many requests from your address. Wait a little and try again." });
        const tx = ports.tx;
        if (!tx) return send(404, { error: "not found" });
        const body = JSON.parse(await readBody(req, 8_192)) as Record<string, unknown>;
        if (path === "/api/tx/build") return send(200, { transactions: await tx.build(parseBuildRequest(body)) });
        if (path === "/api/tx/send") {
          if (typeof body.tx !== "string" || body.tx.length > 4_000 || !B64.test(body.tx)) throw new ApiError(400, "tx must be a base64 transaction");
          return send(200, await tx.send(body.tx));
        }
        if (path === "/api/tx/check") {
          if (!tx.checkOrder) return send(404, { error: "not found" });
          return send(200, await tx.checkOrder(parseOrderCheck(body)));
        }
        if (path === "/api/fork/faucet" || path === "/api/fork/activate") {
          if (typeof body.wallet !== "string" || !BASE58.test(body.wallet)) throw new ApiError(400, "wallet must be a base58 address");
          await (path === "/api/fork/faucet" ? tx.faucet(body.wallet) : tx.activate(body.wallet));
          return send(200, { ok: true });
        }
        return send(404, { error: "not found" });
      }
      if (req.method !== "GET") return send(405, { error: "read-only" });
      const w = /^\/api\/wallet\/([^/]+)$/.exec(path);
      if (w && ports.tx) {
        if (!BASE58.test(w[1])) return send(400, { error: "not a wallet address" });
        return send(200, await ports.tx.status(w[1]));
      }
      if (path === "/api/leaders") return send(200, await ports.leaders());
      const f = /^\/api\/following\/([^/]+)$/.exec(path);
      if (f) {
        if (!BASE58.test(f[1])) return send(400, { error: "not a trader account address" });
        await sync();
        const rows = followingOf(store, f[1]);
        if (ports.box) for (const r of rows) r.box = await ports.box(f[1], r.leader).catch(() => null);
        return send(200, rows);
      }
      const ag = /^\/api\/agents\/([^/]+)$/.exec(path);
      if (ag) {
        if (!BASE58.test(ag[1])) return send(400, { error: "not a trader account address" });
        const keys = (new URL(req.url ?? "/", "http://x").searchParams.get("keys") ?? "").split(",").filter(Boolean);
        if (keys.length > 12 || !keys.every((k) => BASE58.test(k))) return send(400, { error: "keys must be up to 12 base58 addresses" });
        await sync();
        const v = await agentsView(ports, store, ag[1], keys);
        return v ? send(200, v) : send(404, { error: "no guard on that account" });
      }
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

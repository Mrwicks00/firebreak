// What the agents page shows: every key allowed to trade on an account, what each one has done, and why the guard
// refused what it refused. Pure: callers and events in, view out.
import { guardError } from "../lib/errors.ts";
import type { CallerAcct } from "../lib/callers.ts";
import { ROLE_NAMES } from "../lib/callers.ts";
import { nextStepFor } from "../sample-agent/explain.ts";
import type { EventRow, MarketMeta } from "./view.ts";

export interface AgentRow {
  key: string;
  role: string;
  /** Dollar cap per order (null = only the account's own limits apply). */
  maxOrderUsd: number | null;
  /** Chain seconds (null = never). */
  expiresTs: number | null;
  status: "active" | "expired";
  allowed: number;
  refused: number;
  lastTs: number | null;
  topRefusal: { code: number; name: string; times: number } | null;
}
export interface AgentActivity {
  ts: number;
  key: string;
  ok: boolean;
  text: string;
  why: string;
  next: string | null;
  code: number | null;
}
export interface AgentsView {
  trader: string;
  now: number;
  /** Keys seen trading that have no registration any more (never registered, removed, or expired and cleaned up). */
  unknownKeys: string[];
  agents: AgentRow[];
  activity: AgentActivity[];
  totals: { allowed: number; refused: number };
}

const asset = (b: EventRow["body"]) => Number(b.market ?? 0);
const sym = (m: Map<number, MarketMeta>, a: number) => m.get(a)?.symbol ?? `market ${a}`;
const size = (m: Map<number, MarketMeta>, a: number, lots: number) => {
  const d = m.get(a)?.baseLotsDecimals;
  return d === undefined ? `${lots} lots` : `${lots / 10 ** d} ${sym(m, a)}`;
};

/** Event keys that trade on this account, newest activity first (the owner's own key is not an agent). */
export function callersSeen(events: EventRow[]): string[] {
  const seen = new Map<string, number>();
  for (const e of events) {
    if ((e.type === "OrderAllowed" || e.type === "OrderRefused") && typeof e.body.caller === "string" && !seen.has(e.body.caller)) seen.set(e.body.caller, e.ts);
  }
  return [...seen.keys()];
}

export function buildAgentsView(i: { trader: string; owner: string; callers: CallerAcct[]; events: EventRow[]; markets: Map<number, MarketMeta>; now: number }): AgentsView {
  const orders = i.events.filter((e) => (e.type === "OrderAllowed" || e.type === "OrderRefused") && e.body.caller !== i.owner);
  const reg = new Set(i.callers.map((c) => c.key));
  const rows: AgentRow[] = i.callers
    .filter((c) => c.role === 0 || c.role === 1) // agents and operators; the copy engine, keepers and event signers have their own screens
    .map((c) => {
      const mine = orders.filter((e) => e.body.caller === c.key);
      const refusals = new Map<number, number>();
      for (const e of mine) if (e.type === "OrderRefused") refusals.set(Number(e.body.code), (refusals.get(Number(e.body.code)) ?? 0) + 1);
      const top = [...refusals.entries()].sort((a, b) => b[1] - a[1])[0];
      const expired = c.expiresTs !== 0n && BigInt(i.now) >= c.expiresTs;
      return {
        key: c.key,
        role: ROLE_NAMES[c.role] ?? `role ${c.role}`,
        maxOrderUsd: c.maxNotionalUsd > 0n ? Number(c.maxNotionalUsd) / 1e6 : null,
        expiresTs: c.expiresTs !== 0n ? Number(c.expiresTs) : null,
        status: expired ? "expired" : "active",
        allowed: mine.filter((e) => e.type === "OrderAllowed").length,
        refused: mine.filter((e) => e.type === "OrderRefused").length,
        lastTs: mine[0]?.ts ?? null,
        topRefusal: top ? { code: top[0], name: guardError(top[0])?.name ?? String(top[0]), times: top[1] } : null,
      } satisfies AgentRow;
    });
  const activity: AgentActivity[] = orders.slice(0, 40).map((e) => {
    const a = asset(e.body);
    const key = String(e.body.caller);
    if (e.type === "OrderAllowed") {
      return { ts: e.ts, key, ok: true, text: `${Number(e.body.side) === 0 ? "Bought" : "Sold"} ${size(i.markets, a, Number(e.body.baseLots))}`, why: "Passed every check: caller, market, size, price band, loss budget, session and leverage.", next: null, code: null };
    }
    const code = Number(e.body.code);
    const err = guardError(code);
    return { ts: e.ts, key, ok: false, text: `Order on ${sym(i.markets, a)} refused`, why: `${err ? err.explain : "The guard refused it."} (${err ? `${err.name}, ` : ""}${code})`, next: nextStepFor(code) ?? null, code };
  });
  return {
    trader: i.trader,
    now: i.now,
    unknownKeys: callersSeen(orders).filter((k) => !reg.has(k)),
    agents: rows,
    activity,
    totals: { allowed: rows.reduce((n, r) => n + r.allowed, 0), refused: rows.reduce((n, r) => n + r.refused, 0) },
  };
}

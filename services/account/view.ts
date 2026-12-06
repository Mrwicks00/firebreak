// What the account page shows, computed from decoded chain state. Pure: no network, no clock of its own.
// Units: money on chain is in quote lots (1e-6 USD); base sizes are lots of 10^-baseLotsDecimals.
import type { Limits } from "../lib/limits.ts";
import type { ExitAccount } from "../lib/exit.ts";
import { guardError } from "../lib/errors.ts";

export interface MarketMeta { symbol: string; baseLotsDecimals: number; tickSize: number }
export interface EventRow { type: string; ts: number; body: Record<string, string | number> }

export interface FeedItem { ts: number; ok: boolean; text: string; note: string }
export interface AccountView {
  trader: string;
  owner: string;
  now: number;
  state: "active" | "paused" | "cooloff";
  cooloffUntilTs: number | null;
  equityUsd: number | null;
  liquidatable: boolean;
  loss: { usedUsd: number; budgetUsd: number; windowOpen: boolean; windowEndsTs: number | null };
  counters: { allowed: number; refused: number };
  limits: [string, string][];
  pending: null | { label: string; from: string; to: string; readyTs: number; ready: boolean };
  eventRisk: null | { maxLeverage: string; untilTs: number | null };
  escape: null | { home: string; homeDelaySecs: number; pendingHome: string | null; pendingReadyTs: number | null };
  feed: FeedItem[];
}

const usd = (quoteLots: bigint | number) => {
  const v = Number(quoteLots) / 1e6;
  return `$${v.toLocaleString("en-US", { maximumFractionDigits: v < 1 ? 6 : 2, minimumFractionDigits: v >= 1 ? 2 : 0 })}`;
};
const lev = (x100: number) => `${(x100 / 100).toFixed(1)}×`;
const bps = (b: number) => `±${(b / 100).toFixed(b % 100 === 0 ? 1 : 2)}%`;
export function duration(secs: number): string {
  if (secs % 86_400 === 0 && secs >= 86_400) return `${secs / 86_400} d`;
  if (secs % 3_600 === 0 && secs >= 3_600) return `${secs / 3_600} h`;
  if (secs % 60 === 0 && secs >= 60) return `${secs / 60} min`;
  return `${secs} s`;
}
const WEEKEND = ["Off", "Block new risk", "Reduced"];
export const short = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;

const le = (v: Uint8Array, o: number, n: number): bigint => {
  let x = 0n;
  for (let i = n - 1; i >= 0; i--) x = (x << 8n) | BigInt(v[o + i]);
  return x;
};

/** Queued loosening kinds (programs/guard/src/pending.rs): label, how to read the queued value, how to read the live one. */
const PENDING: Record<number, { label: string; to: (v: Uint8Array, m: Map<number, MarketMeta>) => string; from: (l: Limits, v: Uint8Array, m: Map<number, MarketMeta>) => string }> = {
  1: {
    label: "Market allowance",
    to: (v, m) => `${name(m, le(v, 0, 8))} up to ${lots(m, le(v, 0, 8), le(v, 8, 8))}`,
    from: (l, v, m) => {
      const i = l.allowedMarkets.findIndex((a, k) => a === le(v, 0, 8) && l.maxBaseLotsPerOrder[k] > 0n);
      return i < 0 ? "not allowed" : lots(m, l.allowedMarkets[i], l.maxBaseLotsPerOrder[i]);
    },
  },
  2: { label: "Max order", to: (v) => usd(le(v, 0, 8)), from: (l) => usd(l.maxNotionalUsd) },
  3: { label: "Max position", to: (v) => usd(le(v, 0, 8)), from: (l) => usd(l.maxPositionNotionalUsd) },
  4: { label: "Price band", to: (v) => bps(Number(le(v, 0, 2))), from: (l) => bps(l.priceBandBps) },
  5: { label: "Max leverage", to: (v) => lev(Number(le(v, 0, 2))), from: (l) => lev(l.maxLeverageX100) },
  6: { label: "Daily loss budget", to: (v) => usd(le(v, 0, 8)), from: (l) => usd(l.dailyLossBudgetQuote) },
  7: { label: "Loss window", to: (v) => duration(Number(le(v, 0, 4))), from: (l) => duration(l.lossWindowSecs) },
  8: { label: "Weekend mode", to: (v) => WEEKEND[v[0]] ?? "?", from: (l) => WEEKEND[l.weekendMode] ?? "?" },
  9: { label: "Weekend max leverage", to: (v) => lev(Number(le(v, 0, 2))), from: (l) => lev(l.weekendMaxLeverageX100) },
  10: { label: "Cool-off after liquidation", to: (v) => duration(Number(le(v, 0, 4))), from: (l) => duration(l.cooloffAfterLiqSecs) },
  11: { label: "Loosening delay", to: (v) => duration(Number(le(v, 0, 4))), from: (l) => duration(l.loosenDelaySecs) },
  12: { label: "Resume trading", to: () => "resume", from: () => "paused" },
  13: { label: "Event-risk leverage", to: (v) => lev(Number(le(v, 0, 2))), from: (l) => lev(l.eventMaxLeverageX100) },
  14: { label: "Event window cap", to: (v) => duration(Number(le(v, 0, 4))), from: (l) => duration(l.eventWindowCapSecs) },
};

const name = (m: Map<number, MarketMeta>, asset: bigint | number) => m.get(Number(asset))?.symbol ?? `market ${asset}`;
function lots(m: Map<number, MarketMeta>, asset: bigint, n: bigint): string {
  const d = m.get(Number(asset))?.baseLotsDecimals;
  return d === undefined ? `${n} lots` : `${Number(n) / 10 ** d} ${name(m, asset)}`;
}

export function feedItem(e: EventRow, m: Map<number, MarketMeta>): FeedItem | null {
  const b = e.body;
  const asset = Number(b.market ?? 0);
  switch (e.type) {
    case "OrderAllowed": {
      const meta = m.get(asset);
      const size = meta ? `${Number(b.baseLots) / 10 ** meta.baseLotsDecimals} ${meta.symbol}` : `${b.baseLots} lots`;
      return { ts: e.ts, ok: true, text: `${Number(b.side) === 0 ? "Bought" : "Sold"} ${size}`, note: "passed every check" };
    }
    case "OrderRefused": {
      const err = guardError(Number(b.code));
      return { ts: e.ts, ok: false, text: `Order on ${name(m, asset)} refused`, note: `${err ? err.explain : "Refused"} (${b.code})` };
    }
    case "Paused": return { ts: e.ts, ok: true, text: b.paused ? "Trading paused" : "Trading resumed", note: "by the owner" };
    case "Revoked": return { ts: e.ts, ok: false, text: "Guard access revoked", note: "by the owner" };
    case "LimitsChanged": return { ts: e.ts, ok: true, text: "Limits tightened", note: "effective immediately" };
    case "LoosenQueued": return { ts: e.ts, ok: true, text: "A loosening was queued", note: `waits until ${new Date(Number(b.readyTs) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` };
    case "CoolOffStarted": return { ts: e.ts, ok: false, text: "Cool-off started", note: Number(b.reason) === 0 ? "loss budget breached: no new risk until it ends" : "account was liquidatable: no new risk until it ends" };
    case "Followed": return { ts: e.ts, ok: true, text: `Started copying a leader at ${Number(b.sizeRatioBps) / 100}% size`, note: Number(b.feeBps) ? `pays the leader ${Number(b.feeBps) / 100}% per copied order` : "no leader fee" };
    case "Unfollowed": return { ts: e.ts, ok: true, text: "Stopped copying a leader", note: "" };
    case "EscapeEnabled": return { ts: e.ts, ok: true, text: "Escape hatch switched on", note: `exits go only to ${short(String(b.home))}` };
    case "EscapeExit": return { ts: e.ts, ok: true, text: "Collateral moved to the home wallet", note: Number(b.byKeeper) ? "by the keeper" : "by the owner" };
    case "EscapeRefused": return { ts: e.ts, ok: false, text: "Escape request refused", note: String(guardError(Number(b.code))?.name ?? b.code) };
    case "HomeChange": return { ts: e.ts, ok: true, text: ["Home wallet change queued", "Home wallet change applied", "Home wallet change cancelled"][Number(b.kind)] ?? "Home wallet change", note: "" };
    case "EventRiskSet": return { ts: e.ts, ok: true, text: "Event-risk window opened", note: "leverage is capped lower until it ends" };
    case "IsolatedOpened": return { ts: e.ts, ok: true, text: `Opened a box with $${(Number(b.fundedQuote) / 1e6).toFixed(2)} for this copy`, note: "losses stay inside the box's own margin" };
    case "TopUpQueued": return { ts: e.ts, ok: true, text: `Adding $${(Number(b.amount) / 1e6).toFixed(2)} to a box`, note: `copying waits until ${new Date(Number(b.readyTs) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` };
    case "TopUpApplied": return { ts: e.ts, ok: true, text: `Box top-up applied: now $${(Number(b.fundedQuote) / 1e6).toFixed(2)}`, note: "" };
    default: return null; // EquitySnapshot, OperatorRegistered: bookkeeping, not owner-facing
  }
}

export interface ViewInput {
  limits: Limits;
  equity: bigint | null;
  liquidatable: boolean;
  exit: ExitAccount | null;
  events: EventRow[]; // newest first
  markets: Map<number, MarketMeta>;
  now: number;
}

export function buildAccountView(i: ViewInput): AccountView {
  const { limits: l, now } = i;
  const cooling = l.cooloffUntilTs > BigInt(now);
  const windowOpen = l.windowStartTs > 0n && BigInt(now) < l.windowStartTs + BigInt(l.lossWindowSecs);
  const used = windowOpen && i.equity !== null && l.windowStartEquity > i.equity ? l.windowStartEquity - i.equity : 0n;
  const rows: [string, string][] = [];
  const allowed = l.allowedMarkets.map((a, k) => [a, l.maxBaseLotsPerOrder[k]] as const).filter(([, c]) => c > 0n);
  rows.push(["Markets", allowed.length ? allowed.map(([a]) => name(i.markets, a)).join(" · ") : "none"]);
  for (const [a, c] of allowed) rows.push([`Max order, ${name(i.markets, a)}`, lots(i.markets, a, c)]);
  rows.push(["Max order value", usd(l.maxNotionalUsd)], ["Max position", usd(l.maxPositionNotionalUsd)], ["Price band", bps(l.priceBandBps)], ["Max leverage", lev(l.maxLeverageX100)]);
  rows.push(["Daily loss budget", usd(l.dailyLossBudgetQuote)], ["Loss window", duration(l.lossWindowSecs)]);
  rows.push(["Weekend mode", l.weekendMode === 2 ? `Reduced · ${lev(l.weekendMaxLeverageX100)}` : (WEEKEND[l.weekendMode] ?? "?")]);
  rows.push(["Cool-off after liquidation", l.cooloffAfterLiqSecs ? duration(l.cooloffAfterLiqSecs) : "Off"], ["Loosening waits", duration(l.loosenDelaySecs)]);
  if (l.eventMaxLeverageX100 > 0) rows.push(["Event-risk leverage", lev(l.eventMaxLeverageX100)]);

  const p = l.pending;
  const spec = PENDING[p.kind];
  return {
    trader: l.traderAccount,
    owner: l.owner,
    now,
    state: l.paused ? "paused" : cooling ? "cooloff" : "active",
    cooloffUntilTs: cooling ? Number(l.cooloffUntilTs) : null,
    equityUsd: i.equity === null ? null : Number(i.equity) / 1e6,
    liquidatable: i.liquidatable,
    loss: { usedUsd: Number(used) / 1e6, budgetUsd: Number(l.dailyLossBudgetQuote) / 1e6, windowOpen, windowEndsTs: windowOpen ? Number(l.windowStartTs) + l.lossWindowSecs : null },
    counters: { allowed: Number(l.totalAllowed), refused: Number(l.totalRefused) },
    limits: rows,
    pending: p.kind !== 0 && spec ? { label: spec.label, from: spec.from(l, p.value, i.markets), to: spec.to(p.value, i.markets), readyTs: Number(p.readyTs), ready: BigInt(now) >= p.readyTs } : null,
    eventRisk: l.eventMaxLeverageX100 > 0 ? { maxLeverage: lev(l.eventMaxLeverageX100), untilTs: l.eventUntilTs > BigInt(now) ? Number(l.eventUntilTs) : null } : null,
    escape: i.exit
      ? { home: i.exit.home, homeDelaySecs: i.exit.homeDelaySecs, pendingHome: i.exit.pendingReadyTs > 0n ? i.exit.pendingHome : null, pendingReadyTs: i.exit.pendingReadyTs > 0n ? Number(i.exit.pendingReadyTs) : null }
      : null,
    feed: i.events.map((e) => feedItem(e, i.markets)).filter((x): x is FeedItem => x !== null).slice(0, 30),
  };
}

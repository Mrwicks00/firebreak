"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8787";

export interface FeedItem { ts: number; ok: boolean; text: string; note: string }
export interface AccountView {
  trader: string; owner: string; now: number;
  state: "active" | "paused" | "cooloff";
  cooloffUntilTs: number | null;
  equityUsd: number | null; liquidatable: boolean;
  loss: { usedUsd: number; budgetUsd: number; windowOpen: boolean; windowEndsTs: number | null };
  counters: { allowed: number; refused: number };
  limits: [string, string][];
  pending: null | { label: string; from: string; to: string; readyTs: number; ready: boolean };
  eventRisk: null | { maxLeverage: string; untilTs: number | null };
  escape: null | { home: string; homeDelaySecs: number; pendingHome: string | null; pendingReadyTs: number | null };
  feed: FeedItem[];
}
export interface LeaderCard {
  trader: string; name: string | null;
  kind: "Crypto" | "Stocks" | "Mixed" | "Other" | "New";
  markets: { symbol: string; logo: string | null }[];
  followers: number; feeBps: number | null; operator: string | null;
  return30Pct: number | null; drawdown30Pct: number | null; riskDots: number | null;
  curve: number[]; trades: number; historyDays: number;
  ranked: boolean; note: string | null; unverified: string | null;
}
export interface AccountRef { trader: string; owner: string }

export async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(`${API}${path}`, { cache: "no-store" });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${r.status}`);
  return body as T;
}

/** Polls `path` (null = idle). Keeps the last good value while a refresh fails, so a blip never blanks the page. */
export function usePoll<T>(path: string | null, everyMs = 4000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const alive = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const id = alive.current;
    try {
      const v = await getJson<T>(path);
      if (id === alive.current) { setData(v); setError(null); }
    } catch (e) {
      if (id === alive.current) setError(e instanceof TypeError ? "unreachable" : (e as Error).message);
    } finally {
      if (id === alive.current) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    alive.current++;
    setData(null); setError(null); setLoading(path !== null);
    if (!path) return;
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, everyMs);
    return () => { alive.current++; clearInterval(t); };
  }, [path, everyMs, load]);
  return { data, error, loading };
}

/** Seconds left until a chain timestamp. The chain clock is not the browser's (the fork's is slot-driven), so
 *  count from the offset between the chain's `now` and the browser at the moment that `now` was read. */
export function useChainCountdown(targetTs: number | null, chainNow: number | null) {
  const anchor = useRef<{ chain: number; local: number } | null>(null);
  if (chainNow !== null && (!anchor.current || anchor.current.chain !== chainNow)) anchor.current = { chain: chainNow, local: Date.now() };
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  if (targetTs === null || !anchor.current) return null;
  const nowChain = anchor.current.chain + (Date.now() - anchor.current.local) / 1000;
  return Math.max(0, Math.floor(targetTs - nowChain));
}

export const hms = (s: number) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d > 0 ? `${d}d ` : ""}${p(h)}:${p(m)}:${p(x)}`;
};
export const short = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;
export const clock = (ts: number) => new Date(ts * 1000).toISOString().slice(11, 19);

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach the account service. Is it running?");
  }
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(j.error ?? `Request failed (${r.status})`);
  return j as T;
}
export interface WalletStatus { wallet: string; trader: string; registered: boolean; collateralUsd: number | null; guard: boolean; engineAllowed: boolean; solLamports: number }

/** The copy's own box (null/absent = a copy that shares the main account). Dollar amounts; times are chain-clock seconds. */
export interface BoxView {
  child: string; index: number; fundedUsd: number; pendingTopUpUsd: number; topUpReadyTs: number;
  equityUsd: number | null; liquidatable: boolean; hasPosition: boolean | null;
}
export interface FollowingRow { leader: string; name: string | null; sizePct: number; maxLossUsd: number; feeBps: number; sinceTs: number; box?: BoxView | null }

/** Agents allowed to trade on an account, what each did, and every refusal explained (services/account/agents.ts). */
export interface AgentRow {
  key: string; role: string; maxOrderUsd: number | null; expiresTs: number | null; status: "active" | "expired";
  allowed: number; refused: number; lastTs: number | null; topRefusal: { code: number; name: string; times: number } | null;
}
export interface AgentActivity { ts: number; key: string; ok: boolean; text: string; why: string; next: string | null; code: number | null }
export interface AgentsView { trader: string; now: number; unknownKeys: string[]; agents: AgentRow[]; activity: AgentActivity[]; totals: { allowed: number; refused: number } }
export interface OrderVerdict { verdict: "allowed" | "refused" | "unavailable"; code: number | null; name: string | null; explain: string; next: string | null; tested: string }

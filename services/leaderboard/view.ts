// What the Discover page shows: one card per tracked leader, built only from indexed data (fills, equity
// samples, copy links, claimed profiles) and Phoenix market metadata. Pure: the clock and the store come in.
import type { Store } from "../lib/db.ts";
import { leaderboard, type Ranked } from "./rank.ts";

export interface LeaderMarketMeta { symbol: string; name?: string; assetClass?: string | null; logo?: string | null }
export type LeaderKind = "Crypto" | "Stocks" | "Mixed" | "Other" | "New";

export interface LeaderCard {
  trader: string;
  /** Claimed display name; null when the leader has not claimed a profile (the page shows the address). */
  name: string | null;
  kind: LeaderKind;
  markets: { symbol: string; logo: string | null }[];
  followers: number;
  /** The leader's price per copied order, in bps; null when no fee is registered. */
  feeBps: number | null;
  /** The leader's registered operator key a follower agrees to pay (needed to open a link that carries the fee); null when none. */
  operator: string | null;
  /** Percent over 30 days; null until there are fills with realized P&L and an equity baseline. */
  return30Pct: number | null;
  drawdown30Pct: number | null;
  /** 1 (calm) .. 5 (reckless); null until there is any activity to judge. */
  riskDots: number | null;
  /** Real equity samples (USD), oldest first; empty until two exist. */
  curve: number[];
  trades: number;
  historyDays: number;
  ranked: boolean;
  /** Why the leader is not ranked yet, in plain words. */
  note: string | null;
  unverified: string | null;
}

const NO_KEY = "11111111111111111111111111111111"; // an unset key in a link
const CLASS_KIND: Record<string, "Crypto" | "Stocks" | "Other"> = { crypto: "Crypto", equities: "Stocks" };

export function kindOf(assets: number[], markets: Map<number, LeaderMarketMeta>): LeaderKind {
  if (assets.length === 0) return "New";
  const kinds = new Set(assets.map((a) => CLASS_KIND[markets.get(a)?.assetClass ?? ""] ?? "Other"));
  if (kinds.size > 1) return kinds.has("Crypto") && kinds.has("Stocks") ? "Mixed" : "Other";
  return [...kinds][0];
}

export function buildLeaderCards(store: Store, markets: Map<number, LeaderMarketMeta>, now: number, maxCurve = 48): LeaderCard[] {
  return leaderboard(store, now).map((r: Ranked) => {
    const s30 = r.stats30, s90 = r.stats90;
    const link = store.db.prepare("SELECT fee_bps, leader_operator FROM copy_links WHERE leader = ? AND active = 1 ORDER BY opened_ts DESC LIMIT 1").get(r.trader) as { fee_bps: number; leader_operator: string } | undefined;
    const claimed = store.db.prepare("SELECT fee_bps FROM leaders WHERE trader_account = ?").get(r.trader) as { fee_bps: number | null } | undefined;
    const fee = link?.fee_bps ?? claimed?.fee_bps ?? null;
    const eq = store.db.prepare("SELECT equity FROM equity_snapshots WHERE trader = ? AND ts <= ? ORDER BY ts DESC LIMIT ?").all(r.trader, now, maxCurve) as unknown as { equity: string }[];
    const curve = eq.length >= 2 ? eq.reverse().map((e) => Number(e.equity) / 1e6) : [];
    const assets = s90.markets;
    const active = s90.trades > 0; // risk is judged from trading, not from two equity samples
    return {
      trader: r.trader,
      name: r.displayName,
      kind: kindOf(assets, markets),
      markets: assets.map((a) => ({ symbol: markets.get(a)?.symbol ?? `market ${a}`, logo: markets.get(a)?.logo ?? null })),
      followers: s30.followers,
      feeBps: fee && fee > 0 ? fee : null,
      operator: fee && fee > 0 && link?.leader_operator && link.leader_operator !== NO_KEY ? link.leader_operator : null,
      return30Pct: s30.returnBps === null ? null : s30.returnBps / 100,
      drawdown30Pct: s30.maxDrawdownBps === null ? null : s30.maxDrawdownBps / 100,
      riskDots: active ? 1 + Math.min(4, Math.floor(r.riskScore / 20)) : null,
      curve,
      trades: s90.trades,
      historyDays: s90.historyDays,
      ranked: r.eligible && r.unverified === null,
      note: r.unverified ? "flagged: volume looks self-funded" : (r.excludedReason ?? null),
      unverified: r.unverified,
    };
  });
}

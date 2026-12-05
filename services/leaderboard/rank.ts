// Ranking rules (docs/05): minimum track record, risk penalties, and a visible risk score.
import type { Store } from "../lib/db.ts";
import { computeStats, type LeaderStats } from "./stats.ts";

export const MIN_TRADES = 20;
export const MIN_HISTORY_DAYS = 14;
export const RANK_WINDOW_DAYS = 90;
const LEVERAGE_PENALTY_FREE_X100 = 1_000; // 10x

export interface Ranked {
  trader: string;
  displayName: string | null;
  ownerWallet: string | null;
  stats30: LeaderStats;
  stats90: LeaderStats;
  /** 0 (calm) .. 100 (reckless). Shown next to return so a high number never hides its risk. */
  riskScore: number;
  /** return90 discounted by risk, in basis points; null when there is no return to rank. */
  score: number | null;
  eligible: boolean;
  excludedReason?: string;
  /** "unverified" volume flagged by wallet-link analysis (same funding source on both sides). */
  unverified: string | null;
}

/**
 * riskScore = 15 per liquidation (90d) + 5 per leverage point above 10x + half the max drawdown (in %),
 * capped at 100. score = 90-day return x (100 - riskScore) / 100.
 */
export function riskScore(s: LeaderStats): number {
  const levOver = Math.max(0, ((s.avgLeverageX100 ?? 0) - LEVERAGE_PENALTY_FREE_X100) / 100);
  const ddPct = (s.maxDrawdownBps ?? 0) / 100;
  return Math.min(100, Math.round(15 * s.liquidations + 5 * levOver + 0.5 * ddPct));
}

export function rankOne(store: Store, trader: string, now: number): Ranked {
  const stats30 = computeStats(store, trader, now, 30);
  const stats90 = computeStats(store, trader, now, RANK_WINDOW_DAYS);
  const info = store.db.prepare("SELECT display_name, owner_wallet FROM leaders WHERE trader_account = ?").get(trader) as { display_name: string; owner_wallet: string } | undefined;
  const flag = store.db.prepare("SELECT reason FROM wallet_flags WHERE trader_account = ? ORDER BY ts DESC LIMIT 1").get(trader) as { reason: string } | undefined;
  const risk = riskScore(stats90);
  let excludedReason: string | undefined;
  if (stats90.trades < MIN_TRADES) excludedReason = `fewer than ${MIN_TRADES} trades in ${RANK_WINDOW_DAYS} days`;
  else if (stats90.historyDays < MIN_HISTORY_DAYS) excludedReason = `less than ${MIN_HISTORY_DAYS} days of history`;
  else if (stats90.returnBps === null) excludedReason = "no equity history to compute a return";
  const score = stats90.returnBps === null ? null : Math.round((stats90.returnBps * (100 - risk)) / 100);
  return {
    trader,
    displayName: info?.display_name ?? null,
    ownerWallet: info?.owner_wallet ?? null,
    stats30,
    stats90,
    riskScore: risk,
    score,
    eligible: excludedReason === undefined,
    excludedReason,
    unverified: flag?.reason ?? null,
  };
}

/** Every tracked leader: eligible ones first by score (ties by fewer liquidations), then the excluded with reasons. */
export function leaderboard(store: Store, now: number): Ranked[] {
  const all = store.trackedLeaders().map((t) => rankOne(store, t, now));
  const eligible = all.filter((r) => r.eligible && r.unverified === null);
  const rest = all.filter((r) => !eligible.includes(r));
  eligible.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.stats90.liquidations - b.stats90.liquidations);
  return [...eligible, ...rest];
}

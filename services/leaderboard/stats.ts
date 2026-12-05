// Verified leaderboard stats (docs/05), computed only from indexed on-chain data: fills, equity
// snapshots and copy links. Money is in quote lots (bigint); ratios are in basis points.
import type { Store } from "../lib/db.ts";

const DAY = 86_400;

export interface LeaderStats {
  trader: string;
  windowDays: number;
  trades: number;
  historyDays: number;
  pnl: bigint | null;
  returnBps: number | null;
  maxDrawdownBps: number | null;
  winRateBps: number | null;
  avgLeverageX100: number | null;
  liquidations: number;
  secondsSinceLastLiquidation: number | null;
  tradesPerWeek: number;
  markets: number[];
  weekendShareBps: number;
  followers: number;
  followerPnl: bigint | null;
}

interface FillRow {
  ts: number;
  market: number;
  realized_pnl: string | null;
  liquidation: number;
  leverage_x100: number | null;
}

/** UTC Saturday/Sunday. (Phoenix's own session flag, not the calendar, governs the guard; this is for display.) */
export const isWeekend = (ts: number) => {
  const d = new Date(ts * 1000).getUTCDay();
  return d === 0 || d === 6;
};

export function computeStats(store: Store, trader: string, now: number, windowDays: number): LeaderStats {
  const from = now - windowDays * DAY;
  const fills = store.db
    .prepare("SELECT ts, market, realized_pnl, liquidation, leverage_x100 FROM fills WHERE trader_account = ? AND ts >= ? AND ts <= ? ORDER BY ts")
    .all(trader, from, now) as unknown as FillRow[];
  const first = store.db.prepare("SELECT MIN(ts) AS t FROM fills WHERE trader_account = ?").get(trader) as { t: number | null };
  const lastLiq = store.db.prepare("SELECT MAX(ts) AS t FROM fills WHERE trader_account = ? AND liquidation = 1 AND ts <= ?").get(trader, now) as { t: number | null };

  const closing = fills.filter((f) => f.realized_pnl !== null && BigInt(f.realized_pnl) !== 0n);
  const pnl = fills.some((f) => f.realized_pnl !== null) ? fills.reduce((a, f) => a + BigInt(f.realized_pnl ?? "0"), 0n) : null;
  const lev = fills.filter((f) => f.leverage_x100 !== null).map((f) => f.leverage_x100 as number);

  const eq = store.db.prepare("SELECT ts, equity FROM equity_snapshots WHERE trader = ? AND ts <= ? ORDER BY ts").all(trader, now) as unknown as { ts: number; equity: string }[];
  const inWindow = eq.filter((e) => e.ts >= from);
  const before = [...eq].reverse().find((e) => e.ts < from);
  const startEquity = before ? BigInt(before.equity) : inWindow.length ? BigInt(inWindow[0].equity) : null;

  let maxDd: number | null = null;
  const series = [...(before ? [before] : []), ...inWindow].map((e) => BigInt(e.equity));
  if (series.length >= 2) {
    let peak = series[0];
    let worst = 0n;
    for (const v of series) {
      if (v > peak) peak = v;
      if (peak > 0n) {
        const dd = ((peak - v) * 10_000n) / peak;
        if (dd > worst) worst = dd;
      }
    }
    maxDd = Number(worst);
  }

  const followers = store.activeLinksForLeader(trader);
  let followerPnl: bigint | null = null;
  for (const l of followers) {
    const last = store.db.prepare("SELECT equity FROM equity_snapshots WHERE trader = ? AND ts <= ? ORDER BY ts DESC LIMIT 1").get(l.follower, now) as { equity: string } | undefined;
    if (last) followerPnl = (followerPnl ?? 0n) + (BigInt(last.equity) - BigInt(l.start_equity));
  }

  return {
    trader,
    windowDays,
    trades: fills.length,
    historyDays: first.t === null ? 0 : Math.floor((now - first.t) / DAY),
    pnl,
    returnBps: pnl !== null && startEquity !== null && startEquity > 0n ? Number((pnl * 10_000n) / startEquity) : null,
    maxDrawdownBps: maxDd,
    winRateBps: closing.length ? Math.floor((closing.filter((f) => BigInt(f.realized_pnl as string) > 0n).length * 10_000) / closing.length) : null,
    avgLeverageX100: lev.length ? Math.round(lev.reduce((a, b) => a + b, 0) / lev.length) : null,
    liquidations: fills.filter((f) => f.liquidation === 1).length,
    secondsSinceLastLiquidation: lastLiq.t === null ? null : now - lastLiq.t,
    tradesPerWeek: Math.round((fills.length / windowDays) * 7 * 10) / 10,
    markets: [...new Set(fills.map((f) => f.market))].sort((a, b) => a - b),
    weekendShareBps: fills.length ? Math.floor((fills.filter((f) => isWeekend(f.ts)).length * 10_000) / fills.length) : 0,
    followers: followers.length,
    followerPnl,
  };
}

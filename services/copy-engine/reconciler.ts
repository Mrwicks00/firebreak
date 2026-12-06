// Reconciler (docs/04): every 60 s compare each follower's position with what the leader's position
// implies and fix drift with a reduce-only order (toward flat) or a guarded order (toward the target).
import { tradeAccount, type LinkRow, type Store } from "../lib/db.ts";
import type { CopyEngine, JobResult } from "./engine.ts";
import { followerLots } from "./sizing.ts";

export interface PositionReader {
  /** Signed base lots (long > 0) for a trader in a market, plus the latest price in ticks. */
  position(traderAccount: string, market: number): Promise<{ baseLots: bigint; price: bigint }>;
}

export interface Drift {
  /** Signed lots the follower should trade (+ buy, - sell) to reach the target. */
  delta: bigint;
  /** The trade moves the follower toward flat, so it is a reduce-only order. */
  reduce: boolean;
}

/** Pure: target = leader position scaled by equity and ratio; drift = target - follower, ignoring dust. */
export function planDrift(o: {
  leaderLots: bigint;
  followerLots: bigint;
  leaderEquity: bigint;
  followerEquity: bigint;
  ratioBps: number;
  /** Drift under this many lots is left alone (rounding noise). */
  toleranceLots?: bigint;
}): Drift | null {
  const abs = (x: bigint) => (x < 0n ? -x : x);
  const mag = followerLots({ leaderBaseLots: abs(o.leaderLots), leaderEquity: o.leaderEquity, followerEquity: o.followerEquity, ratioBps: o.ratioBps, minLots: 1n });
  const target = o.leaderLots < 0n ? -mag : mag;
  let delta = target - o.followerLots;
  if (abs(delta) < (o.toleranceLots ?? 1n)) return null;
  const shrinking = (o.followerLots > 0n && delta < 0n) || (o.followerLots < 0n && delta > 0n);
  if (!shrinking) return { delta, reduce: false };
  // Moving against the follower's position: a reduce-only order. If it would flip through zero, this
  // pass only flattens (reduce-only cannot flip); the next pass opens the other side.
  if (abs(delta) > abs(o.followerLots)) delta = -o.followerLots;
  return { delta, reduce: true };
}

export class Reconciler {
  private store: Store;
  private engine: CopyEngine;
  private positions: PositionReader;
  private equity: { equity(t: string): Promise<bigint> };
  private markets: number[];
  private log: (m: string) => void;
  private now: () => number;

  constructor(store: Store, engine: CopyEngine, positions: PositionReader, equity: { equity(t: string): Promise<bigint> }, markets: number[], opts: { log?: (m: string) => void; now?: () => number } = {}) {
    this.store = store;
    this.engine = engine;
    this.positions = positions;
    this.equity = equity;
    this.markets = markets;
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /** One reconciliation pass over every active link and watched market. */
  async runOnce(): Promise<JobResult[]> {
    const results: JobResult[] = [];
    const links = this.store.db.prepare("SELECT * FROM copy_links WHERE active = 1").all() as unknown as LinkRow[];
    const stamp = this.now();
    for (const link of links) {
      for (const market of this.markets) {
        try {
          const [lp, fp, le, fe] = await Promise.all([
            this.positions.position(link.leader, market),
            this.positions.position(tradeAccount(link), market),
            this.equity.equity(link.leader),
            this.equity.equity(tradeAccount(link)),
          ]);
          const d = planDrift({ leaderLots: lp.baseLots, followerLots: fp.baseLots, leaderEquity: le, followerEquity: fe, ratioBps: link.size_ratio_bps });
          if (!d) continue;
          const side = d.delta > 0n ? "bid" : "ask";
          const lots = d.delta < 0n ? -d.delta : d.delta;
          const fill = { market, side, price: lp.price, isReduce: d.reduce } as const;
          const ix = this.engine.buildInstruction(fill, link, lots, d.reduce);
          if (typeof ix === "string") {
            this.log(`reconcile ${link.follower}: ${ix}`);
            continue;
          }
          const key = { signature: `reconcile-${stamp}-${market}`, idx: 0 };
          results.push(await this.engine.sendWithRetry(key, link.follower, ix, lots));
        } catch (e) {
          this.log(`reconcile ${link.follower}/${market} failed: ${(e as Error).message}`);
        }
      }
    }
    return results;
  }
}

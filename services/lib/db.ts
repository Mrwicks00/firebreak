// SQLite store (node:sqlite). All writes are idempotent so the indexer can re-run safely.
import { DatabaseSync } from "node:sqlite";
import type { GuardEvent } from "./events.ts";

export interface Fill {
  signature: string;
  /** Index of the fill inside its transaction (a tx can hold several). */
  idx: number;
  slot: number;
  ts: number;
  traderAccount: string;
  market: number;
  side: "bid" | "ask";
  baseLots: bigint;
  /** Price in ticks. */
  price: bigint;
  /** Realised PnL of this fill in quote lots, when the source knows it (reduce/close fills). */
  realizedPnl?: bigint;
  /** True when the fill reduced the trader's position (copied as a reduce-only order). */
  isReduce?: boolean;
  /** True when the fill happened during a liquidation. */
  liquidation?: boolean;
  /** Leverage at the time of the fill (x100), when known. */
  leverageX100?: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guard_events (
  signature TEXT NOT NULL, idx INTEGER NOT NULL, slot INTEGER NOT NULL, ts INTEGER NOT NULL,
  type TEXT NOT NULL, trader TEXT, body TEXT NOT NULL,
  PRIMARY KEY (signature, idx)
);
CREATE INDEX IF NOT EXISTS guard_events_trader ON guard_events (trader, ts);
CREATE TABLE IF NOT EXISTS fills (
  signature TEXT NOT NULL, idx INTEGER NOT NULL, slot INTEGER NOT NULL, ts INTEGER NOT NULL,
  trader_account TEXT NOT NULL, market INTEGER NOT NULL, side TEXT NOT NULL,
  base_lots TEXT NOT NULL, price TEXT NOT NULL, realized_pnl TEXT, liquidation INTEGER NOT NULL DEFAULT 0,
  leverage_x100 INTEGER,
  PRIMARY KEY (signature, idx)
);
CREATE INDEX IF NOT EXISTS fills_trader ON fills (trader_account, ts);
CREATE TABLE IF NOT EXISTS equity_snapshots (
  trader TEXT NOT NULL, ts INTEGER NOT NULL, equity TEXT NOT NULL, PRIMARY KEY (trader, ts)
);
CREATE TABLE IF NOT EXISTS copy_links (
  follower TEXT NOT NULL, leader TEXT NOT NULL, size_ratio_bps INTEGER NOT NULL, max_loss TEXT NOT NULL,
  start_equity TEXT NOT NULL, leader_operator TEXT NOT NULL, fee_bps INTEGER NOT NULL,
  active INTEGER NOT NULL, opened_ts INTEGER NOT NULL, closed_ts INTEGER,
  PRIMARY KEY (follower, leader)
);
CREATE TABLE IF NOT EXISTS leaders (
  trader_account TEXT PRIMARY KEY, owner_wallet TEXT NOT NULL, display_name TEXT NOT NULL,
  builder_code TEXT, fee_bps INTEGER, claimed_ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wallet_flags (
  trader_account TEXT NOT NULL, reason TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (trader_account, reason)
);
CREATE TABLE IF NOT EXISTS cursors (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS copy_jobs (
  leader_fill TEXT NOT NULL, follower TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  code INTEGER, signature TEXT, detail TEXT, updated_ts INTEGER NOT NULL,
  PRIMARY KEY (leader_fill, follower)
);
`;

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

export class Store {
  readonly db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
    // `child`: the isolated box a copy link trades (docs/14). Added after the first release, so older files need it.
    if (!(this.db.prepare("PRAGMA table_info(copy_links)").all() as { name: string }[]).some((c) => c.name === "child")) {
      this.db.exec("ALTER TABLE copy_links ADD COLUMN child TEXT");
    }
  }

  close() {
    this.db.close();
  }

  getCursor(key: string): string | undefined {
    const r = this.db.prepare("SELECT value FROM cursors WHERE key = ?").get(key) as { value: string } | undefined;
    return r?.value;
  }
  setCursor(key: string, value: string) {
    this.db.prepare("INSERT INTO cursors (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** Store one guard event and fold it into the derived tables. Returns false if already stored. */
  addGuardEvent(signature: string, idx: number, slot: number, blockTime: number, ev: GuardEvent): boolean {
    const trader =
      "trader" in ev ? ev.trader : "followerTrader" in ev ? ev.followerTrader : "operator" in ev ? ev.operator : null;
    const ts = "ts" in ev && Number(ev.ts) > 0 && ev.type !== "LoosenQueued" ? Number(ev.ts) : blockTime;
    const res = this.db
      .prepare("INSERT OR IGNORE INTO guard_events (signature, idx, slot, ts, type, trader, body) VALUES (?,?,?,?,?,?,?)")
      .run(signature, idx, slot, ts, ev.type, trader, json(ev));
    if (Number(res.changes) === 0) return false;
    if (ev.type === "Followed") {
      this.db
        .prepare(
          `INSERT INTO copy_links (follower, leader, size_ratio_bps, max_loss, start_equity, leader_operator, fee_bps, active, opened_ts)
           VALUES (?,?,?,?,?,?,?,1,?)
           ON CONFLICT(follower, leader) DO UPDATE SET size_ratio_bps=excluded.size_ratio_bps, max_loss=excluded.max_loss,
             start_equity=excluded.start_equity, leader_operator=excluded.leader_operator, fee_bps=excluded.fee_bps,
             active=1, opened_ts=excluded.opened_ts, closed_ts=NULL`,
        )
        .run(ev.followerTrader, ev.leaderTrader, ev.sizeRatioBps, ev.maxLossQuote.toString(), ev.startEquity.toString(), ev.leaderOperator, ev.feeBps, ts);
    } else if (ev.type === "IsolatedOpened") {
      this.db.prepare("UPDATE copy_links SET child = ? WHERE follower = ? AND leader = ?").run(ev.trader, ev.parentTrader, ev.leaderTrader);
    } else if (ev.type === "Unfollowed") {
      this.db.prepare("UPDATE copy_links SET active = 0, closed_ts = ? WHERE follower = ? AND leader = ?").run(ts, ev.followerTrader, ev.leaderTrader);
    } else if (ev.type === "EquitySnapshot") {
      this.db.prepare("INSERT OR REPLACE INTO equity_snapshots (trader, ts, equity) VALUES (?,?,?)").run(ev.trader, ts, ev.equity.toString());
    }
    return true;
  }

  addFill(f: Fill): boolean {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO fills (signature, idx, slot, ts, trader_account, market, side, base_lots, price, realized_pnl, liquidation, leverage_x100)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(f.signature, f.idx, f.slot, f.ts, f.traderAccount, f.market, f.side, f.baseLots.toString(), f.price.toString(), f.realizedPnl?.toString() ?? null, f.liquidation ? 1 : 0, f.leverageX100 ?? null);
    return Number(res.changes) > 0;
  }

  addEquity(trader: string, ts: number, equity: bigint) {
    this.db.prepare("INSERT OR REPLACE INTO equity_snapshots (trader, ts, equity) VALUES (?,?,?)").run(trader, ts, equity.toString());
  }

  activeLinksForLeader(leader: string) {
    return this.db.prepare("SELECT * FROM copy_links WHERE leader = ? AND active = 1").all(leader) as unknown as LinkRow[];
  }
  trackedLeaders(): string[] {
    const rows = this.db
      .prepare("SELECT leader AS t FROM copy_links WHERE active = 1 UNION SELECT trader_account AS t FROM leaders")
      .all() as { t: string }[];
    return rows.map((r) => r.t);
  }
}

export interface LinkRow {
  follower: string;
  leader: string;
  size_ratio_bps: number;
  max_loss: string;
  start_equity: string;
  leader_operator: string;
  fee_bps: number;
  active: number;
  opened_ts: number;
  /** The isolated box this link trades; null/absent = the follower's own account. */
  child?: string | null;
  closed_ts: number | null;
}

/** The Phoenix account the copy engine trades for this link: the box when there is one, else the follower itself. */
export const tradeAccount = (l: Pick<LinkRow, "follower" | "child">): string => l.child || l.follower;

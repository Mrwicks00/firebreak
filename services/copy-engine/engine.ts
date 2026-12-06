// Copy engine: a leader fill -> one guarded order per active follower link.
// Policy (docs/04): a guard refusal is recorded and never retried; a network/confirm failure is retried
// with backoff (3 times) and then marked "missed" for the reconciler. Re-delivery of the same leader fill
// is a no-op (copy_jobs primary key), so a restarted indexer cannot double-copy.
import { tradeAccount, type Fill, type LinkRow, type Store } from "../lib/db.ts";
import { guardCodeFromTxError } from "../lib/errors.ts";
import { guardedMarketOrder, guardedReduceOnly, guardPdas, Side } from "../lib/ix.ts";
import type { BuilderAccounts, MarketAccounts, TxInstruction } from "../lib/ix.ts";
import { followerLots, limitPriceTicks } from "./sizing.ts";

export type SendFailureKind = "guard" | "network";
export class SendFailure extends Error {
  kind: SendFailureKind;
  code?: number;
  constructor(kind: SendFailureKind, message: string, code?: number) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
  /** Classify a transaction error from the node (`{InstructionError:[i,{Custom:n}]}`). */
  static fromTxError(err: unknown): SendFailure {
    const code = guardCodeFromTxError(err);
    return code === undefined ? new SendFailure("network", `transaction failed: ${JSON.stringify(err)}`) : new SendFailure("guard", `guard refused with ${code}`, code);
  }
}

/** Builds, signs, sends and confirms. Production senders hold the copy-engine key; the default is a dry run. */
export interface Sender {
  send(ix: TxInstruction): Promise<{ signature: string }>;
}

/** Records what would be sent. The default: nothing signs or sends unless the operator wires a real Sender. */
export class DryRunSender implements Sender {
  sent: TxInstruction[] = [];
  async send(ix: TxInstruction) {
    this.sent.push(ix);
    return { signature: `dryrun-${this.sent.length}` };
  }
}

export interface EquityReader {
  equity(traderAccount: string): Promise<bigint>;
}
export interface MarketResolver {
  accounts(market: number): MarketAccounts;
  /** Flight accounts for the leader's operator registration, if known. */
  builder(operatorKey: string): BuilderAccounts | undefined;
}

export interface EngineOpts {
  guardProgramId: string;
  copyEngineKey: string; // public key only; the Sender holds the secret
  slippageBps?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  minLots?: bigint;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (m: string) => void;
}

export type JobStatus = "sent" | "refused" | "missed" | "skipped_small" | "skipped_config" | "error";

export interface JobResult {
  follower: string;
  status: JobStatus;
  signature?: string;
  code?: number;
  detail?: string;
  lots?: bigint;
}

const ZERO_KEY = "11111111111111111111111111111111";

export class CopyEngine {
  private store: Store;
  private sender: Sender;
  private equity: EquityReader;
  private markets: MarketResolver;
  private o: Required<EngineOpts>;

  constructor(store: Store, sender: Sender, equity: EquityReader, markets: MarketResolver, o: EngineOpts) {
    this.store = store;
    this.sender = sender;
    this.equity = equity;
    this.markets = markets;
    this.o = {
      slippageBps: 100,
      maxRetries: 3,
      baseDelayMs: 250,
      minLots: 1n,
      now: () => Math.floor(Date.now() / 1000),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: () => {},
      ...o,
    };
  }

  private jobKey(f: Fill) {
    return `${f.signature}:${f.idx}`;
  }

  private record(f: Fill, follower: string, status: string, attempts: number, extra: { code?: number; signature?: string; detail?: string } = {}) {
    this.store.db
      .prepare(
        `INSERT INTO copy_jobs (leader_fill, follower, status, attempts, code, signature, detail, updated_ts) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(leader_fill, follower) DO UPDATE SET status=excluded.status, attempts=excluded.attempts, code=excluded.code,
           signature=excluded.signature, detail=excluded.detail, updated_ts=excluded.updated_ts`,
      )
      .run(this.jobKey(f), follower, status, attempts, extra.code ?? null, extra.signature ?? null, extra.detail ?? null, this.o.now());
  }

  private alreadyHandled(f: Fill, follower: string): boolean {
    const r = this.store.db.prepare("SELECT status FROM copy_jobs WHERE leader_fill = ? AND follower = ?").get(this.jobKey(f), follower) as { status: string } | undefined;
    return r !== undefined && r.status !== "missed"; // a missed job may be retried by the reconciler
  }

  /** Mirror one leader fill into every follower with an active link. */
  async onLeaderFill(f: Fill): Promise<JobResult[]> {
    const out: JobResult[] = [];
    const links = this.store.activeLinksForLeader(f.traderAccount);
    if (links.length === 0) return out;
    const leaderEquity = await this.equity.equity(f.traderAccount);
    for (const link of links) {
      if (this.alreadyHandled(f, link.follower)) continue;
      out.push(await this.copyTo(f, link, leaderEquity));
    }
    return out;
  }

  private async copyTo(f: Fill, link: LinkRow, leaderEquity: bigint): Promise<JobResult> {
    const follower = link.follower;
    let followerEquity: bigint;
    try {
      followerEquity = await this.equity.equity(tradeAccount(link)); // a box is sized by what is in the box
    } catch (e) {
      this.record(f, follower, "missed", 0, { detail: `equity read failed: ${(e as Error).message}` });
      return { follower, status: "missed", detail: "equity read failed" };
    }
    const lots = followerLots({ leaderBaseLots: f.baseLots, leaderEquity, followerEquity, ratioBps: link.size_ratio_bps, minLots: this.o.minLots });
    if (lots === 0n) {
      this.record(f, follower, "skipped_small", 0);
      return { follower, status: "skipped_small", lots };
    }
    const ix = this.buildInstruction(f, link, lots);
    if (typeof ix === "string") {
      this.record(f, follower, "skipped_config", 0, { detail: ix });
      return { follower, status: "skipped_config", detail: ix, lots };
    }
    return this.sendWithRetry(f, follower, ix, lots);
  }

  /** Public so the reconciler builds orders the same way. A string return is a configuration problem. */
  buildInstruction(f: Pick<Fill, "market" | "side" | "price" | "isReduce">, link: LinkRow, lots: bigint, forceReduce?: boolean): TxInstruction | string {
    let mk: MarketAccounts;
    try {
      mk = this.markets.accounts(f.market);
    } catch {
      return `no market accounts configured for market ${f.market}`;
    }
    const order = {
      side: f.side === "bid" ? Side.Bid : Side.Ask,
      priceInTicks: limitPriceTicks(f.side, f.price, this.o.slippageBps),
      numBaseLots: lots,
    };
    if (f.isReduce || forceReduce) return guardedReduceOnly(this.o.guardProgramId, tradeAccount(link), this.o.copyEngineKey, mk, order);
    const copyLink = guardPdas(this.o.guardProgramId).copy(link.follower, link.leader);
    let builder: BuilderAccounts | undefined;
    if (link.leader_operator !== ZERO_KEY && link.leader_operator !== "") {
      builder = this.markets.builder(link.leader_operator);
      if (!builder) return `no Flight builder accounts for operator ${link.leader_operator}: the guard would refuse with 7003`;
    }
    return guardedMarketOrder(this.o.guardProgramId, tradeAccount(link), this.o.copyEngineKey, mk, order, { copyLink, builder });
  }

  async sendWithRetry(f: Pick<Fill, "signature" | "idx">, follower: string, ix: TxInstruction, lots: bigint): Promise<JobResult> {
    const fill = f as Fill;
    for (let attempt = 1; attempt <= this.o.maxRetries + 1; attempt++) {
      try {
        const { signature } = await this.sender.send(ix);
        this.record(fill, follower, "sent", attempt, { signature });
        return { follower, status: "sent", signature, lots };
      } catch (e) {
        if (e instanceof SendFailure && e.kind === "guard") {
          // The guard said no (limits, max loss, weekend, ...): record it, show it to the follower, never retry.
          this.record(fill, follower, "refused", attempt, { code: e.code, detail: e.message });
          return { follower, status: "refused", code: e.code, detail: e.message, lots };
        }
        this.o.log(`send to ${follower} failed (attempt ${attempt}): ${(e as Error).message}`);
        if (attempt > this.o.maxRetries) {
          this.record(fill, follower, "missed", attempt, { detail: (e as Error).message });
          return { follower, status: "missed", detail: (e as Error).message, lots };
        }
        await this.o.sleep(this.o.baseDelayMs * 2 ** (attempt - 1));
      }
    }
    return { follower, status: "error" }; // unreachable
  }
}

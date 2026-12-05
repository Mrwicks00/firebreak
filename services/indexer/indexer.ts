// Indexer: guard events from the guard program's transactions, plus fills for tracked leaders
// from a pluggable `FillSource`. Idempotent and resumable (cursor = newest processed signature).
import { eventsFromLogs } from "../lib/events.ts";
import type { Fill, Store } from "../lib/db.ts";
import type { RpcClient } from "../lib/rpc.ts";

/** Where Phoenix fills come from (Phoenix HTTP API / Helius in production, a file or fake in tests). */
export interface FillSource {
  fetchFills(traderAccount: string, sinceSlot: number): Promise<Fill[]>;
}

export interface IndexerOpts {
  guardProgramId: string;
  pageSize?: number;
  log?: (msg: string) => void;
}

export interface IndexStats {
  signatures: number;
  events: number;
  skipped: number;
}

export class Indexer {
  private o: Required<IndexerOpts>;
  private rpc: RpcClient;
  private store: Store;
  constructor(rpc: RpcClient, store: Store, o: IndexerOpts) {
    this.rpc = rpc;
    this.store = store;
    this.o = { pageSize: 100, log: () => {}, ...o };
  }

  /** One pass: everything newer than the cursor, oldest first. A failure leaves the cursor behind the gap. */
  async syncGuardEvents(): Promise<IndexStats> {
    const cursorKey = `guard:${this.o.guardProgramId}`;
    const until = this.store.getCursor(cursorKey);
    // Page backwards from the tip until we reach the cursor.
    const pending: { signature: string; slot: number }[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await this.rpc.getSignaturesForAddress(this.o.guardProgramId, { limit: this.o.pageSize, before, until });
      if (page.length === 0) break;
      for (const s of page) pending.push({ signature: s.signature, slot: s.slot });
      if (page.length < this.o.pageSize) break;
      before = page[page.length - 1].signature;
    }
    pending.reverse(); // oldest first
    const stats: IndexStats = { signatures: 0, events: 0, skipped: 0 };
    for (const p of pending) {
      const tx = await this.rpc.getTransaction(p.signature);
      if (!tx) {
        // Not available yet (pruned or not confirmed): stop here so the cursor never skips it.
        stats.skipped++;
        this.o.log(`transaction ${p.signature} unavailable; will retry on the next pass`);
        break;
      }
      const evs = eventsFromLogs(tx.meta?.logMessages ?? [], this.o.guardProgramId);
      evs.forEach((ev, i) => {
        if (this.store.addGuardEvent(p.signature, i, tx.slot, tx.blockTime ?? 0, ev)) stats.events++;
      });
      stats.signatures++;
      this.store.setCursor(cursorKey, p.signature);
    }
    return stats;
  }

  /** Pull fills for every leader we track (open copy links and claimed leaders). */
  async syncFills(source: FillSource): Promise<number> {
    let added = 0;
    for (const leader of this.store.trackedLeaders()) {
      const key = `fills:${leader}`;
      const since = Number(this.store.getCursor(key) ?? 0);
      const fills = await source.fetchFills(leader, since);
      let maxSlot = since;
      for (const f of fills) {
        if (this.store.addFill(f)) added++;
        maxSlot = Math.max(maxSlot, f.slot);
      }
      this.store.setCursor(key, String(maxSlot));
    }
    return added;
  }
}

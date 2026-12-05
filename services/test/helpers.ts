import { readFileSync } from "node:fs";
import { fromHex } from "../lib/base58.ts";
import type { RpcClient, SignatureInfo, TxInfo } from "../lib/rpc.ts";

export const golden = JSON.parse(readFileSync(new URL("./fixtures/golden.json", import.meta.url), "utf8"));
export const GUARD: string = golden.program_id;

/** A transaction whose logs carry the given golden events (by fixture name), logged by the guard. */
export function guardTx(slot: number, blockTime: number, eventNames: string[], err: unknown = null): TxInfo {
  const logs = [`Program ${GUARD} invoke [1]`];
  for (const n of eventNames) logs.push(`Program data: ${Buffer.from(fromHex(golden.events[n])).toString("base64")}`);
  logs.push(err ? `Program ${GUARD} failed: custom program error` : `Program ${GUARD} success`);
  return { slot, blockTime, meta: { err, logMessages: logs } };
}

/** In-memory node: signatures newest-first, with optional "missing" transactions and call counters. */
export class FakeRpc implements RpcClient {
  txs = new Map<string, TxInfo>();
  order: string[] = []; // oldest -> newest
  missing = new Set<string>();
  calls = { sigs: 0, tx: 0 };

  add(sig: string, tx: TxInfo) {
    this.txs.set(sig, tx);
    this.order.push(sig);
  }

  async getSignaturesForAddress(_a: string, o: { limit: number; before?: string; until?: string }): Promise<SignatureInfo[]> {
    this.calls.sigs++;
    let newest = [...this.order].reverse();
    if (o.before) newest = newest.slice(newest.indexOf(o.before) + 1);
    if (o.until) {
      const i = newest.indexOf(o.until);
      if (i >= 0) newest = newest.slice(0, i);
    }
    return newest.slice(0, o.limit).map((s) => ({ signature: s, slot: this.txs.get(s)!.slot, err: this.txs.get(s)!.meta?.err ?? null }));
  }
  async getTransaction(sig: string): Promise<TxInfo | null> {
    this.calls.tx++;
    return this.missing.has(sig) ? null : (this.txs.get(sig) ?? null);
  }
}

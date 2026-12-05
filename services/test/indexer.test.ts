import { test } from "node:test";
import assert from "node:assert/strict";
import { Store, type Fill } from "../lib/db.ts";
import { Indexer, type FillSource } from "../indexer/indexer.ts";
import { withRetry } from "../lib/rpc.ts";
import { FakeRpc, GUARD, golden, guardTx } from "./helpers.ts";

const T = golden.keys.trader as string;
const L = golden.keys.leader as string;

test("indexes guard events, including refusals from failed transactions", async () => {
  const rpc = new FakeRpc();
  rpc.add("s1", guardTx(10, 1000, ["order_allowed"]));
  rpc.add("s2", guardTx(11, 1001, ["order_refused"], { InstructionError: [1, { Custom: 6006 }] }));
  const store = new Store();
  const ix = new Indexer(rpc, store, { guardProgramId: GUARD });
  const st = await ix.syncGuardEvents();
  assert.deepEqual(st, { signatures: 2, events: 2, skipped: 0 });
  const rows = store.db.prepare("SELECT type FROM guard_events ORDER BY slot").all() as { type: string }[];
  assert.deepEqual(rows.map((r) => r.type), ["OrderAllowed", "OrderRefused"]);
});

test("is resumable and idempotent: a second pass only reads new signatures", async () => {
  const rpc = new FakeRpc();
  rpc.add("s1", guardTx(10, 1000, ["order_allowed"]));
  const store = new Store();
  const ix = new Indexer(rpc, store, { guardProgramId: GUARD });
  await ix.syncGuardEvents();
  const txCalls = rpc.calls.tx;
  assert.deepEqual(await ix.syncGuardEvents(), { signatures: 0, events: 0, skipped: 0 });
  assert.equal(rpc.calls.tx, txCalls, "nothing refetched");
  rpc.add("s2", guardTx(12, 1002, ["paused"]));
  assert.deepEqual(await ix.syncGuardEvents(), { signatures: 1, events: 1, skipped: 0 });
  assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM guard_events").get() as { n: number }).n, 2);
});

test("pages through more signatures than one page holds, oldest first", async () => {
  const rpc = new FakeRpc();
  for (let i = 0; i < 7; i++) rpc.add(`s${i}`, guardTx(10 + i, 1000 + i, ["limits_changed"]));
  const store = new Store();
  const ix = new Indexer(rpc, store, { guardProgramId: GUARD, pageSize: 3 });
  const st = await ix.syncGuardEvents();
  assert.equal(st.signatures, 7);
  assert.equal(store.getCursor(`guard:${GUARD}`), "s6");
});

test("an unavailable transaction stops the pass without skipping it; the next pass picks it up", async () => {
  const rpc = new FakeRpc();
  rpc.add("s1", guardTx(10, 1000, ["order_allowed"]));
  rpc.add("s2", guardTx(11, 1001, ["paused"]));
  rpc.add("s3", guardTx(12, 1002, ["revoked"]));
  rpc.missing.add("s2");
  const store = new Store();
  const ix = new Indexer(rpc, store, { guardProgramId: GUARD });
  const first = await ix.syncGuardEvents();
  assert.deepEqual(first, { signatures: 1, events: 1, skipped: 1 });
  assert.equal(store.getCursor(`guard:${GUARD}`), "s1", "cursor stays before the gap");
  rpc.missing.clear();
  const second = await ix.syncGuardEvents();
  assert.equal(second.signatures, 2);
  assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM guard_events").get() as { n: number }).n, 3);
});

test("Followed / Unfollowed maintain the copy_links table and the tracked-leader set", async () => {
  const rpc = new FakeRpc();
  rpc.add("s1", guardTx(10, 1000, ["followed"]));
  const store = new Store();
  const ix = new Indexer(rpc, store, { guardProgramId: GUARD });
  await ix.syncGuardEvents();
  let links = store.activeLinksForLeader(L);
  assert.equal(links.length, 1);
  assert.equal(links[0].follower, T);
  assert.equal(links[0].fee_bps, 10);
  assert.equal(links[0].max_loss, "1000000");
  assert.deepEqual(store.trackedLeaders(), [L]);
  rpc.add("s2", guardTx(11, 1001, ["unfollowed"]));
  await ix.syncGuardEvents();
  assert.equal(store.activeLinksForLeader(L).length, 0);
  assert.deepEqual(store.trackedLeaders(), []);
});

test("equity snapshots are stored from events", async () => {
  const rpc = new FakeRpc();
  rpc.add("s1", guardTx(10, 1000, ["equity_snapshot"]));
  const store = new Store();
  await new Indexer(rpc, store, { guardProgramId: GUARD }).syncGuardEvents();
  const r = store.db.prepare("SELECT equity FROM equity_snapshots WHERE trader = ?").get(T) as { equity: string };
  assert.equal(r.equity, "-42");
});

test("fills are pulled for tracked leaders only, with a per-leader slot cursor", async () => {
  const rpc = new FakeRpc();
  rpc.add("s1", guardTx(10, 1000, ["followed"]));
  const store = new Store();
  const ix = new Indexer(rpc, store, { guardProgramId: GUARD });
  await ix.syncGuardEvents();
  const asked: [string, number][] = [];
  const mk = (slot: number, idx = 0): Fill => ({ signature: `f${slot}`, idx, slot, ts: 2000 + slot, traderAccount: L, market: 0, side: "bid", baseLots: 5n, price: 100_000n });
  const src: FillSource = {
    async fetchFills(t, since) {
      asked.push([t, since]);
      return since === 0 ? [mk(20), mk(21)] : [mk(21), mk(22)];
    },
  };
  assert.equal(await ix.syncFills(src), 2);
  assert.equal(await ix.syncFills(src), 1, "the overlapping fill is not double counted");
  assert.deepEqual(asked, [[L, 0], [L, 21]]);
  assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM fills").get() as { n: number }).n, 3);
});

test("withRetry backs off exponentially, stops on non-retryable errors, and rethrows the last error", async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  let n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error("boom"); }, { retries: 3, baseDelayMs: 100, sleep }), /boom/);
  assert.equal(n, 4);
  assert.deepEqual(waits, [100, 200, 400]);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error("fatal"); }, { retries: 3, baseDelayMs: 1, sleep }, () => false), /fatal/);
  assert.equal(n, 1);
  let m = 0;
  assert.equal(await withRetry(async () => { if (++m < 3) throw new Error("x"); return "ok"; }, { retries: 5, baseDelayMs: 1, sleep }), "ok");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { Store, type Fill, type LinkRow } from "../lib/db.ts";
import { CopyEngine, DryRunSender, SendFailure, type EquityReader, type MarketResolver, type Sender } from "../copy-engine/engine.ts";
import { Reconciler, planDrift, type PositionReader } from "../copy-engine/reconciler.ts";
import { followerLots, limitPriceTicks } from "../copy-engine/sizing.ts";
import { IX, guardPdas, type BuilderAccounts, type MarketAccounts, type TxInstruction } from "../lib/ix.ts";
import { encodeBase58 } from "../lib/base58.ts";
import { GUARD, golden } from "./helpers.ts";

const k = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const F = k(1), L = k(3), OP = k(4), ENGINE = k(9);
const ZERO = "11111111111111111111111111111111";

const mk: MarketAccounts = {
  logAuthority: k(20), globalConfig: k(21), perpAssetMap: k(22), orderbook: k(23), splineCollection: k(24),
  globalTraderIndex: [k(25)], activeTraderBuffer: [k(26), k(27)],
};
const builder: BuilderAccounts = {
  operatorPda: guardPdas(GUARD).operator(OP), flightProgram: k(30), flightGlobalState: k(31), builderAuthority: k(32),
  builderTraderAccount: k(33), flightBuilderState: k(34), collateralTransferAuthority: k(35), collateralPermission: k(36),
};
const resolver = (withBuilder = true): MarketResolver => ({ accounts: () => mk, builder: () => (withBuilder ? builder : undefined) });
const equities = (m: Record<string, bigint>): EquityReader => ({ async equity(t) { return m[t] ?? 0n; } });

function fill(over: Partial<Fill> = {}): Fill {
  return { signature: "sigA", idx: 0, slot: 10, ts: 1000, traderAccount: L, market: 0, side: "bid", baseLots: 20n, price: 100_000n, ...over };
}
function link(store: Store, over: Partial<LinkRow> = {}) {
  store.db
    .prepare("INSERT INTO copy_links (follower, leader, size_ratio_bps, max_loss, start_equity, leader_operator, fee_bps, active, opened_ts) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(over.follower ?? F, over.leader ?? L, over.size_ratio_bps ?? 10_000, "1000000", "1000", over.leader_operator ?? ZERO, over.fee_bps ?? 0, 1, 1);
}
const engineWith = (store: Store, sender: Sender, resolverArg = resolver(), extra = {}) =>
  new CopyEngine(store, sender, equities({ [L]: 1_000n, [F]: 500n }), resolverArg, {
    guardProgramId: GUARD, copyEngineKey: ENGINE, sleep: async () => {}, now: () => 5, ...extra,
  });

// ---- sizing ----
test("sizing scales by equity and ratio, rounds down, and skips dust", () => {
  assert.equal(followerLots({ leaderBaseLots: 20n, leaderEquity: 1_000n, followerEquity: 500n, ratioBps: 10_000 }), 10n);
  assert.equal(followerLots({ leaderBaseLots: 20n, leaderEquity: 1_000n, followerEquity: 500n, ratioBps: 5_000 }), 5n);
  assert.equal(followerLots({ leaderBaseLots: 3n, leaderEquity: 1_000n, followerEquity: 500n, ratioBps: 10_000 }), 1n, "1.5 rounds down to 1");
  assert.equal(followerLots({ leaderBaseLots: 1n, leaderEquity: 1_000n, followerEquity: 500n, ratioBps: 10_000 }), 0n, "0.5 lot is dust");
  assert.equal(followerLots({ leaderBaseLots: 20n, leaderEquity: 0n, followerEquity: 500n, ratioBps: 10_000 }), 0n);
  assert.equal(followerLots({ leaderBaseLots: 20n, leaderEquity: 1_000n, followerEquity: -5n, ratioBps: 10_000 }), 0n);
  assert.equal(followerLots({ leaderBaseLots: 2n, leaderEquity: 1_000n, followerEquity: 500n, ratioBps: 10_000, minLots: 2n }), 0n, "below the configured minimum");
});

test("limit price moves against the follower and never reaches zero", () => {
  assert.equal(limitPriceTicks("bid", 100_000n, 100), 101_000n);
  assert.equal(limitPriceTicks("ask", 100_000n, 100), 99_000n);
  assert.equal(limitPriceTicks("bid", 50n, 1), 51n, "at least one tick of room");
  assert.equal(limitPriceTicks("ask", 1n, 100), 1n);
});

// ---- engine ----
test("a leader fill becomes a sized guarded order with the copy link, via a dry-run sender", async () => {
  const store = new Store();
  link(store);
  const sender = new DryRunSender();
  const res = await engineWith(store, sender).onLeaderFill(fill());
  assert.deepEqual(res.map((r) => [r.follower, r.status, r.lots]), [[F, "sent", 10n]]);
  const ix = sender.sent[0];
  assert.equal(ix.programId, GUARD);
  assert.equal(ix.data[0], IX.GUARDED_MARKET_ORDER);
  assert.equal(ix.accounts[4].pubkey, guardPdas(GUARD).guard(F));
  assert.equal(ix.accounts[9].pubkey, ENGINE);
  assert.ok(ix.accounts[9].isSigner);
  const tail = ix.accounts.slice(-1)[0];
  assert.equal(tail.pubkey, guardPdas(GUARD).copy(F, L), "the copy link rides along so the guard can check max loss");
  const job = store.db.prepare("SELECT status, attempts, signature FROM copy_jobs").get() as { status: string; attempts: number; signature: string };
  assert.deepEqual({ ...job }, { status: "sent", attempts: 1, signature: "dryrun-1" });
});

test("redelivering the same leader fill does not copy twice", async () => {
  const store = new Store();
  link(store);
  const sender = new DryRunSender();
  const eng = engineWith(store, sender);
  await eng.onLeaderFill(fill());
  assert.deepEqual(await eng.onLeaderFill(fill()), []);
  assert.equal(sender.sent.length, 1);
});

test("a guard refusal is recorded with its code and never retried", async () => {
  const store = new Store();
  link(store);
  let calls = 0;
  const sender: Sender = { async send() { calls++; throw SendFailure.fromTxError({ InstructionError: [1, { Custom: 7001 }] }); } };
  const res = await engineWith(store, sender).onLeaderFill(fill());
  assert.equal(calls, 1);
  assert.deepEqual([res[0].status, res[0].code], ["refused", 7001]);
  const job = store.db.prepare("SELECT status, code FROM copy_jobs").get() as { status: string; code: number };
  assert.deepEqual({ ...job }, { status: "refused", code: 7001 });
});

test("network failures retry with exponential backoff, then succeed", async () => {
  const store = new Store();
  link(store);
  let calls = 0;
  const waits: number[] = [];
  const sender: Sender = { async send() { if (++calls < 3) throw new SendFailure("network", "timeout"); return { signature: "ok" }; } };
  const res = await engineWith(store, sender, resolver(), { sleep: async (ms: number) => void waits.push(ms), baseDelayMs: 100 }).onLeaderFill(fill());
  assert.equal(res[0].status, "sent");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [100, 200]);
});

test("after the retries are exhausted the order is marked missed, and a missed job can be copied again", async () => {
  const store = new Store();
  link(store);
  let fail = true;
  let calls = 0;
  const sender: Sender = { async send() { calls++; if (fail) throw new SendFailure("network", "down"); return { signature: "late" }; } };
  const eng = engineWith(store, sender);
  const first = await eng.onLeaderFill(fill());
  assert.equal(first[0].status, "missed");
  assert.equal(calls, 4, "initial try + 3 retries");
  fail = false;
  const again = await eng.onLeaderFill(fill());
  assert.equal(again[0].status, "sent", "missed jobs are not final");
});

test("unknown node errors are classified as network failures, guard codes as refusals", () => {
  assert.equal(SendFailure.fromTxError({ InstructionError: [0, { Custom: 12289 }] }).kind, "network");
  const g = SendFailure.fromTxError({ InstructionError: [0, { Custom: 6009 }] });
  assert.deepEqual([g.kind, g.code], ["guard", 6009]);
});

test("a dust-sized copy is skipped and recorded, not sent", async () => {
  const store = new Store();
  link(store);
  const sender = new DryRunSender();
  const res = await engineWith(store, sender).onLeaderFill(fill({ baseLots: 1n }));
  assert.equal(res[0].status, "skipped_small");
  assert.equal(sender.sent.length, 0);
});

test("a leader reduce is copied as a reduce-only order without the link", async () => {
  const store = new Store();
  link(store);
  const sender = new DryRunSender();
  await engineWith(store, sender).onLeaderFill(fill({ isReduce: true, side: "ask" }));
  assert.equal(sender.sent[0].data[0], IX.GUARDED_REDUCE_ONLY);
  assert.equal(sender.sent[0].accounts.length, 12 + 3, "no copy link, no builder accounts");
});

test("a link with a leader fee carries the 8 Flight accounts; missing config is skipped, not sent", async () => {
  const store = new Store();
  link(store, { leader_operator: OP, fee_bps: 10 });
  const sender = new DryRunSender();
  const ok = await engineWith(store, sender).onLeaderFill(fill());
  assert.equal(ok[0].status, "sent");
  const ix = sender.sent[0];
  assert.equal(ix.accounts.length, 12 + 3 + 1 + 8);
  assert.equal(ix.accounts.at(-8)!.pubkey, builder.operatorPda);
  assert.equal(ix.accounts.at(-1)!.pubkey, builder.collateralPermission);

  const store2 = new Store();
  link(store2, { leader_operator: OP, fee_bps: 10 });
  const sender2 = new DryRunSender();
  const bad = await engineWith(store2, sender2, resolver(false)).onLeaderFill(fill());
  assert.equal(bad[0].status, "skipped_config");
  assert.match(bad[0].detail!, /7003/);
  assert.equal(sender2.sent.length, 0);
});

test("each follower is sized from their own equity and ratio", async () => {
  const store = new Store();
  link(store, { follower: k(1), size_ratio_bps: 10_000 });
  link(store, { follower: k(2), size_ratio_bps: 5_000 });
  const sender = new DryRunSender();
  const eng = new CopyEngine(store, sender, equities({ [L]: 1_000n, [k(1)]: 500n, [k(2)]: 2_000n }), resolver(), { guardProgramId: GUARD, copyEngineKey: ENGINE, sleep: async () => {} });
  const res = await eng.onLeaderFill(fill());
  assert.deepEqual(res.map((r) => r.lots).sort(), [10n, 20n]);
});

test("inactive links are not copied", async () => {
  const store = new Store();
  link(store);
  store.db.prepare("UPDATE copy_links SET active = 0").run();
  const sender = new DryRunSender();
  assert.deepEqual(await engineWith(store, sender).onLeaderFill(fill()), []);
});

// ---- reconciler ----
test("drift planning: open, scale, shrink, flatten, flip, and ignore dust", () => {
  const base = { leaderEquity: 1_000n, followerEquity: 500n, ratioBps: 10_000 };
  assert.deepEqual(planDrift({ ...base, leaderLots: 20n, followerLots: 0n }), { delta: 10n, reduce: false });
  assert.deepEqual(planDrift({ ...base, leaderLots: 20n, followerLots: 4n }), { delta: 6n, reduce: false });
  assert.deepEqual(planDrift({ ...base, leaderLots: 20n, followerLots: 14n }), { delta: -4n, reduce: true });
  assert.deepEqual(planDrift({ ...base, leaderLots: 0n, followerLots: 7n }), { delta: -7n, reduce: true });
  assert.deepEqual(planDrift({ ...base, leaderLots: -20n, followerLots: 3n }), { delta: -3n, reduce: true }, "flip: flatten first");
  assert.deepEqual(planDrift({ ...base, leaderLots: -20n, followerLots: 0n }), { delta: -10n, reduce: false });
  assert.equal(planDrift({ ...base, leaderLots: 20n, followerLots: 10n }), null);
  assert.equal(planDrift({ ...base, leaderLots: 21n, followerLots: 10n, toleranceLots: 2n }), null, "within tolerance");
});

test("reconciler fixes drift with the right instruction and records it", async () => {
  const store = new Store();
  link(store);
  const sender = new DryRunSender();
  const eng = engineWith(store, sender);
  const pos: Record<string, bigint> = { [L]: 20n, [F]: 0n };
  const positions: PositionReader = { async position(t) { return { baseLots: pos[t], price: 100_000n }; } };
  const rec = new Reconciler(store, eng, positions, equities({ [L]: 1_000n, [F]: 500n }), [0], { now: () => 77 });
  let res = await rec.runOnce();
  assert.equal(res.length, 1);
  assert.equal(sender.sent[0].data[0], IX.GUARDED_MARKET_ORDER);
  pos[F] = 10n;
  assert.deepEqual(await rec.runOnce(), [], "no drift, no order");
  pos[L] = 0n; // leader closed while we were not looking
  res = await rec.runOnce();
  assert.equal(sender.sent[1].data[0], IX.GUARDED_REDUCE_ONLY, "closing is always reduce-only");
  const job = store.db.prepare("SELECT leader_fill FROM copy_jobs ORDER BY rowid DESC").get() as { leader_fill: string };
  assert.match(job.leader_fill, /^reconcile-77-0/);
});

test("a failing position read for one link does not stop the pass", async () => {
  const store = new Store();
  link(store, { follower: k(1) });
  link(store, { follower: k(2) });
  const sender = new DryRunSender();
  const eng = new CopyEngine(store, sender, equities({ [L]: 1_000n, [k(1)]: 500n, [k(2)]: 500n }), resolver(), { guardProgramId: GUARD, copyEngineKey: ENGINE });
  const positions: PositionReader = {
    async position(t) { if (t === k(1)) throw new Error("rpc down"); return { baseLots: t === L ? 20n : 0n, price: 100_000n }; },
  };
  const logs: string[] = [];
  const res = await new Reconciler(store, eng, positions, equities({ [L]: 1_000n, [k(1)]: 500n, [k(2)]: 500n }), [0], { log: (m) => logs.push(m) }).runOnce();
  assert.equal(res.length, 1);
  assert.equal(res[0].follower, k(2));
  assert.ok(logs.some((l) => l.includes("rpc down")));
});

// ---- isolated boxes (docs/14) ----
test("a copy in a box trades the BOX, sized by the box's money, with the PARENT's link", async () => {
  const BOX = k(7);
  const store = new Store();
  link(store); // F is the parent the link is keyed by
  // the indexer learns the box from the IsolatedOpened event (it follows the Followed event in the same transaction)
  store.addGuardEvent("s1", 0, 1, 1, { type: "IsolatedOpened", trader: BOX, parentTrader: F, leaderTrader: L, childSubaccountIndex: 1, fundedQuote: 50n, ts: 1n });
  const sender = new DryRunSender();
  // the parent holds 5000 and the box 500: the order must be sized from the 500
  const eng = new CopyEngine(store, sender, equities({ [L]: 1_000n, [F]: 5_000n, [BOX]: 500n }), resolver(), { guardProgramId: GUARD, copyEngineKey: ENGINE, sleep: async () => {}, now: () => 5 });
  const res = await eng.onLeaderFill(fill());
  assert.deepEqual(res.map((r) => [r.status, r.lots]), [["sent", 10n]], "10 lots = 20 x 500 / 1000, not 20 x 5000 / 1000");
  const ix = sender.sent[0];
  assert.equal(ix.accounts[4].pubkey, guardPdas(GUARD).guard(BOX), "the box's guard PDA signs");
  assert.equal(ix.accounts[5].pubkey, BOX, "the order targets the box");
  assert.equal(ix.accounts.slice(-1)[0].pubkey, guardPdas(GUARD).copy(F, L), "the link stays keyed by the parent");
  // a reduce goes to the box too
  const r2 = await eng.onLeaderFill(fill({ signature: "sigB", isReduce: true }));
  assert.equal(r2[0].status, "sent");
  assert.equal(sender.sent[1].accounts[5].pubkey, BOX);
  // an old link without a box is unchanged
  const store2 = new Store();
  link(store2);
  const s2 = new DryRunSender();
  await engineWith(store2, s2).onLeaderFill(fill());
  assert.equal(s2.sent[0].accounts[5].pubkey, F);
});

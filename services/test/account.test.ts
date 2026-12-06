import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fromHex } from "../lib/base58.ts";
import { decodeLimits, type Limits } from "../lib/limits.ts";
import { buildAccountView, duration, type MarketMeta } from "../account/view.ts";

const g = JSON.parse(readFileSync(new URL("./fixtures/golden.json", import.meta.url), "utf8"));
const base = decodeLimits(fromHex(g.cooloff[0].limits)); // module on, window open at now=?, budget 1_000
const markets = new Map<number, MarketMeta>([[0, { symbol: "SOL", baseLotsDecimals: 2, tickSize: 1 }]]);
const view = (l: Limits, o: Partial<Parameters<typeof buildAccountView>[0]> = {}) =>
  buildAccountView({ limits: l, equity: null, liquidatable: false, exit: null, events: [], markets, now: Number(l.windowStartTs) + 10, ...o });

test("loss used is start equity minus equity, only while the window is open", () => {
  const l = { ...base, windowStartEquity: 100_000n, dailyLossBudgetQuote: 1_000n, lossWindowSecs: 100, windowStartTs: 1_000n };
  assert.equal(view(l, { equity: 99_400n, now: 1_050 }).loss.usedUsd, 600 / 1e6);
  assert.equal(view(l, { equity: 99_400n, now: 1_050 }).loss.windowOpen, true);
  assert.equal(view(l, { equity: 99_400n, now: 1_100 }).loss.usedUsd, 0, "expired window shows no loss");
  assert.equal(view(l, { equity: 100_500n, now: 1_050 }).loss.usedUsd, 0, "a gain is not a negative loss");
  assert.equal(view(l, { equity: null, now: 1_050 }).loss.usedUsd, 0, "no venue read, no invented number");
});

test("state: paused beats cool-off beats active; counters are the on-chain totals", () => {
  const l = { ...base, totalAllowed: 7n, totalRefused: 3n };
  assert.equal(view({ ...l, paused: false, cooloffUntilTs: 0n }).state, "active");
  assert.equal(view({ ...l, cooloffUntilTs: l.windowStartTs + 100n }).state, "cooloff");
  assert.equal(view({ ...l, paused: true, cooloffUntilTs: l.windowStartTs + 100n }).state, "paused");
  assert.deepEqual(view(l).counters, { allowed: 7, refused: 3 });
});

test("a queued loosening shows live -> queued values and when it is ready", () => {
  const value = new Uint8Array(64);
  new DataView(value.buffer).setUint16(0, 800, true);
  const l = { ...base, maxLeverageX100: 500, pending: { kind: 5, value, readyTs: 5_000n } };
  const early = view(l, { now: 4_000 }).pending!;
  assert.deepEqual([early.label, early.from, early.to, early.ready], ["Max leverage", "5.0×", "8.0×", false]);
  assert.equal(view(l, { now: 5_000 }).pending!.ready, true);
  assert.equal(view({ ...l, pending: { kind: 0, value, readyTs: 0n } }).pending, null);
});

test("limits rows come from the account, with market names and lot sizes", () => {
  const l = { ...base, allowedMarkets: [0n, ...base.allowedMarkets.slice(1)], maxBaseLotsPerOrder: [500n, ...base.maxBaseLotsPerOrder.slice(1)] };
  const rows = Object.fromEntries(view(l).limits);
  assert.equal(rows["Max order, SOL"], "5 SOL");
  assert.match(rows["Markets"], /SOL/);
});

test("escape hatch is off without an Exit account and shows the home wallet when on", () => {
  assert.equal(view(base).escape, null);
  const exit = { owner: base.owner, traderAccount: base.traderAccount, home: "H".repeat(44), pendingHome: "P".repeat(44), pendingReadyTs: 0n, homeDelaySecs: 86_400 };
  assert.equal(view(base, { exit }).escape!.pendingHome, null);
  assert.equal(view(base, { exit: { ...exit, pendingReadyTs: 9n } }).escape!.pendingReadyTs, 9);
});

test("feed turns events into plain lines, hides bookkeeping, and keeps refusal reasons", () => {
  const events = [
    { type: "OrderRefused", ts: 3, body: { market: 0, code: 6001 } },
    { type: "EquitySnapshot", ts: 2, body: {} },
    { type: "OrderAllowed", ts: 1, body: { market: 0, side: 0, baseLots: "400" } },
  ];
  const f = view(base, { events }).feed;
  assert.equal(f.length, 2);
  assert.deepEqual([f[0].ok, f[0].text], [false, "Order on SOL refused"]);
  assert.match(f[0].note, /6001/);
  assert.deepEqual([f[1].ok, f[1].text], [true, "Bought 4 SOL"]);
});

test("durations read naturally", () => {
  assert.deepEqual([duration(86_400), duration(7_200), duration(90), duration(45)], ["1 d", "2 h", "90 s", "45 s"]);
});

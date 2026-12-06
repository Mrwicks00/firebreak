import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, eventRiskInstruction, isRisky, windowEnd } from "../event/signaler.ts";
import { IX } from "../lib/ix.ts";

const T = 1_700_000_000n;
const r = (o: object) => ({ id: "e", resolvesAt: T + 1_800n, ...o });

test("a market near 50/50 with real liquidity inside the lead window is risky", () => {
  assert.equal(isRisky(r({ probability: 0.5, liquidityUsd: 50_000 }), T), true);
});

test("near-certain markets, thin books and bad numbers are not risky", () => {
  assert.equal(isRisky(r({ probability: 0.97, liquidityUsd: 50_000 }), T), false);
  assert.equal(isRisky(r({ probability: 0.03, liquidityUsd: 50_000 }), T), false);
  assert.equal(isRisky(r({ probability: 0.5, liquidityUsd: 100 }), T), false);
  assert.equal(isRisky(r({ probability: NaN, liquidityUsd: 50_000 }), T), false);
  assert.equal(isRisky(r({}), T), false);
});

test("timing: not before the lead time, not after the tail", () => {
  const e = r({ scheduled: true });
  assert.equal(isRisky(e, T - 10_000n), false, "long before");
  assert.equal(isRisky(e, e.resolvesAt - 3_600n), true, "at the lead boundary");
  assert.equal(isRisky(e, e.resolvesAt + 900n), true);
  assert.equal(isRisky(e, e.resolvesAt + 901n), false, "after the tail");
});

test("the requested window ends at the latest risky event plus the tail", () => {
  const a = r({ scheduled: true });
  const b = { ...r({ scheduled: true }), resolvesAt: T + 3_000n };
  assert.equal(windowEnd([a, b], T), T + 3_000n + BigInt(DEFAULT_CONFIG.tailSecs));
  assert.equal(windowEnd([], T), null);
  assert.equal(windowEnd([r({ probability: 0.99, liquidityUsd: 1e6 })], T), null);
});

test("the instruction carries the signer, limits and caller accounts and the tag", () => {
  const ix = eventRiskInstruction("prog", "S", "L", "C", 42n);
  assert.deepEqual(ix.accounts.map((a) => [a.pubkey, a.isSigner, a.isWritable]), [["S", true, false], ["L", false, true], ["C", false, false]]);
  assert.equal(ix.data[0], IX.SET_EVENT_RISK);
  assert.equal(ix.data.length, 9);
});

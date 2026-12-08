import test from "node:test";
import assert from "node:assert/strict";
import { decodeCaller, CALLER_LEN } from "../lib/callers.ts";
import { removeCallerData, registerCallerData, IX } from "../lib/ix.ts";
import { buildAgentsView } from "../account/agents.ts";
import { encodeBase58 } from "../lib/base58.ts";

const key = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const callerBytes = (k: number, role: number, cap: bigint, exp: bigint) => {
  const b = new Uint8Array(CALLER_LEN);
  b.fill(k, 0, 32); b[32] = role;
  new DataView(b.buffer).setBigUint64(33, cap, true);
  new DataView(b.buffer).setBigInt64(41, exp, true);
  return b;
};
const markets = new Map([[1, { symbol: "SOL", baseLotsDecimals: 2, tickSize: 1 }]]);

test("a caller account decodes, and register/remove instruction data round-trip its fields", () => {
  const c = decodeCaller(callerBytes(7, 0, 50_000_000n, 1_700_000_000n))!;
  assert.equal(c.key, key(7)); assert.equal(c.role, 0); assert.equal(c.maxNotionalUsd, 50_000_000n); assert.equal(c.expiresTs, 1_700_000_000n);
  assert.equal(decodeCaller(new Uint8Array(10)), null);
  const reg = registerCallerData(key(7), 0, 50_000_000n, 99n);
  assert.equal(reg[0], IX.REGISTER_CALLER); assert.equal(reg.length, 1 + 32 + 1 + 8 + 8);
  const rem = removeCallerData(key(7));
  assert.equal(rem[0], IX.REMOVE_CALLER); assert.equal(rem.length, 33);
});

test("per-agent counts, the most common refusal, expiry, and unregistered keys", () => {
  const ev = (type: string, ts: number, body: Record<string, string | number>) => ({ type, ts, body });
  const events = [
    ev("OrderRefused", 50, { caller: key(7), market: 1, code: 6005 }),
    ev("OrderRefused", 40, { caller: key(7), market: 1, code: 6005 }),
    ev("OrderAllowed", 30, { caller: key(7), market: 1, side: 0, baseLots: 150 }),
    ev("OrderRefused", 20, { caller: key(9), market: 1, code: 6002 }), // never registered
    ev("OrderAllowed", 10, { caller: "OWNER", market: 1, side: 1, baseLots: 1 }), // the owner is not an agent
  ];
  const v = buildAgentsView({
    trader: "T", owner: "OWNER", events, markets, now: 100,
    callers: [decodeCaller(callerBytes(7, 0, 50_000_000n, 0n))!, decodeCaller(callerBytes(8, 0, 0n, 90n))!, decodeCaller(callerBytes(3, 2, 0n, 0n))!],
  });
  assert.equal(v.agents.length, 2, "the copy engine is not listed as an agent");
  const a = v.agents.find((r) => r.key === key(7))!;
  assert.deepEqual([a.allowed, a.refused, a.maxOrderUsd, a.status, a.lastTs], [1, 2, 50, "active", 50]);
  assert.deepEqual(a.topRefusal, { code: 6005, name: "OverNotional", times: 2 });
  const b = v.agents.find((r) => r.key === key(8))!;
  assert.equal(b.status, "expired"); assert.equal(b.maxOrderUsd, null);
  assert.deepEqual(v.unknownKeys, [key(9)]);
  assert.equal(v.activity.length, 4);
  assert.match(v.activity[0].why, /6005/); assert.ok(v.activity[0].next, "a refusal says what to change");
  assert.equal(v.activity[2].text, "Bought 1.5 SOL");
});

import { parseBuildRequest, parseOrderCheck } from "../account/api.ts";
const W = key(1), A = key(2);
test("agent requests are checked strictly before anything is built", () => {
  const ok = { action: "agent_connect", wallet: W, agentKey: A, maxOrderUsd: 100, expiresHours: 24, markets: ["SOL"], maxLossUsd: 50, weekendReduced: true };
  assert.equal(parseBuildRequest(ok).action, "agent_connect");
  assert.throws(() => parseBuildRequest({ ...ok, agentKey: W }), /different from your own wallet/);
  assert.throws(() => parseBuildRequest({ ...ok, agentKey: "nope" }), /base58/);
  assert.throws(() => parseBuildRequest({ ...ok, maxOrderUsd: -1 }), /maxOrderUsd/);
  assert.throws(() => parseBuildRequest({ ...ok, expiresHours: 1.5 }), /expiresHours/);
  assert.throws(() => parseBuildRequest({ ...ok, markets: [] }), /markets/);
  assert.equal(parseBuildRequest({ action: "agent_remove", wallet: W, agentKey: A }).action, "agent_remove");
  assert.throws(() => parseBuildRequest({ action: "agent_remove", wallet: W }), /agentKey/);
  const chk = { wallet: W, agentKey: A, market: "SOL", side: "buy", sizeUsd: 25 };
  assert.deepEqual(parseOrderCheck(chk), chk);
  for (const bad of [{ side: "hold" }, { sizeUsd: 0 }, { market: "a b" }, { agentKey: "x" }]) assert.throws(() => parseOrderCheck({ ...chk, ...bad }));
});

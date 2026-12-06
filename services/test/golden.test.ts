import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeBase58, encodeBase58, fromHex, toHex } from "../lib/base58.ts";
import { decodeEvent, eventsFromLogs } from "../lib/events.ts";
import {
  initLimitsData, registerCallerData, escapeEnableData, escapeDepositData, escapeWithdrawData, homeQueueData, triggerCooloffData, setPythData, setEventRiskData,
  IX, Side, SelfTrade, followData, guardPdas, limitOrderData, marketOrderData, registerOperatorData,
} from "../lib/ix.ts";

const g = JSON.parse(readFileSync(new URL("./fixtures/golden.json", import.meta.url), "utf8"));
const k = (n: number) => encodeBase58(new Uint8Array(32).fill(n));

test("base58 roundtrips and matches the Rust Display of the fixture keys", () => {
  assert.equal(k(1), g.keys.trader);
  assert.equal(k(2), g.keys.caller);
  assert.deepEqual(decodeBase58(g.keys.leader), new Uint8Array(32).fill(3));
  assert.equal(encodeBase58(Uint8Array.of(0, 0, 1)), "112");
});

test("PDA derivation matches solana find_program_address for every seed set", () => {
  const p = guardPdas(g.program_id);
  assert.equal(p.guard(g.keys.trader), g.pdas.guard);
  assert.equal(p.limits(g.keys.trader), g.pdas.limits);
  assert.equal(p.caller(g.keys.trader, g.keys.caller), g.pdas.caller);
  assert.equal(p.copy(g.keys.trader, g.keys.leader), g.pdas.copy);
  assert.equal(p.operator(g.keys.operator), g.pdas.operator);
  assert.equal(p.exit(g.keys.caller), g.pdas.exit);
});

test("every event decodes to the values the Rust side encoded", () => {
  const d = (n: string) => decodeEvent(fromHex(g.events[n]));
  assert.deepEqual(d("order_allowed"), { type: "OrderAllowed", trader: k(1), caller: k(2), market: 2n, side: 1, baseLots: 25n, price: 100_500n, ts: 1_800_000_123n });
  assert.deepEqual(d("order_refused"), { type: "OrderRefused", trader: k(1), caller: k(2), market: 0n, code: 6006, ts: 1_800_000_124n });
  assert.deepEqual(d("limits_changed"), { type: "LimitsChanged", trader: k(1), ts: 5n });
  assert.deepEqual(d("loosen_queued"), { type: "LoosenQueued", trader: k(1), kind: 5, readyTs: 99n });
  assert.deepEqual(d("followed"), {
    type: "Followed", followerTrader: k(1), leaderTrader: k(3), sizeRatioBps: 10_000, maxLossQuote: 1_000_000n,
    startEquity: 10_000_000_000_000n, leaderOperator: k(4), feeBps: 10, ts: 7n,
  });
  assert.deepEqual(d("unfollowed"), { type: "Unfollowed", followerTrader: k(1), leaderTrader: k(3), ts: 8n });
  assert.deepEqual(d("paused"), { type: "Paused", trader: k(1), paused: true, ts: 9n });
  assert.deepEqual(d("revoked"), { type: "Revoked", trader: k(1), ts: 10n });
  assert.deepEqual(d("equity_snapshot"), { type: "EquitySnapshot", trader: k(1), equity: -42n, windowStartTs: 11n, ts: 12n });
  assert.deepEqual(d("operator_registered"), { type: "OperatorRegistered", operator: k(4), builderCode: k(5), feeBps: 10, ts: 13n });
  assert.deepEqual(d("escape_enabled"), { type: "EscapeEnabled", trader: k(1), owner: k(2), home: k(6), homeDelaySecs: 86_400, ts: 14n });
  assert.deepEqual(d("escape_exit"), { type: "EscapeExit", trader: k(1), signer: k(2), amount: 5_000_000n, homeToken: k(7), byKeeper: true, ts: 15n });
  assert.deepEqual(d("escape_refused"), { type: "EscapeRefused", trader: k(1), signer: k(2), code: 8002, ts: 16n });
  assert.deepEqual(d("event_risk_set"), { type: "EventRiskSet", trader: k(1), signer: k(2), untilTs: 21n, ts: 22n });
  assert.deepEqual(d("cooloff_started"), { type: "CoolOffStarted", trader: k(1), untilTs: 19n, reason: 1, ts: 20n });
  assert.deepEqual(d("home_change"), { type: "HomeChange", trader: k(1), kind: 0, home: k(6), readyTs: 17n, ts: 18n });
});

test("decoding rejects truncated, trailing and unknown-tag data", () => {
  const ok = fromHex(g.events.paused);
  assert.throws(() => decodeEvent(ok.slice(0, ok.length - 1)));
  assert.throws(() => decodeEvent(Uint8Array.from([...ok, 0])));
  assert.throws(() => decodeEvent(Uint8Array.of(99)));
});

test("instruction encoders reproduce the Rust bytes exactly", () => {
  assert.equal(
    toHex(marketOrderData(IX.GUARDED_MARKET_ORDER, {
      side: Side.Ask, priceInTicks: 99_500n, numBaseLots: 25n, selfTradeBehavior: SelfTrade.CancelProvide,
      matchLimit: 7n, clientOrderId: 0x0102030405060708090a0b0c0d0e0f10n, cancelExisting: true,
      globalTraderIndexCount: 1, activeTraderBufferCount: 2,
    })),
    g.ix.guarded_market_order,
  );
  assert.equal(
    toHex(limitOrderData({
      side: Side.Bid, priceInTicks: 100_000n, numBaseLots: 10n, selfTradeBehavior: SelfTrade.Abort,
      clientOrderId: 2n, lastValidSlot: 123n, globalTraderIndexCount: 1, activeTraderBufferCount: 2,
    })),
    g.ix.guarded_limit_order,
  );
  assert.equal(
    toHex(followData({
      globalTraderIndexCount: 1, activeTraderBufferCount: 2, leaderTrader: k(3), sizeRatioBps: 2_500,
      maxLossQuote: 777n, leaderOperator: k(4),
    })),
    g.ix.follow,
  );
  assert.equal(toHex(registerOperatorData(k(5), 10, "x".repeat(32))), g.ix.register_operator);
  assert.equal(
    toHex(initLimitsData({
      markets: [[39n, 50n], [1n, 7n]], maxNotionalUsd: 1_000_000n, maxPositionNotionalUsd: 5_000_000n, priceBandBps: 500,
      maxLeverageX100: 1_000, dailyLossBudgetQuote: 123_456n, lossWindowSecs: 86_400, weekendMode: 2,
      weekendMaxLeverageX100: 200, cooloffAfterLiqSecs: 3_600, loosenDelaySecs: 86_400, eventMaxLeverageX100: 300, eventWindowCapSecs: 7_200,
    })),
    g.ix.init_limits,
  );
  assert.equal(toHex(registerCallerData(k(6), 1, 999n, -5n)), g.ix.register_caller);
});

test("events are only accepted from the guard program's own log lines", () => {
  const body = Buffer.from(fromHex(g.events.order_refused)).toString("base64");
  const logs = [
    `Program ${g.program_id} invoke [1]`,
    `Program data: ${body}`,
    "Program Other111111111111111111111111111111111111 invoke [2]",
    `Program data: ${body}`, // logged by some other program inside our CPI: must not count
    "Program Other111111111111111111111111111111111111 success",
    `Program ${g.program_id} failed: custom program error: 0x1796`,
  ];
  const evs = eventsFromLogs(logs, g.program_id);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, "OrderRefused");
});

test("escape instruction data matches the Rust encoding", () => {
  assert.equal(toHex(escapeEnableData(k(6), 86_400)), g.ix.escape_enable);
  assert.equal(toHex(escapeDepositData(7n, 2, 3)), g.ix.escape_deposit);
  assert.equal(toHex(escapeWithdrawData(5_000_000n, 2, 3)), g.ix.escape_withdraw);
  assert.equal(toHex(homeQueueData(k(6))), g.ix.escape_home_queue);
  assert.equal(toHex(triggerCooloffData(2, 3)), g.ix.trigger_cooloff);
  assert.equal(toHex(setEventRiskData(1_700_000_000n)), g.ix.set_event_risk);
  const hex = (n: number) => Buffer.from(new Uint8Array(32).fill(n)).toString("hex");
  assert.equal(
    toHex(setPythData({ maxDriftBps: 300, maxAgeSecs: 259_200, maxConfBps: 100, feeds: [{ assetId: 39n, feedIdHex: hex(8) }, { assetId: 1n, feedIdHex: hex(9) }] })),
    g.ix.set_pyth,
  );
});

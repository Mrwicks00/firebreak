import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, step, type AgentConfig } from "../sample-agent/agent.ts";
import { ALL_CODES, explainEvent, explainRefusal, nextStep } from "../sample-agent/explain.ts";
import { DryRunSender, SendFailure, type Sender } from "../copy-engine/engine.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";
import { eventsFromLogs } from "../lib/events.ts";
import { IX } from "../lib/ix.ts";
import { encodeBase58 } from "../lib/base58.ts";
import { GUARD, golden, guardTx } from "./helpers.ts";

const k = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const cfg: AgentConfig = {
  guardProgramId: GUARD, traderAccount: k(1), agentKey: k(2), marketName: "BTC", lots: 5n, triggerBps: 50, slippageBps: 100,
  marketAccounts: { logAuthority: k(20), globalConfig: k(21), perpAssetMap: k(22), orderbook: k(23), splineCollection: k(24), globalTraderIndex: [k(25)], activeTraderBuffer: [k(26)] },
};

test("momentum decisions: buy a rise, sell a fall, stand aside on small moves or bad data", () => {
  const up = decide(cfg, [100_000n, 101_000n]).intent!;
  assert.deepEqual([up.side, up.lots, up.limitTicks], ["bid", 5n, 102_010n]);
  const down = decide(cfg, [100_000n, 99_000n]).intent!;
  assert.deepEqual([down.side, down.limitTicks], ["ask", 98_010n]);
  assert.equal(decide(cfg, [100_000n, 100_100n]).intent, null);
  assert.match(decide(cfg, [100_000n, 100_100n]).why, /stood aside/);
  assert.equal(decide(cfg, [100_000n]).intent, null);
  assert.equal(decide(cfg, [0n, 100n]).intent, null);
});

test("an allowed order is sent as a guarded market order and explained", async () => {
  const sender = new DryRunSender();
  const r = await step(cfg, [100_000n, 101_000n], sender);
  assert.equal(r.explanation?.verdict, "allowed");
  assert.match(r.explanation!.detail, /moved up 1% and I follow momentum/);
  assert.equal(sender.sent[0].data[0], IX.GUARDED_MARKET_ORDER);
  assert.equal(sender.sent[0].accounts[9].pubkey, cfg.agentKey);
  assert.equal(r.signature, "dryrun-1");
});

test("no trade, no transaction, no explanation to give", async () => {
  const sender = new DryRunSender();
  const r = await step(cfg, [100_000n, 100_010n], sender);
  assert.equal(r.explanation, null);
  assert.equal(sender.sent.length, 0);
});

test("a guard refusal is explained with its name, reason and next step; nothing is retried", async () => {
  let calls = 0;
  const sender: Sender = { async send() { calls++; throw SendFailure.fromTxError({ InstructionError: [1, { Custom: 6009 }] }); } };
  const r = await step(cfg, [100_000n, 99_000n], sender);
  assert.equal(calls, 1);
  const x = r.explanation!;
  assert.equal(x.verdict, "refused");
  assert.equal(x.code, 6009);
  assert.match(x.headline, /WeekendRiskBlocked, 6009/);
  assert.match(x.detail, /closed session/);
  assert.match(x.detail, /account is unchanged/);
  assert.match(x.nextStep!, /session reopens/);
});

test("a network failure is explained as not a guard decision", async () => {
  const sender: Sender = { async send() { throw new SendFailure("network", "timeout"); } };
  const x = (await step(cfg, [100_000n, 101_000n], sender)).explanation!;
  assert.equal(x.verdict, "not-sent");
  assert.match(x.detail, /not a guard decision/);
  assert.match(x.detail, /timeout/);
});

test("every guard code has an explanation and a next step, and unknown codes are handled", () => {
  assert.deepEqual(ALL_CODES, GUARD_ERRORS.map((e) => e.code));
  for (const c of ALL_CODES) assert.ok((nextStep(c) ?? "").length > 20, `next step for ${c}`);
  const intent = { marketName: "BTC", side: "bid" as const, lots: 1n, reason: "test" };
  assert.equal(explainRefusal(intent, 9999).verdict, "not-sent");
  assert.match(explainRefusal(intent, 6001).detail, /1 lot of BTC/, "singular lot");
});

test("events read as one plain sentence each", () => {
  const evs = eventsFromLogs(guardTx(1, 1, ["order_allowed", "order_refused", "followed", "paused", "operator_registered"]).meta!.logMessages!, GUARD);
  const lines = evs.map((e) => explainEvent(e, { "2": "SOL", "0": "BTC" }));
  assert.equal(lines[0], "Allowed: sell 25 lots of SOL at 100500.");
  assert.match(lines[1], /Refused on BTC: OutsidePriceBand/);
  assert.match(lines[2], /paying the leader 0.1% per order/);
  assert.equal(lines[3], "Trading paused by the owner.");
  assert.match(lines[4], /0.1% fee/);
  assert.ok(golden.program_id === GUARD);
});

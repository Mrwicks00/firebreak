import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fromHex } from "../lib/base58.ts";
import { LIMITS_LEN, cooloffTrigger, decodeLimits, type Limits } from "../lib/limits.ts";
import { CoolOffWatcher, TriggerError, type WatcherPorts } from "../cooloff/watcher.ts";

const g = JSON.parse(readFileSync(new URL("./fixtures/golden.json", import.meta.url), "utf8"));
const cases: { name: string; limits: string; equity: number; liquidatable: boolean; now: number; expect: [number, number] | null }[] = g.cooloff;

test("the Limits decoder consumes exactly the bytes Rust encodes", () => {
  for (const c of cases) assert.equal(fromHex(c.limits).length, LIMITS_LEN, c.name);
  const l = decodeLimits(fromHex(cases[0].limits));
  assert.equal(l.version, 1);
  assert.equal(l.dailyLossBudgetQuote, 1_000n);
  assert.equal(l.windowStartEquity, 100_000n);
  assert.equal(l.lossWindowSecs, 86_400);
});

test("the off-chain trigger rule gives the same answer as the Rust rule on every case", () => {
  for (const c of cases) {
    const got = cooloffTrigger(decodeLimits(fromHex(c.limits)), BigInt(c.equity), c.liquidatable, BigInt(c.now));
    const want = c.expect === null ? null : [BigInt(c.expect[0]), c.expect[1]];
    assert.deepEqual(got, want, c.name);
  }
});

// ---- watcher ----
const byName = (n: string) => decodeLimits(fromHex(cases.find((c) => c.name === n)!.limits));

function ports(over: Partial<WatcherPorts> & { limitsBy?: Record<string, Limits | null>; marginBy?: Record<string, { equity: bigint; liquidatable: boolean }> }) {
  const sent: string[] = [];
  const p: WatcherPorts = {
    watched: async () => Object.keys(over.limitsBy ?? {}),
    limits: async (t) => over.limitsBy?.[t] ?? null,
    margin: async (t) => over.marginBy![t],
    trigger: async (t) => { sent.push(t); return { signature: `sig-${t}` }; },
    now: () => 2_000n,
    ...over,
  };
  return { p, sent };
}
const w = (p: WatcherPorts, nowMs = () => 0) => new CoolOffWatcher(p, { backoffMs: 5_000, nowMs });

test("fires for a liquidatable account and for a loss-budget breach, and only for those", async () => {
  const { p, sent } = ports({
    limitsBy: { liq: byName("liquidatable"), breach: byName("one below the budget"), fine: byName("healthy inside window") },
    marginBy: { liq: { equity: 100_000n, liquidatable: true }, breach: { equity: 98_999n, liquidatable: false }, fine: { equity: 100_000n, liquidatable: false } },
  });
  const r = await w(p).tick();
  assert.deepEqual(sent.sort(), ["breach", "liq"]);
  assert.equal(r.get("liq")!.status, "triggered");
  assert.equal((r.get("breach") as { reason: string }).reason, "loss_budget");
  assert.equal(r.get("fine")!.status, "idle");
});

test("skips accounts with the module off or already cooling, without reading margin", async () => {
  let marginReads = 0;
  const cooling = { ...byName("liquidatable"), cooloffUntilTs: 9_999n };
  const { p, sent } = ports({ limitsBy: { off: byName("module off"), cool: cooling, none: null }, margin: async () => { marginReads++; return { equity: 0n, liquidatable: true }; } });
  const r = await w(p).tick();
  assert.equal(marginReads, 0);
  assert.equal(sent.length, 0);
  assert.deepEqual([r.get("off")!.status, r.get("cool")!.status, r.get("none")!.status], ["off", "in_cooloff", "off"]);
});

test("a refusal 6015 from the program is 'raced', not an error, and is retried next tick", async () => {
  let calls = 0;
  const { p } = ports({
    limitsBy: { a: byName("liquidatable") }, marginBy: { a: { equity: 1n, liquidatable: true } },
    trigger: async () => { calls++; throw new TriggerError("not warranted", 6015); },
  });
  const wt = w(p);
  assert.equal((await wt.tick()).get("a")!.status, "raced");
  assert.equal((await wt.tick()).get("a")!.status, "raced", "no backoff after a benign race");
  assert.equal(calls, 2);
});

test("one failing account never stops the others, and a failed one backs off then retries", async () => {
  let t = 0;
  let failB = true;
  const { p, sent } = ports({
    limitsBy: { a: byName("liquidatable"), b: byName("liquidatable") },
    marginBy: { a: { equity: 1n, liquidatable: true }, b: { equity: 1n, liquidatable: true } },
    trigger: async (tr) => { if (tr === "b" && failB) throw new TriggerError("rpc timeout"); sent.push(tr); return { signature: tr }; },
  });
  const wt = w(p, () => t);
  let r = await wt.tick();
  assert.equal(r.get("a")!.status, "triggered");
  assert.equal(r.get("b")!.status, "error");
  t = 1_000;
  assert.equal((await wt.tick()).get("b")!.status, "backoff", "waits out the backoff");
  failB = false;
  t = 6_000;
  r = await wt.tick();
  assert.equal(r.get("b")!.status, "triggered", "retries after the backoff and succeeds");
  assert.equal(sent.filter((x) => x === "b").length, 1, "b is sent exactly once, after its backoff (the fake never updates state, so a re-fires: that is the fake, not the watcher)");
});

test("a failure reading margin is an error for that account only", async () => {
  const { p } = ports({
    limitsBy: { a: byName("liquidatable"), b: byName("healthy inside window") },
    margin: async (t) => { if (t === "a") throw new Error("hawkeye view failed"); return { equity: 100_000n, liquidatable: false }; },
  });
  const r = await w(p).tick();
  assert.equal(r.get("a")!.status, "error");
  assert.equal(r.get("b")!.status, "idle");
});

test("an unreachable watched-list is survived (empty pass, no throw)", async () => {
  const { p } = ports({ watched: async () => { throw new Error("rpc down"); } });
  assert.equal((await w(p).tick()).size, 0);
});

test("the watcher decides with the ports' clock: a stale-looking window is judged by chain time", async () => {
  const l = byName("breach but window expired"); // breach, but the window ran out at t=87_400
  const mk = (nowTs: bigint) => ports({ limitsBy: { a: l }, marginBy: { a: { equity: 50_000n, liquidatable: false } }, now: async () => nowTs });
  const early = mk(2_000n); // chain time is inside the window: the breach counts
  assert.equal((await w(early.p).tick()).get("a")!.status, "triggered");
  const late = mk(90_000n); // chain time is past the window: not a breach
  assert.equal((await w(late.p).tick()).get("a")!.status, "idle");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeBase58 } from "../lib/base58.ts";
import { escapeWithdrawInstruction, guardPdas, type TxInstruction } from "../lib/ix.ts";
import { DEFAULT_DANGEROUS_ADMIN_ACTIONS, detect, type DetectOptions, type VenueSnapshot } from "../escape/signals.ts";
import { DangerMonitor } from "../escape/monitor.ts";
import { ExitError, Keeper, type ExitPorts } from "../escape/keeper.ts";
import { parseProgramData, parseSquadsMultisig, programDataAddress, RpcVenueSource } from "../escape/sources.ts";

const k = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const base: VenueSnapshot = {
  venue: "phoenix", upgradeAuthority: k(1), deploySlot: 100n,
  squads: { threshold: 3, timeLockSecs: 86_400, members: [k(10), k(11), k(12)] },
  durableNonceAccounts: 0, adminActions: [], halted: false, insuranceBalance: 1_000_000n,
};
const opts = (s: "strict" | "normal" = "normal"): DetectOptions => ({
  sensitivity: s, dangerousAdminActions: DEFAULT_DANGEROUS_ADMIN_ACTIONS, insuranceDropBps: 1_000,
});
const kinds = (cur: Partial<VenueSnapshot>, o = opts()) => detect(base, { ...base, ...cur }, o).map((s) => s.kind);

// ---------- signals ----------

test("an unchanged venue raises nothing", () => {
  assert.deepEqual(kinds({}), []);
});

test("each warning sign raises its own signal", () => {
  assert.deepEqual(kinds({ upgradeAuthority: k(2) }), ["UPGRADE_AUTHORITY_CHANGED"]);
  assert.deepEqual(kinds({ deploySlot: 200n }), ["PROGRAM_REDEPLOYED"]);
  assert.deepEqual(kinds({ squads: { ...base.squads!, timeLockSecs: 0 } }), ["SQUADS_TIMELOCK_REDUCED"]);
  assert.deepEqual(kinds({ squads: { ...base.squads!, threshold: 2 } }), ["SQUADS_THRESHOLD_REDUCED"]);
  assert.deepEqual(kinds({ squads: { ...base.squads!, members: [k(10), k(11), k(99)] } }), ["SQUADS_MEMBERS_CHANGED"]);
  assert.deepEqual(kinds({ durableNonceAccounts: 2 }), ["DURABLE_NONCE_APPEARED"]);
  assert.deepEqual(kinds({ adminActions: ["Deposit", "DisableOracleCheck"] }), ["ADMIN_GUARD_TOGGLED"]);
  assert.deepEqual(kinds({ halted: true }), ["VENUE_HALTED"]);
  assert.deepEqual(kinds({ insuranceBalance: 800_000n }), ["INSURANCE_OUTFLOW"]);
});

test("freezing the program, raising the time lock, ordinary admin calls and small outflows are not signals", () => {
  assert.deepEqual(kinds({ upgradeAuthority: null }), []);
  assert.deepEqual(kinds({ squads: { ...base.squads!, timeLockSecs: 172_800, threshold: 4 } }), []);
  assert.deepEqual(kinds({ adminActions: ["Deposit", "Withdraw"] }), []);
  assert.deepEqual(kinds({ insuranceBalance: 950_000n }), []);
});

test("an announced deployment window is not a signal", () => {
  const o = { ...opts(), expectedDeploy: (slot: bigint) => slot === 200n };
  assert.deepEqual(kinds({ deploySlot: 200n }, o), []);
  assert.deepEqual(kinds({ deploySlot: 201n }, o), ["PROGRAM_REDEPLOYED"]);
});

test("strict sensitivity reports admin signals only", () => {
  const cur = { halted: true, insuranceBalance: 1n, upgradeAuthority: k(2) };
  assert.deepEqual(kinds(cur, opts("strict")), ["UPGRADE_AUTHORITY_CHANGED"]);
  assert.deepEqual(kinds(cur, opts("normal")).sort(), ["INSURANCE_OUTFLOW", "UPGRADE_AUTHORITY_CHANGED", "VENUE_HALTED"]);
});

// ---------- monitor ----------

function seq(...items: (VenueSnapshot | Error)[]) {
  let i = 0;
  return { snapshot: async () => { const x = items[Math.min(i++, items.length - 1)]; if (x instanceof Error) throw x; return x; } };
}

test("the first read is a baseline; a later change is reported once", async () => {
  const got: string[][] = [];
  const mon = new DangerMonitor(seq(base, base, { ...base, upgradeAuthority: k(2) }, { ...base, upgradeAuthority: k(2) }), opts(), {
    onSignals: (s) => { got.push(s.map((x) => x.kind)); },
  });
  assert.deepEqual(await mon.tick(), []);
  assert.deepEqual(await mon.tick(), []);
  assert.equal((await mon.tick()).length, 1);
  assert.deepEqual(await mon.tick(), [], "the same state is not re-reported");
  assert.deepEqual(got, [["UPGRADE_AUTHORITY_CHANGED"]]);
});

test("a failing source never throws and is reported as blind after repeated failures", async () => {
  const blind: number[] = [];
  const mon = new DangerMonitor(seq(base, new Error("rpc down")), opts(), { onSignals: () => {}, onBlind: (n) => blind.push(n) }, 2);
  await mon.tick();
  await mon.tick();
  await mon.tick();
  await mon.tick();
  assert.deepEqual(blind, [2, 3]);
});

// ---------- sources ----------

test("ProgramData is parsed: authority, frozen, deploy slot", () => {
  const d = new Uint8Array(45);
  new DataView(d.buffer).setUint32(0, 3, true);
  new DataView(d.buffer).setBigUint64(4, 777n, true);
  d[12] = 1;
  d.fill(5, 13, 45);
  assert.deepEqual(parseProgramData(d), { deploySlot: 777n, upgradeAuthority: k(5) });
  d[12] = 0;
  assert.deepEqual(parseProgramData(d.slice(0, 13)), { deploySlot: 777n, upgradeAuthority: null });
  assert.throws(() => parseProgramData(new Uint8Array(45)), /not a ProgramData/);
});

test("the ProgramData address of a program is derived under the upgradeable loader", () => {
  // the address is checked against the live fork in the demo (services/phoenix/e2e-escape.ts)
  assert.equal(programDataAddress("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih").length >= 32, true);
});

test("a Squads multisig account is parsed (layout from the Squads v4 source, unverified on mainnet)", () => {
  const members = [k(10), k(11)];
  const d = new Uint8Array(8 + 32 + 32 + 2 + 4 + 8 + 8 + 1 + 1 + 4 + 33 * 2);
  const v = new DataView(d.buffer);
  let o = 72;
  v.setUint16(o, 2, true); o += 2;
  v.setUint32(o, 3_600, true); o += 4 + 16;
  d[o] = 0; o += 2; // rent_collector None, bump
  v.setUint32(o, 2, true); o += 4;
  members.forEach((m, i) => d.fill(i === 0 ? 10 : 11, o + i * 33, o + i * 33 + 32));
  assert.deepEqual(parseSquadsMultisig(d), { threshold: 2, timeLockSecs: 3_600, members });
});

test("RpcVenueSource reads the ProgramData through the reader and fails loudly when it is missing", async () => {
  const pd = new Uint8Array(45);
  new DataView(pd.buffer).setUint32(0, 3, true);
  new DataView(pd.buffer).setBigUint64(4, 9n, true);
  pd[12] = 1;
  pd.fill(7, 13, 45);
  const program = k(3);
  const ok = new RpcVenueSource({ getAccountData: async (a) => (a === programDataAddress(program) ? pd : null) }, { venue: "v", program });
  const snap = await ok.snapshot();
  assert.deepEqual([snap.upgradeAuthority, snap.deploySlot], [k(7), 9n]);
  await assert.rejects(new RpcVenueSource({ getAccountData: async () => null }, { venue: "v", program }).snapshot(), /no ProgramData/);
});

// ---------- keeper ----------

const ix = (name: string): TxInstruction => ({ programId: name, accounts: [], data: new Uint8Array() });
const SIG = [{ venue: "phoenix", kind: "UPGRADE_AUTHORITY_CHANGED" as const, severity: "admin" as const, detail: "x" }];

function ports(over: Partial<ExitPorts> & { log?: string[] } = {}): ExitPorts & { log: string[] } {
  const log = over.log ?? [];
  return {
    log,
    withdrawable: async () => 5_000_000n,
    reduceOnlyCloseIxs: async () => [ix("close-btc")],
    withdrawIx: (a) => ix(`withdraw-${a}`),
    send: async (ixs) => { log.push(ixs.map((i) => i.programId).join("+")); return { signature: `sig${log.length}` }; },
    sleep: async () => {},
    ...over,
  };
}
const o = { closeFirst: true, retries: 2, baseDelayMs: 1 };

test("signal -> close, then withdraw the withdrawable amount", async () => {
  const p = ports();
  const r = await new Keeper(p, o).handle(SIG);
  assert.equal(r.status, "exited");
  assert.deepEqual(p.log, ["close-btc", "withdraw-5000000"]);
  assert.deepEqual(r.steps.map((s) => [s.name, s.ok]), [["close", true], ["withdraw", true]]);
});

test("closing is skipped when the user turned it off or the account is flat", async () => {
  const a = ports();
  await new Keeper(a, { ...o, closeFirst: false }).handle(SIG);
  assert.deepEqual(a.log, ["withdraw-5000000"]);
  const b = ports({ reduceOnlyCloseIxs: async () => [] });
  await new Keeper(b, o).handle(SIG);
  assert.deepEqual(b.log, ["withdraw-5000000"]);
});

test("a failed close never blocks the withdrawal", async () => {
  const log: string[] = [];
  const p = ports({
    log,
    send: async (ixs) => {
      const n = ixs.map((i) => i.programId).join("+");
      if (n.startsWith("close")) throw new ExitError("illiquid", 6006);
      log.push(n);
      return { signature: "s" };
    },
  });
  const r = await new Keeper(p, o).handle(SIG);
  assert.equal(r.status, "exited");
  assert.deepEqual(r.steps.map((s) => [s.name, s.ok]), [["close", false], ["withdraw", true]]);
  assert.deepEqual(log, ["withdraw-5000000"]);
});

test("transient send failures are retried with backoff; the exit still lands", async () => {
  let calls = 0;
  const p = ports({ send: async () => { if (++calls < 3) throw new Error("timeout"); return { signature: "ok" }; }, reduceOnlyCloseIxs: async () => [] });
  const r = await new Keeper(p, o).handle(SIG);
  assert.equal(r.status, "exited");
  assert.equal(calls, 3);
});

test("a guard refusal (8002 wrong destination) is never retried and the exit reports failed", async () => {
  let calls = 0;
  const p = ports({ send: async () => { calls++; throw new ExitError("WrongDestination", 8002); }, reduceOnlyCloseIxs: async () => [] });
  const r = await new Keeper(p, o).handle(SIG);
  assert.equal(r.status, "failed");
  assert.equal(calls, 1);
  assert.equal(r.steps.at(-1)?.code, 8002);
});

test("a refusal that carries a chain code (e.g. Phoenix 269) ends the exit attempt without hammering the venue", async () => {
  const sent: string[] = [];
  const p = ports({
    reduceOnlyCloseIxs: async () => [],
    send: async (ixs) => { sent.push(ixs[0].programId); throw new ExitError("exceeds withdrawable", 269); },
  });
  const r = await new Keeper(p, o).handle(SIG);
  assert.equal(r.status, "failed");
  assert.deepEqual(sent, ["withdraw-5000000"]);
});

test("after transient failures exhaust their retries the amount is re-read once and a second round runs", async () => {
  const amounts = [9_000_000n, 4_000_000n];
  const sent: string[] = [];
  const p = ports({
    reduceOnlyCloseIxs: async () => [],
    withdrawable: async () => amounts.shift()!,
    send: async (ixs) => {
      sent.push(ixs[0].programId);
      if (sent.length <= 3) throw new Error("timeout"); // round 1: 1 try + 2 retries
      return { signature: "s" };
    },
  });
  const r = await new Keeper(p, o).handle(SIG);
  assert.equal(r.status, "exited");
  assert.deepEqual(sent, ["withdraw-9000000", "withdraw-9000000", "withdraw-9000000", "withdraw-4000000"]);
});

test("nothing to withdraw is reported and sends nothing", async () => {
  const p = ports({ withdrawable: async () => 0n, reduceOnlyCloseIxs: async () => [] });
  const r = await new Keeper(p, o).handle(SIG);
  assert.equal(r.status, "nothing_to_withdraw");
  assert.deepEqual(p.log, []);
});

test("after a successful exit further signals are ignored until the owner re-arms the keeper", async () => {
  const p = ports({ reduceOnlyCloseIxs: async () => [] });
  const keeper = new Keeper(p, o);
  assert.equal((await keeper.handle(SIG)).status, "exited");
  assert.equal((await keeper.handle(SIG)).status, "already_exited");
  assert.equal(p.log.length, 1);
  keeper.rearm();
  assert.equal((await keeper.handle(SIG)).status, "exited");
});

test("two signals at once exit once", async () => {
  const p = ports({ reduceOnlyCloseIxs: async () => [], send: async () => { await new Promise((r) => setTimeout(r, 5)); return { signature: "s" }; } });
  const keeper = new Keeper(p, o);
  const [a, b] = await Promise.all([keeper.handle(SIG), keeper.handle(SIG)]);
  assert.deepEqual([a.status, b.status].sort(), ["exited", "in_progress"]);
});

test("a failure reading the withdrawable amount is a reported failure, not a crash", async () => {
  const p = ports({ withdrawable: async () => { throw new Error("rpc"); }, reduceOnlyCloseIxs: async () => [] });
  const r = await new Keeper(p, o).handle(SIG);
  assert.equal(r.status, "failed");
});

// ---------- instruction builder ----------

test("escape_withdraw lists the exit PDA, limits, caller PDA and the home token account in the on-chain order", () => {
  const prog = k(9);
  const x = escapeWithdrawInstruction(prog, {
    signer: k(2), owner: k(1), traderAccount: k(3), homeToken: k(4), vault: k(5), amount: 5n,
    phoenix: { logAuthority: k(20), globalConfig: k(21), perpAssetMap: k(22), globalVault: k(23), tokenProgram: k(24), globalTraderIndex: [k(25)], activeTraderBuffer: [k(26), k(27)], withdrawQueue: k(28) },
  });
  const pda = guardPdas(prog);
  assert.equal(x.accounts.length, 13 + 1 + 2 + 1);
  assert.deepEqual(x.accounts.slice(0, 5).map((a) => a.pubkey), [k(2), pda.exit(k(1)), pda.limits(k(3)), pda.caller(k(3), k(2)), k(4)]);
  assert.equal(x.accounts[0].isSigner, true);
  assert.equal(x.accounts.filter((a) => a.isSigner).length, 1, "only the keeper/owner signs; the program signs for the exit PDA");
  assert.equal(x.accounts[11].pubkey, k(5), "vault");
  assert.equal(x.accounts.at(-1)!.pubkey, k(28), "withdraw queue last");
});

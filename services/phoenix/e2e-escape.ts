// Fork scenario against REAL Phoenix state: the escape hatch (docs/08).
//   1. owner opts in: Phoenix trader registered with the owner's exit PDA as authority, limits, enable, keeper.
//   2. funds go in through escape_deposit.
//   3. refusals on the real Phoenix binary: stranger (8001), keeper to an attacker's account (8002), keeper trade (6002).
//   4. a danger monitor watches Phoenix's real ProgramData; the venue's upgrade authority is flipped on the fork
//      (simulated admin change) -> monitor fires -> keeper exits -> funds sit at the home wallet, guard paused.
import { execFileSync } from "node:child_process";
import { createPhoenixClient, type Authority } from "@ellipsis-labs/rise";
import { address } from "@solana/kit";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, call, rpc, send, signer } from "./fork.ts";
import { computeBudget, exchangeKeys, guardCode, market, marketAccounts, midUsd, pdas, toKit, usdToTicks } from "./guardfork.ts";
import { readTrader } from "./adapters.ts";
import { DEFAULT_RULES } from "./guardsetup.ts";
import { decodeBase58, encodeBase58 } from "../lib/base58.ts";
import { findProgramAddress } from "../lib/pda.ts";
import { eventsFromLogs, type GuardEvent } from "../lib/events.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";
import {
  escapeDepositData, escapeEnableData, escapeWithdrawInstruction, guardedMarketOrder, initLimitsData, registerCallerData, ROLE, Side,
  PHOENIX_PROGRAM, type TxInstruction,
} from "../lib/ix.ts";
import { DEFAULT_DANGEROUS_ADMIN_ACTIONS } from "../escape/signals.ts";
import { DangerMonitor } from "../escape/monitor.ts";
import { ExitError, Keeper } from "../escape/keeper.ts";
import { RpcVenueSource, parseProgramData, programDataAddress } from "../escape/sources.ts";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const MINT = "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A";
const ata = (owner: string) => findProgramAddress([decodeBase58(owner), decodeBase58(TOKEN), decodeBase58(MINT)], ATA_PROGRAM).address;
const label = (c: number | null) => (c === null ? "no code" : `${c} ${GUARD_ERRORS.find((e) => e.code === c)?.name ?? ""}`.trim());
const logsOf = (e: any): string[] => e?.context?.logs ?? e?.cause?.context?.logs ?? [];
const exists = async (a: string) => (await rpc.getAccountInfo(address(a), { encoding: "base64" }).send()).value !== null;
const tokenAmount = async (a: string) => {
  const r = await rpc.getAccountInfo(address(a), { encoding: "base64" }).send();
  return r.value ? Buffer.from(r.value.data[0], "base64").readBigUInt64LE(64) : null;
};
const retry = async <T>(f: () => Promise<T>) => { let l: unknown; for (let i = 0; i < 4; i++) { try { return await f(); } catch (e) { l = e; await new Promise((r) => setTimeout(r, 1500)); } } throw l; };

// A fresh owner per run (ESCAPE_OWNER=<name>): a finished run leaves its exit PDA exited and the funds at home.
const who = process.env.ESCAPE_OWNER ?? "eve";
const owner = await signer(who);
const keeper = await signer("keeper");
const stranger = await signer("stranger");
const home = await signer(`${who}-home`);
const attacker = await signer("attacker");
for (const s of [owner, keeper, stranger]) await airdrop(s.address, 20);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const exitPda = pdas.exit(owner.address);
const trader = (await client.pda.getTraderAddress({ authority: exitPda as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
const logAuthority = (await client.pda.getLogAuthorityAddress()) as string;
const keys = await exchangeKeys();
const [GTI, ATB] = [keys.globalTraderIndex.length, keys.activeTraderBuffer.length];
const vault = ata(exitPda);
const homeToken = ata(home.address);
const attackerToken = ata(attacker.address);
console.log("owner", owner.address, "\nexit PDA", exitPda, "\ntrader account", trader, "\nhome wallet", home.address);

const sendIxs = async (ixs: TxInstruction[], payer: typeof owner, cu = 1_400_000) => send([computeBudget(cu), ...ixs.map(toKit)], payer);
const eventsOf = async (sig: string): Promise<GuardEvent[]> => {
  const tx = await rpc.getTransaction(sig as never, { maxSupportedTransactionVersion: 0, encoding: "json" }).send();
  return eventsFromLogs((tx?.meta?.logMessages ?? []) as string[], GUARD_PROGRAM_ID);
};

// ---- 1. opt in ----
if (!(await exists(trader))) {
  const env = { ...process.env, NODE_OPTIONS: "--dns-result-order=ipv4first" };
  for (const script of ["register.ts", "activate.ts"]) await retry(async () => execFileSync("node", [script, `addr:${exitPda}`], { env, stdio: "pipe" }));
  console.log("registered + activated a Phoenix trader whose authority is the exit PDA");
}
await call("surfnet_setTokenAccount", [home.address, MINT, { amount: 0 }]);
await call("surfnet_setTokenAccount", [attacker.address, MINT, { amount: 0 }]);
if (!(await exists(pdas.limits(trader)))) {
  const init: TxInstruction = {
    programId: GUARD_PROGRAM_ID,
    accounts: [
      { pubkey: owner.address, isSigner: true, isWritable: true },
      { pubkey: trader, isSigner: false, isWritable: false },
      { pubkey: pdas.limits(trader), isSigner: false, isWritable: true },
      { pubkey: SYSTEM, isSigner: false, isWritable: false },
    ],
    data: initLimitsData(DEFAULT_RULES),
  };
  console.log("init_limits (authority is the exit PDA)", await sendIxs([init], owner));
}
if (!(await exists(exitPda))) {
  const enable: TxInstruction = {
    programId: GUARD_PROGRAM_ID,
    accounts: [
      { pubkey: owner.address, isSigner: true, isWritable: true },
      { pubkey: exitPda, isSigner: false, isWritable: true },
      { pubkey: trader, isSigner: false, isWritable: true },
      { pubkey: pdas.guard(trader), isSigner: false, isWritable: false },
      { pubkey: PHOENIX_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: logAuthority, isSigner: false, isWritable: false },
      { pubkey: keys.globalConfig, isSigner: false, isWritable: false },
      { pubkey: SYSTEM, isSigner: false, isWritable: false },
    ],
    data: escapeEnableData(home.address, 24 * 3600),
  };
  console.log("escape_enable: position authority -> guard PDA, home =", home.address, await sendIxs([enable], owner));
}
if (!(await exists(pdas.caller(trader, keeper.address)))) {
  const reg: TxInstruction = {
    programId: GUARD_PROGRAM_ID,
    accounts: [
      { pubkey: owner.address, isSigner: true, isWritable: true },
      { pubkey: pdas.limits(trader), isSigner: false, isWritable: false },
      { pubkey: pdas.caller(trader, keeper.address), isSigner: false, isWritable: true },
      { pubkey: SYSTEM, isSigner: false, isWritable: false },
    ],
    data: registerCallerData(keeper.address, ROLE.Keeper, 0n, 0n),
  };
  console.log("register_caller (keeper role)", await sendIxs([reg], owner));
}

// ---- 2. fund through escape_deposit ----
const DEPOSIT = 2_000_000_000n; // 2000 collateral units
if ((await readTrader(trader)).state.quoteLotCollateral < DEPOSIT / 2n) {
  await call("surfnet_setTokenAccount", [exitPda, MINT, { amount: Number(DEPOSIT) }]);
  const sdk: any = await retry(() => (client.ixs as any).buildDepositFunds({ authority: exitPda as Authority, amount: DEPOSIT }));
  const a: string[] = sdk.accounts.map((x: any) => String(x.address));
  const w = (x: any) => x.role === 1 || x.role === 3;
  const meta = (i: number) => ({ pubkey: a[i], isSigner: false, isWritable: w(sdk.accounts[i]) });
  const dep: TxInstruction = {
    programId: GUARD_PROGRAM_ID,
    accounts: [
      { pubkey: owner.address, isSigner: true, isWritable: false },
      { pubkey: exitPda, isSigner: false, isWritable: false },
      meta(0), meta(1), meta(2), // phoenix, log authority, global config
      ...[4, 5, 6, 7].map(meta), // vault, trader account, global vault, token program
      ...a.slice(8).map((_, i) => meta(8 + i)), // trader index + active trader buffer
    ],
    data: escapeDepositData(DEPOSIT, GTI, ATB),
  };
  if (a.length !== 8 + GTI + ATB) throw new Error(`unexpected deposit account count ${a.length}`);
  if (a[4] !== vault) throw new Error(`vault ${vault} is not the SDK's token account ${a[4]}`);
  console.log("escape_deposit", DEPOSIT.toString(), await sendIxs([dep], owner));
}
const collateral = async () => (await readTrader(trader)).state.quoteLotCollateral;
console.log("Phoenix collateral:", (await collateral()).toString(), "| home:", await tokenAmount(homeToken));

// ---- exit instruction (real Phoenix withdraw accounts) ----
async function withdrawIx(signerAddr: string, dest: string, amount: bigint): Promise<TxInstruction> {
  const sdk: any = await retry(() => (client.ixs as any).buildWithdrawFunds({ authority: exitPda as Authority, amount }));
  const a: string[] = sdk.accounts.map((x: any) => String(x.address));
  if (a.length !== 9 + GTI + ATB + 1) throw new Error(`unexpected withdraw account count ${a.length}`);
  if (a[7] !== vault) throw new Error("withdraw vault mismatch");
  return escapeWithdrawInstruction(GUARD_PROGRAM_ID, {
    signer: signerAddr, owner: owner.address, traderAccount: trader, homeToken: dest, vault, amount,
    phoenix: {
      logAuthority: a[1], globalConfig: a[2], perpAssetMap: a[5], globalVault: a[6], tokenProgram: a[8],
      globalTraderIndex: a.slice(9, 9 + GTI), activeTraderBuffer: a.slice(9 + GTI, 9 + GTI + ATB), withdrawQueue: a[a.length - 1],
    },
  });
}

// ---- 3. refusals on the real binary ----
async function expectRefused(what: string, ixs: TxInstruction[], payer: typeof owner, want: number) {
  const before = await collateral();
  try {
    await sendIxs(ixs, payer);
    console.log(`  ${what}: UNEXPECTEDLY ALLOWED`);
    process.exitCode = 1;
  } catch (e: any) {
    const code = guardCode(e);
    const ok = code === want && (await collateral()) === before;
    console.log(`  ${what}: REFUSED ${label(code)} ${ok ? "(as required, collateral untouched)" : "<-- WRONG"}`);
    if (!ok) { process.exitCode = 1; if (process.env.VERBOSE) console.log(logsOf(e).map((l) => "    " + l.slice(0, 160)).join("\n")); }
  }
}
console.log("refusals:");
const amt = 100_000_000n;
await expectRefused("stranger withdraws to the home wallet", [await withdrawIx(stranger.address, homeToken, amt)], stranger, 8001);
await expectRefused("keeper withdraws to an attacker's account", [await withdrawIx(keeper.address, attackerToken, amt)], keeper, 8002);
await expectRefused("owner redirects to an attacker's account", [await withdrawIx(owner.address, attackerToken, amt)], owner, 8002);
{
  const m = await market("SOL");
  const mid = await midUsd("SOL");
  const trade = guardedMarketOrder(GUARD_PROGRAM_ID, trader, keeper.address, await marketAccounts(m, logAuthority), {
    side: Side.Bid, priceInTicks: usdToTicks(m, mid * 1.02), numBaseLots: 10n,
  });
  await expectRefused("keeper opens a position", [trade], keeper, 6002);
}

// ---- 4. monitor -> keeper -> exit ----
const reader = {
  getAccountData: async (addr: string) => {
    const r = await retry(() => rpc.getAccountInfo(address(addr), { encoding: "base64" }).send());
    return r.value ? Uint8Array.from(Buffer.from(r.value.data[0], "base64")) : null;
  },
};
// Start from the real Phoenix ProgramData: a previous run may have left the simulated admin change behind.
await call("surfnet_resetAccount", [programDataAddress(PHOENIX_PROGRAM), { includeOwnedAccounts: false }]);
const source = new RpcVenueSource(reader, { venue: "phoenix", program: PHOENIX_PROGRAM });
const exits: string[] = [];
let pending: Promise<unknown> = Promise.resolve();
const send_ = {
  send: async (ixs: TxInstruction[]) => {
    try {
      return { signature: await sendIxs(ixs, keeper) };
    } catch (e: any) {
      throw new ExitError(String(e?.cause?.message ?? e?.message).slice(0, 200), guardCode(e) ?? undefined);
    }
  },
};
// The keeper port builds the instruction synchronously: prebuild it when the amount is read.
let built: { amount: bigint; ix: TxInstruction } | null = null;
const realKeeper = new Keeper(
  {
    ...send_,
    reduceOnlyCloseIxs: async () => [], // flat account in this scenario (closing is covered by the keeper tests)
    withdrawable: async () => { const amt = await collateral(); built = { amount: amt, ix: await withdrawIx(keeper.address, homeToken, amt) }; return amt; },
    withdrawIx: (a) => { if (!built || built.amount !== a) throw new Error("amount changed"); return built.ix; },
  },
  { closeFirst: true, retries: 2, baseDelayMs: 500 },
);
const monitor = new DangerMonitor(
  source,
  { sensitivity: "strict", dangerousAdminActions: DEFAULT_DANGEROUS_ADMIN_ACTIONS, insuranceDropBps: 1_000 },
  {
    onSignals: (signals) => {
      for (const s of signals) console.log(`  SIGNAL ${s.kind}: ${s.detail}`);
      pending = realKeeper.handle(signals).then((r) => {
        console.log("  keeper:", r.status, r.steps.map((s) => `${s.name}:${s.ok ? "ok" : "fail " + s.error}`).join(", "));
        for (const s of r.steps) if (s.signature) exits.push(s.signature);
      });
    },
    onBlind: (n) => console.log(`  monitor is blind (${n} failed reads)`),
  },
);
console.log("monitor:");
console.log("  baseline tick:", (await monitor.tick()).length, "signals");
console.log("  quiet tick:   ", (await monitor.tick()).length, "signals");

const pdAddr = programDataAddress(PHOENIX_PROGRAM);
const pdRaw = await reader.getAccountData(pdAddr);
const parsed = parseProgramData(pdRaw!);
console.log("  Phoenix upgrade authority (real, from the fork):", parsed.upgradeAuthority);
// Simulated venue admin change: point the upgrade authority at an attacker-controlled key.
const forged = Buffer.from(pdRaw!);
forged[12] = 1;
Buffer.from(decodeBase58(attacker.address)).copy(forged, 13);
const info = await rpc.getAccountInfo(address(pdAddr), { encoding: "base64" }).send();
await call("surfnet_setAccount", [pdAddr, { lamports: Number(info.value!.lamports), data: forged.toString("hex"), owner: String(info.value!.owner), executable: false, rentEpoch: 0 }]);
console.log("  >>> simulated admin change: upgrade authority ->", attacker.address);
const t0 = Date.now();
const raised = await monitor.tick();
await pending;
console.log(`  detected ${raised.length} signal(s), exit finished ${Date.now() - t0} ms after the change`);

// put the real Phoenix ProgramData back (the change above only simulated an admin attack)
await call("surfnet_resetAccount", [pdAddr, { includeOwnedAccounts: false }]);
const atHome = await tokenAmount(homeToken);
const left = await collateral();
const lim = await rpc.getAccountInfo(address(pdas.limits(trader)), { encoding: "base64" }).send();
const paused = Buffer.from(lim.value!.data[0], "base64")[/* Limits.paused offset */ 1 + 32 + 32 + 8 * 16 * 2 + 8 + 8 + 2 + 2 + 8 + 4 + 8 + 8 + 1 + 2 + 4 + 8 + (1 + 64 + 8) + 4];
console.log(`result: funds at home wallet = ${atHome}, vault = ${await tokenAmount(vault)}, Phoenix collateral left = ${left}, guard paused = ${paused === 1}`);
for (const sig of exits) for (const ev of await eventsOf(sig)) if (ev.type === "EscapeExit" || ev.type === "Paused") console.log("  event", ev.type, ev.type === "EscapeExit" ? `amount ${ev.amount} byKeeper ${ev.byKeeper}` : "");
const good = atHome !== null && atHome > 0n && left === 0n && paused === 1 && exits.length >= 1;
console.log(good ? "ESCAPE DEMO OK" : "ESCAPE DEMO FAILED");
if (!good) process.exitCode = 1;
process.exit(process.exitCode ?? 0);

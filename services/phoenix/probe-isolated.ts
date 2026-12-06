// Day-1 gates for isolated subaccounts (docs/14) against REAL Phoenix on the fork. Prints what Phoenix does; no fakes.
//   node probe-isolated.ts            (needs: fork up, guard deployed; uses a throwaway key named "iso")
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildSyncParentToChildIx, buildRegisterTraderIx, buildTransferCollateralIx, buildTransferCollateralChildToParentIx, createPhoenixClient, type Authority, type TraderAddress,
} from "@ellipsis-labs/rise";
import { address } from "@solana/kit";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, rpc, send, signer } from "./fork.ts";
import { allMarkets, computeBudget, exchangeKeys, guardCode, marketAccounts, midUsd, pdas, toKit, usdToTicks } from "./guardfork.ts";
import { guardedMarketOrder, initLimitsData, Side, type TxInstruction } from "../lib/ix.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";
import { ensureCaller, DEFAULT_RULES } from "./guardsetup.ts";
import { fetchTrader } from "@ellipsis-labs/rise";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SYSTEM = "11111111111111111111111111111111";
const run = (script: string, ...args: string[]) => execFileSync("node", [script, ...args], { cwd: HERE, stdio: "pipe", env: { ...process.env, NODE_OPTIONS: "--dns-result-order=ipv4first" } }).toString();

const NAME = process.env.ISO_NAME ?? "iso";
const owner = await signer(NAME);
const stranger = await signer("iso-stranger");
const pa = await signer("iso-position-authority");
const agent = await signer("iso-agent");
for (const s of [owner, stranger, pa, agent]) await airdrop(s.address, 5);
console.log("== setup: a fresh wallet with a registered, activated, funded Phoenix account ==");
for (const [s, args] of [["register.ts", [NAME]], ["activate.ts", [NAME]], ["deposit.ts", [NAME, "2000000000"]]] as const) {
  try { run(s, ...args); console.log(`  ${s}: ok`); } catch (e) { console.log(`  ${s}: ${String((e as Error).message).slice(0, 160)}`); }
}

const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const trader = async (idx: number) => (await client.pda.getTraderAddress({ authority: owner.address as Authority, traderPdaIndex: 0, subaccountIndex: idx })) as TraderAddress;
const parent = await trader(0);
const keys = await exchangeKeys();
const logAuthority = (await client.pda.getLogAuthorityAddress()) as string;
const accountClient = { fetchAccount: async (a: string) => { const r = await rpc.getAccountInfo(address(a), { encoding: "base64" }).send(); if (!r.value) throw new Error("no account"); return { data: Buffer.from(r.value.data[0], "base64") }; }, _cacheEnabled: false } as never;
const read = (a: string) => fetchTrader({ client: accountClient, address: address(a) as TraderAddress, skipCache: true } as never) as Promise<any>;
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
const name = (c: number | null) => (c === null ? "" : ` -> ${c} ${GUARD_ERRORS.find((e) => e.code === c)?.name ?? ""}`);

async function attempt(label: string, ixs: unknown[], payer = owner, extra: typeof owner[] = []) {
  try { const sig = await send(ixs as never, payer, extra); console.log(`  ${label}: OK`); return { ok: true as const, sig }; }
  catch (e: any) {
    const logs: string[] = e?.context?.logs ?? e?.cause?.context?.logs ?? [];
    const why = logs.filter((l) => /failed|rror/i.test(l)).pop() ?? String(e?.cause?.message ?? e?.message).slice(0, 200);
    console.log(`  ${label}: REFUSED${name(guardCode(e))} | ${why.slice(0, 190)}`);
    return { ok: false as const, why };
  }
}

async function openChild(idx: number, lots: bigint) {
  const child = await trader(idx);
  const reg = buildRegisterTraderIx({
    programAddress: client.pda.getProgramAddress(), logAuthorityAddress: logAuthority, globalConfigurationAddress: keys.globalConfig,
    payer: owner.address, trader: owner.address as Authority, traderAccount: child, maxPositions: 1n, traderPdaIndex: 0, traderSubaccountIndex: idx,
  } as never);
  await attempt(`register child ${idx} (max_positions=1)`, [reg]);
  const sync = buildSyncParentToChildIx({ traderWallet: owner.address, parentTraderAccount: parent, childTraderAccount: child, globalTraderIndex: keys.globalTraderIndex } as never);
  await attempt(`sync parent->child ${idx}`, [sync]);
  const xfer = buildTransferCollateralIx({ trader: owner.address as Authority, srcTraderAccount: parent, dstTraderAccount: child, perpAssetMap: keys.perpAssetMap, globalTraderIndex: keys.globalTraderIndex, activeTraderBuffer: keys.activeTraderBuffer, amount: lots } as never);
  const r = await attempt(`owner TransferCollateral parent->child ${idx} (${Number(lots) / 1e6} USD)`, [xfer]);
  if (!r.ok) throw new Error("could not fund the box");
  return child;
}
const transfer = (signerAddr: string, src: string, dst: string, amount: bigint) =>
  buildTransferCollateralIx({ trader: signerAddr as Authority, srcTraderAccount: src, dstTraderAccount: dst, perpAssetMap: keys.perpAssetMap, globalTraderIndex: keys.globalTraderIndex, activeTraderBuffer: keys.activeTraderBuffer, amount } as never);
const sweep = (signerAddr: string, child: string, to: string) =>
  buildTransferCollateralChildToParentIx({ trader: signerAddr as Authority, childTraderAccount: child, parentTraderAccount: to, perpAssetMap: keys.perpAssetMap, globalTraderIndex: keys.globalTraderIndex, activeTraderBuffer: keys.activeTraderBuffer } as never);
const delegate = async (idx: number, to: string) => client.ixs.buildDelegateTrader({ traderWallet: owner.address, traderPdaIndex: 0, traderSubaccountIndex: idx, newPositionAuthority: address(to) });

console.log("\n== G1 / G5 / G6: child, activation, rent ==");
const before = await rpc.getBalance(owner.address).send();
const child1 = await openChild(1, 50_000_000n);
const after = await rpc.getBalance(owner.address).send();
const acct = await rpc.getAccountInfo(address(child1), { encoding: "base64" }).send();
console.log(`  G6 child account: ${Buffer.from(acct.value!.data[0], "base64").length} bytes, ${acct.value!.lamports} lamports rent-exempt; wallet paid ${before.value - after.value} lamports for register+sync+transfer (incl. fees)`);
const c1 = await read(child1);
const p0 = await read(parent);
console.log(`  child decoded keys: ${Object.keys(c1).join(",")}`);
console.log(`  child: ${json({ authority: c1.authority, positionAuthority: c1.positionAuthority, maxPositions: c1.maxPositions, state: c1.state })}`.slice(0, 600));
console.log(`  parent: ${json({ positionAuthority: p0.positionAuthority, maxPositions: p0.maxPositions })}`.slice(0, 300));

await attempt("G1b delegate child -> guard PDA of the child", [await delegate(1, pdas.guard(child1))]);
const initLimits = (t: string, markets: [bigint, bigint][]): TxInstruction => ({
  programId: GUARD_PROGRAM_ID,
  accounts: [
    { pubkey: owner.address, isSigner: true, isWritable: true }, { pubkey: t, isSigner: false, isWritable: false },
    { pubkey: pdas.limits(t), isSigner: false, isWritable: true }, { pubkey: SYSTEM, isSigner: false, isWritable: false },
  ],
  data: initLimitsData({ ...DEFAULT_RULES, markets }),
});
const all = await allMarkets();
const sol = all.find((m) => m.symbol === "SOL")!;
const btc = all.find((m) => m.symbol === "BTC")!;
await attempt("init_limits on the child (SOL + BTC allowed)", [toKit(initLimits(child1, [[BigInt(sol.assetId), 2000n], [BigInt(btc.assetId), 100n]]))]);
await ensureCaller(owner, child1, agent.address, 0);

async function guarded(label: string, symbol: string, lots: bigint, t: string) {
  const m = all.find((x) => x.symbol === symbol)!;
  const mid = await midUsd(symbol);
  const ix = guardedMarketOrder(GUARD_PROGRAM_ID, t, agent.address, await marketAccounts(m, logAuthority), { side: Side.Bid, priceInTicks: usdToTicks(m, mid * 1.02), numBaseLots: lots });
  return attempt(label, [computeBudget(1_400_000), toKit(ix)], agent);
}
const g1c = await guarded("G1c guarded SOL buy on the child (guard PDA is the child's authority)", "SOL", 100n, child1);
console.log(`  G1c RESULT: ${g1c.ok ? "the guard PDA trades the child on real Phoenix" : "FAILED"}`);

console.log("\n== G4: second market on a max_positions=1 child ==");
const g4 = await guarded("second position (BTC) in the same box", "BTC", 10n, child1);
console.log(`  G4 RESULT: Phoenix ${g4.ok ? "did NOT stop a second position" : "refused the second position"}`);

console.log("\n== G2: who can move collateral ==");
await attempt("(a) a stranger signs TransferCollateral parent->child", [transfer(stranger.address, parent, child1, 1_000_000n)], stranger);
await attempt("(b) the wallet signs parent->child (owner top-up)", [transfer(owner.address, parent, child1, 1_000_000n)]);
const child2 = await openChild(2, 10_000_000n);
await attempt("delegate child 2 -> a plain keypair (stands in for any position authority)", [await delegate(2, pa.address)]);
await attempt("(c) position authority signs TransferCollateral child->parent", [transfer(pa.address, child2, parent, 1_000_000n)], pa);
await attempt("(d) position authority signs TransferCollateral parent->child", [transfer(pa.address, parent, child2, 1_000_000n)], pa);
await attempt("(e) position authority signs the dedicated sweep (ChildToParent)", [sweep(pa.address, child2, parent)], pa);
await attempt("(f) a stranger signs the dedicated sweep", [sweep(stranger.address, child2, parent)], stranger);
await attempt("(g) the wallet signs the dedicated sweep", [sweep(owner.address, child2, parent)]);
console.log("\ndone");
process.exit(0);

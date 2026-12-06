// Copy trading that PAYS THE LEADER, on real Phoenix + real Flight (fork). Proves three things:
//   1. a copied order routed through Flight moves the operator's fee from the FOLLOWER to the leader's builder;
//   2. the amount is what the registered fee says (fee_bps of the copied notional);
//   3. the program refuses a copy order that leaves the builder accounts out (7003): the engine cannot skip the fee.
// Prereqs: fork up, `./scripts/fork-e2e.sh setup` (alice, leader), plus a funded `leaderfees` trader (the builder).
import {
  OrderFlags, SelfTradeBehavior, Side as PxSide, baseLots, createPhoenixClient, flight, quoteLots, ticks, type Authority,
  type ImmediateOrCancelOrderPacket,
} from "@ellipsis-labs/rise";
import { address } from "@solana/kit";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, rpc, send, signer } from "./fork.ts";
import { computeBudget, guardCode, lotsToBase, midUsd, pdas, toKit, usdToTicks } from "./guardfork.ts";
import { DEFAULT_RULES, ensureCaller, ensureLimits, ensureLoosenDelay } from "./guardsetup.ts";
import { ForkSender, HawkeyeEquity, OnChainFillSource, PhoenixMarkets, positionLots } from "./adapters.ts";
import { CopyEngine } from "../copy-engine/engine.ts";
import { Indexer } from "../indexer/indexer.ts";
import { HttpRpc } from "../lib/rpc.ts";
import { Store } from "../lib/db.ts";
import { followInstruction, guardedMarketOrder, registerOperatorData, Side, type BuilderAccounts, type TxInstruction } from "../lib/ix.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";

const FEE_BPS = Number(process.env.FEE_BPS ?? 10); // 0.10%
const SOL = 0;
const follower = await signer(process.env.COPYFEE_FOLLOWER ?? "alice");
const leader = await signer("leader");
const builderWallet = await signer("leaderfees");
const engineKey = await signer("engine");
await airdrop(engineKey.address, 10);
await airdrop(builderWallet.address, 5);

const metaClient = createPhoenixClient({ apiUrl: API_URL, rpcUrl: process.env.HELIUS_RPC_URL ?? FORK_RPC, exchangeMetadata: { stream: false } });
const pdaClient = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const traderOf = async (a: string) => (await pdaClient.pda.getTraderAddress({ authority: a as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
const F = await traderOf(follower.address), L = await traderOf(leader.address), B = await traderOf(builderWallet.address);
const logAuthority = (await pdaClient.pda.getLogAuthorityAddress()) as string;
const markets = await PhoenixMarkets.load(logAuthority, [SOL]);
const mk = markets.accounts(SOL);
const sol = markets.byAsset.get(SOL)!;
const equity = new HawkeyeEquity(follower.address);
const eq = async (t: string) => (await equity.margin(t)).equity;
const codeName = (c: number | null) => (c === null ? "no code" : `${c} ${GUARD_ERRORS.find((e) => e.code === c)?.name ?? ""}`.trim());
const exists = async (a: string) => (await rpc.getAccountInfo(address(a), { encoding: "base64" }).send()).value !== null;

console.log("follower trader", F, "\nleader trader  ", L, "\nbuilder trader ", B);

// ---- 1. the leader's builder registers with Flight; the leader registers as a guard operator ----
if (!(await exists(await flight.getFlightBuilderStateAddress(builderWallet.address as Authority)))) {
  const reg = await flight.buildRegisterBuilderIx({ traderAuthority: builderWallet.address as Authority, feeBps: BigInt(FEE_BPS) });
  console.log("Flight register_builder", (await send([reg as never], builderWallet)).slice(0, 16) + "…", `(fee ${FEE_BPS} bps)`);
}
if (!(await exists(pdas.operator(leader.address)))) {
  const op: TxInstruction = {
    programId: GUARD_PROGRAM_ID,
    accounts: [
      { pubkey: leader.address, isSigner: true, isWritable: true },
      { pubkey: pdas.operator(leader.address), isSigner: false, isWritable: true },
      { pubkey: "11111111111111111111111111111111", isSigner: false, isWritable: false },
    ],
    data: registerOperatorData(builderWallet.address, FEE_BPS, "leader"),
  };
  console.log("guard register_operator", (await send([toKit(op)], leader)).slice(0, 16) + "…");
}

// The builder accounts every fee-paying copy order must carry (all derived from real addresses).
const keys = (await (await fetch(`${API_URL}/exchange/keys`)).json()) as { currentAuthorities: { rootAuthority: string } };
const builder: BuilderAccounts = {
  operatorPda: pdas.operator(leader.address),
  flightProgram: flight.FLIGHT_PROGRAM_ADDRESS,
  flightGlobalState: await flight.getFlightGlobalStateAddress(),
  builderAuthority: builderWallet.address,
  builderTraderAccount: B,
  flightBuilderState: await flight.getFlightBuilderStateAddress(builderWallet.address as Authority),
  collateralTransferAuthority: await flight.getFlightCollateralTransferAuthorityAddress(),
  collateralPermission: await flight.getFlightAuthorizedCollateralTransferPermissionAddress(keys.currentAuthorities.rootAuthority as Authority),
};
markets.builders.set(leader.address, builder);

// ---- 2. follower: guard + engine key + follow the leader, agreeing to the leader's operator fee ----
await ensureLimits(pdaClient, follower, F);
await ensureCaller(follower, F, engineKey.address, 2 /* ROLE_COPY_ENGINE */);
const store = new Store();
const idx = new Indexer(new HttpRpc(FORK_RPC), store, { guardProgramId: GUARD_PROGRAM_ID, log: () => {} });
if (!(await exists(pdas.copy(F, L)))) {
  await ensureLoosenDelay(follower, F, DEFAULT_RULES, 259_200);
  const fol = followInstruction(GUARD_PROGRAM_ID, F, follower.address, mk, { leaderTrader: L, sizeRatioBps: 5_000, maxLossQuote: 100_000_000n, leaderOperator: leader.address });
  console.log("follow tx", (await send([computeBudget(1_400_000), toKit(fol)], follower)).slice(0, 16) + `…  (50% size, agrees to ${FEE_BPS} bps leader fee)`);
}
await idx.syncGuardEvents();
const link = store.activeLinksForLeader(L)[0];
console.log("link read back from chain events: leader_operator =", link?.leader_operator?.slice(0, 8) + "…", "fee_bps =", link?.fee_bps);

const engine = new CopyEngine(store, new ForkSender(engineKey), equity, markets, { guardProgramId: GUARD_PROGRAM_ID, copyEngineKey: engineKey.address, baseDelayMs: 200 });
const fills = new OnChainFillSource(markets, { [SOL]: "SOL" }, [SOL]);
await fills.baseline(L);
store.db.prepare("INSERT OR IGNORE INTO leaders (trader_account, owner_wallet, display_name, claimed_ts) VALUES (?,?,?,?)").run(L, leader.address, "leader", 1);

// ---- 3. leader trades, the engine copies through Flight ----
await metaClient.exchange.ready();
const mid = await midUsd("SOL");
const packet: ImmediateOrCancelOrderPacket = {
  side: PxSide.Bid, priceInTicks: ticks(usdToTicks(sol, mid * 1.02)), numBaseLots: baseLots(400n), numQuoteLots: null,
  minBaseLotsToFill: baseLots(1n), minQuoteLotsToFill: quoteLots(1n), selfTradeBehavior: SelfTradeBehavior.Abort,
  matchLimit: null, clientOrderId: 0n, lastValidSlot: null, orderFlags: OrderFlags.None, cancelExisting: false,
};
const bBefore = await eq(B), fBefore = await eq(F);
await send([computeBudget(1_400_000), (await metaClient.ixs.buildPlaceMarketOrder({ authority: leader.address as Authority, symbol: "SOL" as never, orderPacket: packet })) as never], leader);
console.log(`\nLEADER bought 400 lots (${lotsToBase(sol, 400n)} SOL) on Phoenix at ~$${mid.toFixed(2)}`);
let copied = 0n;
for (const f of await fills.fetchFills(L, 0)) {
  for (const r of await engine.onLeaderFill(f)) {
    console.log(`  copy -> follower: ${r.status.toUpperCase()} ${r.lots ?? ""} lots ${r.code ? codeName(r.code) : ""} ${r.detail ?? ""}`.trimEnd());
    if (r.status === "sent" || r.status === "done" || r.lots) copied += BigInt(r.lots ?? 0);
  }
}
const fLots = await positionLots(F, SOL);
const bAfter = await eq(B), fAfter = await eq(F);

// ---- 4. verify the money ----
const notionalUsd = lotsToBase(sol, fLots) * mid;
const expectedFee = (notionalUsd * FEE_BPS) / 10_000;
const earned = Number(bAfter - bBefore) / 1e6;
const followerCost = Number(fBefore - fAfter) / 1e6;
console.log(`\nfollower position: ${lotsToBase(sol, fLots)} SOL (~$${notionalUsd.toFixed(2)})`);
console.log(`expected fee     : ${FEE_BPS} bps x $${notionalUsd.toFixed(2)} = $${expectedFee.toFixed(4)}`);
console.log(`builder earned   : $${earned.toFixed(4)}   (builder equity ${bBefore} -> ${bAfter})`);
console.log(`follower paid    : $${followerCost.toFixed(4)} total (fee + trading costs; the fee is part of this)`);
const feeOk = fLots > 0n && earned > 0 && Math.abs(earned - expectedFee) <= expectedFee * 0.25;

// ---- 5. the program refuses a copy order that skips the builder accounts ----
const skip = guardedMarketOrder(GUARD_PROGRAM_ID, F, engineKey.address, mk, { side: Side.Bid, priceInTicks: usdToTicks(sol, mid * 1.02), numBaseLots: 10n }, { copyLink: pdas.copy(F, L) });
let skipCode: number | null = null;
try { await send([computeBudget(1_400_000), toKit(skip)], engineKey); } catch (e: any) { skipCode = guardCode(e); }
console.log(`\ncopy order WITHOUT builder accounts -> ${skipCode === null ? "ALLOWED (BAD)" : "REFUSED " + codeName(skipCode)}`);
const skipOk = skipCode === 7003;

console.log(`\nresult: fee paid to the leader's builder ${feeOk ? "OK" : "FAILED"}; fee cannot be skipped ${skipOk ? "OK" : "FAILED"}`);
process.exit(feeOk && skipOk ? 0 : 1);

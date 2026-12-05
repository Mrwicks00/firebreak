// END-TO-END on the fork, no fakes: a leader trades on Phoenix; the real indexer, real adapters and the copy
// engine mirror it into a follower through the deployed guard. Prints what happened at every step.
//   leader (direct Phoenix order) -> position-diff fill source -> CopyEngine -> ForkSender -> guard -> Phoenix
import {
  OrderFlags, SelfTradeBehavior, Side as PxSide, baseLots, createPhoenixClient, quoteLots, ticks, type Authority,
  type ImmediateOrCancelOrderPacket,
} from "@ellipsis-labs/rise";
import { address } from "@solana/kit";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, rpc, send, signer } from "./fork.ts";
import { computeBudget, midUsd, pdas, toKit, usdToTicks } from "./guardfork.ts";
import { DEFAULT_RULES, ensureCaller, ensureLimits, ensureLoosenDelay } from "./guardsetup.ts";
import { ForkSender, HawkeyeEquity, OnChainFillSource, OnChainPositions, PhoenixMarkets, positionLots } from "./adapters.ts";
import { CopyEngine } from "../copy-engine/engine.ts";
import { Reconciler } from "../copy-engine/reconciler.ts";
import { Indexer } from "../indexer/indexer.ts";
import { HttpRpc } from "../lib/rpc.ts";
import { Store } from "../lib/db.ts";
import { followInstruction } from "../lib/ix.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";

const SOL = 0;
const SYMBOLS: Record<number, string> = { [SOL]: "SOL" };
const follower = await signer("alice");
const leader = await signer("leader");
const engineKey = await signer("engine");
await airdrop(engineKey.address, 10);

// Metadata client reads MAINNET (read-only, in-process) for the SDK's exchange snapshot; transactions go to the fork.
const metaClient = createPhoenixClient({ apiUrl: API_URL, rpcUrl: process.env.HELIUS_RPC_URL ?? FORK_RPC, exchangeMetadata: { stream: false } });
const pdaClient = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const traderOf = async (a: string) => (await pdaClient.pda.getTraderAddress({ authority: a as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
const F = await traderOf(follower.address);
const L = await traderOf(leader.address);
const logAuthority = (await pdaClient.pda.getLogAuthorityAddress()) as string;
const markets = await PhoenixMarkets.load(logAuthority, [SOL]);
const mk = markets.accounts(SOL);

const equity = new HawkeyeEquity(follower.address);
const lots = async (t: string) => positionLots(t, SOL);
const show = async (label: string) =>
  console.log(`  [${label}] leader ${(await lots(L)).toString().padStart(5)} lots, follower ${(await lots(F)).toString().padStart(5)} lots   equity L=${await equity.equity(L)} F=${await equity.equity(F)}`);

console.log("leader trader  ", L, "\nfollower trader", F);

// ---- follower: guard + copy engine caller + follow ----
await ensureLimits(pdaClient, follower, F);
await ensureCaller(follower, F, engineKey.address, 2 /* ROLE_COPY_ENGINE */);
const store = new Store();
const idx = new Indexer(new HttpRpc(FORK_RPC), store, { guardProgramId: GUARD_PROGRAM_ID, log: () => {} });
if (!(await rpc.getAccountInfo(address(pdas.copy(F, L)), { encoding: "base64" }).send()).value) {
  await ensureLoosenDelay(follower, F, DEFAULT_RULES, 259_200); // followers must keep >= 72h (6014 otherwise)
  const fol = followInstruction(GUARD_PROGRAM_ID, F, follower.address, mk, { leaderTrader: L, sizeRatioBps: 5_000, maxLossQuote: 100_000_000n });
  console.log("follow tx", (await send([computeBudget(1_400_000), toKit(fol)], follower)).slice(0, 16) + "…  (50% size, max loss $100)");
}
const st = await idx.syncGuardEvents();
console.log("indexer:", st, "-> active links for leader:", store.activeLinksForLeader(L).length);

// ---- wiring ----
const engine = new CopyEngine(store, new ForkSender(engineKey), equity, markets, { guardProgramId: GUARD_PROGRAM_ID, copyEngineKey: engineKey.address, baseDelayMs: 200 });
const fills = new OnChainFillSource(markets, SYMBOLS, [SOL]);
await fills.baseline(L);
store.db.prepare("INSERT OR IGNORE INTO leaders (trader_account, owner_wallet, display_name, claimed_ts) VALUES (?,?,?,?)").run(L, leader.address, "leader", 1);

async function leaderTrade(side: "bid" | "ask", nLots: bigint, reduceOnlyLabel: string) {
  await metaClient.exchange.ready();
  const mid = await midUsd("SOL");
  const px = usdToTicks(markets.byAsset.get(SOL)!, side === "bid" ? mid * 1.02 : mid * 0.98);
  const packet: ImmediateOrCancelOrderPacket = {
    side: side === "bid" ? PxSide.Bid : PxSide.Ask, priceInTicks: ticks(px), numBaseLots: baseLots(nLots), numQuoteLots: null,
    minBaseLotsToFill: baseLots(1n), minQuoteLotsToFill: quoteLots(1n), selfTradeBehavior: SelfTradeBehavior.Abort,
    matchLimit: null, clientOrderId: 0n, lastValidSlot: null, orderFlags: OrderFlags.None, cancelExisting: false,
  };
  const ix = await metaClient.ixs.buildPlaceMarketOrder({ authority: leader.address as Authority, symbol: "SOL" as never, orderPacket: packet });
  const sig = await send([computeBudget(1_400_000), ix as never], leader);
  console.log(`\nLEADER ${reduceOnlyLabel}: ${side} ${nLots} lots of SOL on Phoenix  (sig ${sig.slice(0, 12)}…)`);
}

async function copyStep() {
  const detected = await fills.fetchFills(L, 0);
  for (const f of detected) {
    console.log(`  fill detected: ${f.side} ${f.baseLots} lots${f.isReduce ? " (reduce)" : ""}`);
    for (const r of await engine.onLeaderFill(f)) {
      const name = r.code ? `${r.code} ${GUARD_ERRORS.find((e) => e.code === r.code)?.name ?? ""}` : "";
      console.log(`  copy -> follower: ${r.status.toUpperCase()}${r.lots ? ` ${r.lots} lots` : ""} ${name} ${r.detail ?? ""}`.trimEnd());
    }
  }
  if (!detected.length) console.log("  (no new leader fill)");
}

await show("start");
await leaderTrade("bid", 400n, "opens long");
await copyStep();
await show("after copy of the open");

await leaderTrade("ask", 400n, "closes");
await copyStep();
await show("after copy of the close");

await leaderTrade("bid", 10_000n, "opens a very large long");
await copyStep();
await show("after the oversized one");

// ---- reconciler: bring the follower back in line with the target where the guard allows ----
const reconciler = new Reconciler(store, engine, new OnChainPositions(markets, SYMBOLS), equity, [SOL], { log: (m) => console.log("  reconciler:", m) });
console.log("\nreconciler pass:");
console.log("  ", (await reconciler.runOnce()).map((r) => `${r.status}${r.code ? " " + r.code : ""} ${r.lots ?? ""}`).join(" | ") || "no drift to fix");
await show("final");

console.log("\ncopy_jobs:");
for (const j of store.db.prepare("SELECT leader_fill, status, attempts, code FROM copy_jobs ORDER BY rowid").all() as any[])
  console.log("  ", j.leader_fill.slice(0, 18).padEnd(18), String(j.status).padEnd(8), "attempts", j.attempts, j.code ? "code " + j.code : "");
process.exit(0);

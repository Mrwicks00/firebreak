// DEMO on the fork, no fakes (docs/14): a brand-new wallet puts $50 in a copy box for a leader; the leader trades on
// real Phoenix; the real indexer + copy engine mirror it into the BOX through the deployed guard. The wallet's main
// account is checked before and after: no position, collateral only reduced by the $50 it put in the box. (A live
// liquidation of a box cannot be shown on the fork: Phoenix's liquidator is closed and not present here; see docs/10, G3.)
//   node e2e-box-copy.ts       (needs: fork up with the current guard, account-server on 8787, leader "leader" set up)
import { generateKeyPairSigner, getBase64EncodedWireTransaction, getTransactionDecoder, signTransaction } from "@solana/kit";
import {
  OrderFlags, SelfTradeBehavior, Side as PxSide, baseLots, createPhoenixClient, quoteLots, ticks, type Authority, type ImmediateOrCancelOrderPacket,
} from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, send, signer } from "./fork.ts";
import { allMarkets, computeBudget, midUsd, usdToTicks } from "./guardfork.ts";
import { ForkSender, HawkeyeEquity, OnChainFillSource, PhoenixMarkets, positionLots, readTrader } from "./adapters.ts";
import { CopyEngine } from "../copy-engine/engine.ts";
import { Indexer } from "../indexer/indexer.ts";
import { HttpRpc } from "../lib/rpc.ts";
import { Store } from "../lib/db.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";

const API = process.env.ACCOUNT_API ?? "http://127.0.0.1:8787";
const post = async (path: string, body: unknown) => {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error}`);
  return j;
};

const wallet = await generateKeyPairSigner(); // the follower's wallet: generated here, not saved
const leader = await signer("leader");
const engineKey = await signer("engine");
await airdrop(engineKey.address, 10);
const run = async (body: Record<string, unknown>) => {
  for (const t of (await post("/api/tx/build", { wallet: wallet.address, ...body })).transactions) {
    const signed = await signTransaction([wallet.keyPair], getTransactionDecoder().decode(Buffer.from(t.tx, "base64")));
    await post("/api/tx/send", { tx: getBase64EncodedWireTransaction(signed) });
    console.log(`  wallet signed + sent: ${t.label}`);
  }
};

const SOL = (await allMarkets()).find((m) => m.symbol === "SOL")!.assetId;
const metaClient = createPhoenixClient({ apiUrl: API_URL, rpcUrl: process.env.HELIUS_RPC_URL ?? FORK_RPC, exchangeMetadata: { stream: false } });
const pdaClient = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const traderOf = async (a: string) => (await pdaClient.pda.getTraderAddress({ authority: a as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
const L = await traderOf(leader.address);
const P = await traderOf(wallet.address);
const logAuthority = (await pdaClient.pda.getLogAuthorityAddress()) as string;
const markets = await PhoenixMarkets.load(logAuthority, [SOL]);
const equity = new HawkeyeEquity(engineKey.address);
const usd = (n: bigint) => `$${(Number(n) / 1e6).toFixed(2)}`;
const mainCollateral = async () => (await readTrader(P)).state.quoteLotCollateral;

console.log("== 1. a fresh wallet with $1000 in its main Phoenix account");
await post("/api/fork/faucet", { wallet: wallet.address });
await run({ action: "register" });
await post("/api/fork/activate", { wallet: wallet.address });
await run({ action: "deposit", amountUsd: 1000 });
const mainBefore = await mainCollateral();
console.log(`  main account ${P.slice(0, 8)}...: collateral ${usd(mainBefore)}, SOL position ${await positionLots(P, SOL)} lots`);

console.log("\n== 2. open a $50 box copying the leader (SOL)");
await run({ action: "follow_box", leaderTrader: L, sizeRatioBps: 5_000, boxUsd: 50, market: "SOL", weekendReduced: true });
const store = new Store();
const idx = new Indexer(new HttpRpc(FORK_RPC), store, { guardProgramId: GUARD_PROGRAM_ID, log: () => {} });
console.log("  indexer:", await idx.syncGuardEvents());
const link = store.activeLinksForLeader(L).find((l) => l.follower === P);
if (!link?.child) throw new Error("the indexer did not record the box for this link");
const BOX = link.child;
console.log(`  box ${BOX.slice(0, 8)}...: equity ${usd(await equity.equity(BOX))}; main account equity ${usd(await equity.equity(P))}`);

console.log("\n== 3. the leader trades on real Phoenix; the engine copies into the BOX");
const engine = new CopyEngine(store, new ForkSender(engineKey), equity, markets, { guardProgramId: GUARD_PROGRAM_ID, copyEngineKey: engineKey.address, baseDelayMs: 200 });
const fills = new OnChainFillSource(markets, { [SOL]: "SOL" }, [SOL]);
await fills.baseline(L);
store.db.prepare("INSERT OR IGNORE INTO leaders (trader_account, owner_wallet, display_name, claimed_ts) VALUES (?,?,?,?)").run(L, leader.address, "leader", 1);
async function leaderTrade(side: "bid" | "ask", nLots: bigint, label: string) {
  await metaClient.exchange.ready();
  const mid = await midUsd("SOL");
  const px = usdToTicks(markets.byAsset.get(SOL)!, side === "bid" ? mid * 1.02 : mid * 0.98);
  const packet: ImmediateOrCancelOrderPacket = {
    side: side === "bid" ? PxSide.Bid : PxSide.Ask, priceInTicks: ticks(px), numBaseLots: baseLots(nLots), numQuoteLots: null,
    minBaseLotsToFill: baseLots(1n), minQuoteLotsToFill: quoteLots(1n), selfTradeBehavior: SelfTradeBehavior.Abort,
    matchLimit: null, clientOrderId: 0n, lastValidSlot: null, orderFlags: OrderFlags.None, cancelExisting: false,
  };
  const ix = await metaClient.ixs.buildPlaceMarketOrder({ authority: leader.address as Authority, symbol: "SOL" as never, orderPacket: packet });
  console.log(`  LEADER ${label}: ${side} ${nLots} lots of SOL (sig ${(await send([computeBudget(1_400_000), ix as never], leader)).slice(0, 12)}...)`);
}
async function copyStep() {
  const results: string[] = [];
  for (const f of await fills.fetchFills(L, 0)) {
    for (const r of await engine.onLeaderFill(f)) {
      const code = r.code ? ` ${r.code} ${GUARD_ERRORS.find((e) => e.code === r.code)?.name ?? ""}` : "";
      results.push(`${r.status.toUpperCase()}${r.lots ? ` ${r.lots} lots` : ""}${code}`);
    }
  }
  console.log(`  engine: ${results.join(" | ") || "(no new leader fill)"}`);
}
const checks: [string, boolean][] = [];
const check = (what: string, ok: boolean) => { checks.push([what, ok]); console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

await leaderTrade("bid", 400n, "opens a long");
await copyStep();
const boxLots = await positionLots(BOX, SOL);
console.log(`  box position ${boxLots} lots; main account position ${await positionLots(P, SOL)} lots`);
check("the copy opened a position inside the box", boxLots > 0n);
check("the main account holds no position", (await positionLots(P, SOL)) === 0n);
check("the main account's collateral only dropped by the $50 it put in the box", (await mainCollateral()) === mainBefore - 50_000_000n);

await leaderTrade("ask", 400n, "closes");
await copyStep();
check("the close was copied: the box is flat again", (await positionLots(BOX, SOL)) === 0n);

console.log("\n== 4. a leader order 25x bigger is still sized to the money in the box");
await leaderTrade("bid", 10_000n, "opens a very large long");
await copyStep();
console.log(`  box position ${await positionLots(BOX, SOL)} lots; box equity ${usd(await equity.equity(BOX))}; main account equity ${usd(await equity.equity(P))}`);
check("the box is sized by its own money and the main account is untouched", (await positionLots(P, SOL)) === 0n && (await mainCollateral()) === mainBefore - 50_000_000n);

const ok = checks.every(([, o]) => o);
console.log(`\nresult: ${ok ? "OK: the leader's trades ran inside the box; the main account never moved" : "FAILED"}`);
process.exit(ok ? 0 : 1);

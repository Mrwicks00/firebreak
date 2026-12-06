// REAL adapters for the copy engine, reading the fork's on-chain state with Phoenix's own SDK decoders and
// Hawkeye views (no fakes). Metadata (market addresses, tick sizes) comes from Phoenix's public API.
import {
  buildHawkeyeViewMarginIx, createPhoenixClient, decodeHawkeyeReturnData, fetchTrader, type Authority, type TraderAddress,
} from "@ellipsis-labs/rise";
import {
  address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction,
  pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Address, type KeyPairSigner,
} from "@solana/kit";
import { SendFailure, type EquityReader, type MarketResolver, type Sender } from "../copy-engine/engine.ts";
import type { PositionReader } from "../copy-engine/reconciler.ts";
import type { Fill } from "../lib/db.ts";
import type { FillSource } from "../indexer/indexer.ts";
import type { BuilderAccounts, MarketAccounts, TxInstruction } from "../lib/ix.ts";
import { triggerCooloffInstruction } from "../lib/ix.ts";
import { LIMITS_LEN, decodeLimits, type Limits } from "../lib/limits.ts";
import { TriggerError, type MarginView, type WatcherPorts } from "../cooloff/watcher.ts";
import { GUARD_PROGRAM_ID } from "./fork.ts";
import { pdas } from "./guardfork.ts";
import { API_URL, FORK_RPC, rpc, send } from "./fork.ts";
import { allMarkets, computeBudget, exchangeKeys, guardCode, marketAccounts, midUsd, toKit, usdToTicks, type MarketInfo } from "./guardfork.ts";

const accountClient = {
  fetchAccount: async (a: Address) => {
    const r = await rpc.getAccountInfo(a, { encoding: "base64" }).send();
    if (!r.value) throw new Error(`account does not exist: ${a}`);
    return { data: Buffer.from(r.value.data[0], "base64") };
  },
  _cacheEnabled: false,
} as never;

export async function readTrader(traderAccount: string) {
  return fetchTrader({ client: accountClient, address: address(traderAccount) as TraderAddress, skipCache: true } as never) as Promise<{
    state: { quoteLotCollateral: bigint };
    positions: { entries: { key: bigint | number | string; value: { baseLotPosition: bigint } }[] };
  }>;
}

/** Signed base lots in `assetId` straight from the on-chain trader account. */
export async function positionLots(traderAccount: string, assetId: number): Promise<bigint> {
  const t = await readTrader(traderAccount);
  const e = t.positions.entries.find((x) => Number(x.key) === assetId);
  return e ? BigInt(e.value.baseLotPosition) : 0n;
}

/** Phoenix metadata resolved once up front so the engine's synchronous `accounts()` can answer. */
export class PhoenixMarkets implements MarketResolver {
  byAsset = new Map<number, MarketInfo>();
  private mk = new Map<number, MarketAccounts>();
  builders = new Map<string, BuilderAccounts>();
  private logAuthority: string;
  private constructor(logAuthority: string) {
    this.logAuthority = logAuthority;
  }
  static async load(logAuthority: string, assets: number[]): Promise<PhoenixMarkets> {
    const r = new PhoenixMarkets(logAuthority);
    const all = await allMarkets();
    for (const id of assets) {
      const m = all.find((x) => x.assetId === id);
      if (!m) throw new Error(`asset ${id} not in Phoenix metadata`);
      r.byAsset.set(id, m);
      r.mk.set(id, await marketAccounts(m, logAuthority));
    }
    return r;
  }
  accounts(market: number): MarketAccounts {
    const a = this.mk.get(market);
    if (!a) throw new Error(`market ${market} not loaded`);
    return a;
  }
  builder(operatorKey: string) {
    return this.builders.get(operatorKey);
  }
}

/** Equity as the guard measures it: Hawkeye `ViewMargin.effective_collateral`, simulated against the fork. */
export class HawkeyeEquity implements EquityReader {
  private feePayer: string;
  constructor(feePayer: string) {
    this.feePayer = feePayer;
  }
  async equity(traderAccount: string): Promise<bigint> {
    return (await this.margin(traderAccount)).equity;
  }
  /** Hawkeye margin view: equity and whether Phoenix says the account is liquidatable right now. */
  async margin(traderAccount: string): Promise<{ equity: bigint; liquidatable: boolean }> {
    const keys = await exchangeKeys();
    const ix = buildHawkeyeViewMarginIx({
      phoenixProgramAddress: address("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"),
      globalConfigurationAddress: address(keys.globalConfig),
      globalTraderIndex: keys.globalTraderIndex.map((x) => address(x)),
      activeTraderBuffer: keys.activeTraderBuffer.map((x) => address(x)),
      perpAssetMap: address(keys.perpAssetMap),
      traderAccount: address(traderAccount),
    } as never);
    const { value: bh } = await rpc.getLatestBlockhash().send();
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(this.feePayer), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
      (m) => appendTransactionMessageInstructions([computeBudget(1_400_000), ix as never], m),
    );
    const wire = getBase64EncodedWireTransaction(compileTransaction(msg));
    const sim = await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" } as never).send();
    const rd = sim.value.returnData;
    if (!rd) throw new Error(`no return data from margin view: ${JSON.stringify(sim.value.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    const out = decodeHawkeyeReturnData(Buffer.from(rd.data[0], "base64")) as { kind: string; effectiveCollateralQuoteLots: bigint; isLiquidatable: boolean };
    return { equity: out.effectiveCollateralQuoteLots, liquidatable: out.isLiquidatable };
  }
}

/** Positions from the on-chain trader account; price (ticks) from Phoenix's order book mid. */
export class OnChainPositions implements PositionReader {
  private markets: PhoenixMarkets;
  private symbols: Record<number, string>;
  constructor(markets: PhoenixMarkets, symbols: Record<number, string>) {
    this.markets = markets;
    this.symbols = symbols;
  }
  async position(traderAccount: string, market: number) {
    const m = this.markets.byAsset.get(market)!;
    return { baseLots: await positionLots(traderAccount, market), price: usdToTicks(m, await midUsd(this.symbols[market])) };
  }
}

/**
 * Leader fills detected from the leader's on-chain position: each poll compares the trader account with the last
 * seen position and reports the difference as one fill (signature = newest transaction touching the account).
 * Trades between polls coalesce into one fill; the reconciler closes any remaining drift.
 * (In production the leader's fill stream comes from Phoenix's WebSocket; that stream only knows mainnet.)
 */
export class OnChainFillSource implements FillSource {
  private last = new Map<string, bigint>();
  private markets: PhoenixMarkets;
  private symbols: Record<number, string>;
  private assets: number[];
  constructor(markets: PhoenixMarkets, symbols: Record<number, string>, assets: number[]) {
    this.markets = markets;
    this.symbols = symbols;
    this.assets = assets;
  }
  /** Record the current position as the baseline so only later trades become fills. */
  async baseline(trader: string) {
    for (const a of this.assets) this.last.set(`${trader}:${a}`, await positionLots(trader, a));
  }
  async fetchFills(trader: string, _sinceSlot: number): Promise<Fill[]> {
    const out: Fill[] = [];
    const sigs = await rpc.getSignaturesForAddress(address(trader), { limit: 1 }).send();
    const sig = sigs[0]?.signature ?? "unknown";
    const slot = Number(sigs[0]?.slot ?? 0);
    for (const a of this.assets) {
      const key = `${trader}:${a}`;
      const before = this.last.get(key) ?? 0n;
      const now = await positionLots(trader, a);
      if (now === before) continue;
      this.last.set(key, now);
      const delta = now - before;
      const m = this.markets.byAsset.get(a)!;
      const reduce = before !== 0n && (before > 0n) === (delta < 0n) && (now === 0n || (now > 0n) === (before > 0n));
      out.push({
        signature: sig, idx: a, slot, ts: Math.floor(Date.now() / 1000), traderAccount: trader, market: a,
        side: delta > 0n ? "bid" : "ask", baseLots: delta > 0n ? delta : -delta,
        price: usdToTicks(m, await midUsd(this.symbols[a])), isReduce: reduce,
      });
    }
    return out;
  }
}

/** Signs with a throwaway fork key and sends to the fork. Maps program failures to the engine's SendFailure. */
export class ForkSender implements Sender {
  private signerKey: KeyPairSigner;
  constructor(signerKey: KeyPairSigner) {
    this.signerKey = signerKey;
  }
  async send(ix: TxInstruction): Promise<{ signature: string }> {
    try {
      return { signature: await send([computeBudget(1_400_000), toKit(ix)], this.signerKey) };
    } catch (e: any) {
      const code = guardCode(e);
      if (code !== null && code >= 6000 && code < 9000) throw SendFailure.fromTxError({ InstructionError: [1, { Custom: code }] });
      throw new SendFailure("network", String(e?.message ?? e).slice(0, 300));
    }
  }
}

/** Cool-off watcher ports on the fork: guard accounts found by account size, real Hawkeye margin, a real signed trigger. */
export class ForkCoolOffPorts implements WatcherPorts {
  private equity: HawkeyeEquity;
  private payer: KeyPairSigner;
  private mk: MarketAccounts;
  constructor(payer: KeyPairSigner, mk: MarketAccounts) {
    this.payer = payer;
    this.mk = mk;
    this.equity = new HawkeyeEquity(payer.address);
  }
  async watched(): Promise<string[]> {
    const r = await rpc.getProgramAccounts(address(GUARD_PROGRAM_ID), { encoding: "base64", filters: [{ dataSize: BigInt(LIMITS_LEN) }] } as never).send();
    return (r as unknown as { account: { data: [string, string] } }[]).map((a) => decodeLimits(Buffer.from(a.account.data[0], "base64")).traderAccount);
  }
  async limits(trader: string): Promise<Limits | null> {
    const r = await rpc.getAccountInfo(address(pdas.limits(trader)), { encoding: "base64" }).send();
    return r.value ? decodeLimits(Buffer.from(r.value.data[0], "base64")) : null;
  }
  margin(trader: string): Promise<MarginView> {
    return this.equity.margin(trader);
  }
  async trigger(trader: string): Promise<{ signature: string }> {
    const ix = triggerCooloffInstruction(GUARD_PROGRAM_ID, trader, this.payer.address, this.mk);
    try {
      return { signature: await send([computeBudget(1_400_000), toKit(ix)], this.payer) };
    } catch (e: any) {
      const code = guardCode(e);
      throw new TriggerError(String(e?.message ?? e).slice(0, 300), code ?? undefined);
    }
  }
  /** Clock sysvar `unix_timestamp` (i64 at byte 32): the same time the program uses. */
  async now(): Promise<bigint> {
    const r = await rpc.getAccountInfo(address("SysvarC1ock11111111111111111111111111111111"), { encoding: "base64" }).send();
    if (!r.value) throw new Error("clock sysvar unavailable");
    return Buffer.from(r.value.data[0], "base64").readBigInt64LE(32);
  }
}

export { API_URL, FORK_RPC, createPhoenixClient, type Authority };

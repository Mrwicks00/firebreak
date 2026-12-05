// Real Phoenix metadata + guard instruction plumbing for the fork. Metadata comes from Phoenix's public
// read-only API (market addresses, tick sizes); state comes from the fork's RPC.
import { AccountRole, address, type Instruction } from "@solana/kit";
import { API_URL, GUARD_PROGRAM_ID } from "./fork.ts";
import { guardPdas, type MarketAccounts, type TxInstruction } from "../lib/ix.ts";

export interface ExchangeKeys {
  globalConfig: string; perpAssetMap: string; globalTraderIndex: string[]; activeTraderBuffer: string[];
  currentAuthorities: { rootAuthority: string; riskAuthority: string };
}
export interface MarketInfo { symbol: string; assetId: number; marketPubkey: string; splinePubkey: string; tickSize: number; baseLotsDecimals: number }

export const pdas = guardPdas(GUARD_PROGRAM_ID);

const cache = new Map<string, { at: number; v: unknown }>();
/** GET with retry (the public API is behind a flaky CDN) and a short cache for static metadata. */
const get = async <T>(path: string, ttlMs = 30_000): Promise<T> => {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v as T;
  let last: unknown;
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(`${API_URL}${path}`, { signal: AbortSignal.timeout(8_000) });
      if (!r.ok && r.status < 500) throw new Error(`${path}: HTTP ${r.status}`);
      if (r.ok) {
        const v = (await r.json()) as T;
        cache.set(path, { at: Date.now(), v });
        return v;
      }
      last = new Error(`${path}: HTTP ${r.status}`);
    } catch (e) {
      last = e;
      if (String((e as Error).message).includes("HTTP 4")) throw e;
    }
    await new Promise((res) => setTimeout(res, 300 * 2 ** i));
  }
  throw last;
};
export const exchangeKeys = () => get<ExchangeKeys>("/exchange/keys");
export const allMarkets = () => get<MarketInfo[]>("/v1/view/exchange/markets", 300_000);
export async function market(symbol: string): Promise<MarketInfo> {
  const m = (await allMarkets()).find((x) => x.symbol === symbol);
  if (!m) throw new Error(`unknown market ${symbol}`);
  return m;
}

export async function marketAccounts(m: MarketInfo, logAuthority: string): Promise<MarketAccounts> {
  const k = await exchangeKeys();
  return {
    logAuthority, globalConfig: k.globalConfig, perpAssetMap: k.perpAssetMap, orderbook: m.marketPubkey,
    splineCollection: m.splinePubkey, globalTraderIndex: k.globalTraderIndex, activeTraderBuffer: k.activeTraderBuffer,
  };
}

/** USD price -> Phoenix ticks: price x 10^(6 - baseLotsDecimals) / tickSize (quote lots are 1e-6 USD). */
export const usdToTicks = (m: MarketInfo, usd: number): bigint => BigInt(Math.round((usd * 10 ** (6 - m.baseLotsDecimals)) / m.tickSize));
export const ticksToUsd = (m: MarketInfo, ticks: bigint): number => (Number(ticks) * m.tickSize) / 10 ** (6 - m.baseLotsDecimals);
export const lotsToBase = (m: MarketInfo, lots: bigint): number => Number(lots) / 10 ** m.baseLotsDecimals;

export async function midUsd(symbol: string): Promise<number> {
  return (await get<{ mid: number }>(`/v1/view/orderbook/${symbol}`, 2_000)).mid;
}

/** Convert one of my TxInstructions into a @solana/kit instruction. */
export function toKit(ix: TxInstruction): Instruction {
  return {
    programAddress: address(ix.programId),
    accounts: ix.accounts.map((a) => ({
      address: address(a.pubkey),
      role: a.isSigner ? (a.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : a.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
    })),
    data: ix.data,
  } as Instruction;
}

/** Guard error code out of a failed transaction's error object or message. */
export function guardCode(e: any): number | null {
  const m = /custom program error: 0x([0-9a-f]+)|Custom\((\d+)\)|#(\d+)/i.exec(String(e?.cause?.message ?? e?.message ?? "")) ;
  const code = m ? (m[1] ? parseInt(m[1], 16) : Number(m[2] ?? m[3])) : null;
  const ctx = e?.cause?.context?.code ?? e?.context?.code;
  return typeof ctx === "number" ? ctx : code;
}

/** ComputeBudget `SetComputeUnitLimit` (the guard's Hawkeye margin reads need far more than the 200k default). */
export function computeBudget(units: number): Instruction {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: address("ComputeBudget111111111111111111111111111111"), accounts: [], data } as Instruction;
}

// Decoder for the guard's `Limits` account (borsh, field order = programs/guard/src/state.rs) and the
// off-chain mirror of the cool-off trigger rule. The mirror is only an optimisation (don't send a
// transaction that would fail 6015): the program re-decides from Hawkeye on every call. Parity with the
// Rust rule is proven by the `cooloff` cases in test/fixtures/golden.json, which Rust generates.
import { Reader } from "./borsh.ts";
import { encodeBase58 } from "./base58.ts";

const MAX_MARKETS = 16;

export interface Limits {
  version: number;
  owner: string;
  traderAccount: string;
  allowedMarkets: bigint[];
  maxBaseLotsPerOrder: bigint[];
  maxNotionalUsd: bigint;
  maxPositionNotionalUsd: bigint;
  priceBandBps: number;
  maxLeverageX100: number;
  dailyLossBudgetQuote: bigint;
  lossWindowSecs: number;
  windowStartTs: bigint;
  windowStartEquity: bigint;
  weekendMode: number;
  weekendMaxLeverageX100: number;
  cooloffAfterLiqSecs: number;
  cooloffUntilTs: bigint;
  pending: { kind: number; value: Uint8Array; readyTs: bigint };
  loosenDelaySecs: number;
  paused: boolean;
  totalAllowed: bigint;
  totalRefused: bigint;
  pythOn: boolean;
  eventMaxLeverageX100: number;
  eventWindowCapSecs: number;
  eventUntilTs: bigint;
}

/** Decodes a Limits account's data. The buffer may be longer than the struct (rent-sized); the tail is ignored. */
export function decodeLimits(data: Uint8Array): Limits {
  const r = new Reader(data);
  const key = () => encodeBase58(r.bytes(32));
  const arr = () => Array.from({ length: MAX_MARKETS }, () => r.u64());
  return {
    version: r.u8(),
    owner: key(),
    traderAccount: key(),
    allowedMarkets: arr(),
    maxBaseLotsPerOrder: arr(),
    maxNotionalUsd: r.u64(),
    maxPositionNotionalUsd: r.u64(),
    priceBandBps: r.u16(),
    maxLeverageX100: r.u16(),
    dailyLossBudgetQuote: r.u64(),
    lossWindowSecs: r.u32(),
    windowStartTs: r.i64(),
    windowStartEquity: r.i64(),
    weekendMode: r.u8(),
    weekendMaxLeverageX100: r.u16(),
    cooloffAfterLiqSecs: r.u32(),
    cooloffUntilTs: r.i64(),
    pending: { kind: r.u8(), value: r.bytes(64), readyTs: r.i64() },
    loosenDelaySecs: r.u32(),
    paused: r.u8() !== 0,
    totalAllowed: r.u64(),
    totalRefused: r.u64(),
    pythOn: r.u8() !== 0,
    eventMaxLeverageX100: r.u16(),
    eventWindowCapSecs: r.u32(),
    eventUntilTs: r.i64(),
  };
}

/** Byte length of an encoded Limits (matches `Limits::LEN` in Rust; asserted by a test). */
export const LIMITS_LEN = 1 + 32 + 32 + 16 * 8 * 2 + 8 + 8 + 2 + 2 + 8 + 4 + 8 + 8 + 1 + 2 + 4 + 8 + (1 + 64 + 8) + 4 + 1 + 8 + 8 + 1 + 2 + 4 + 8;

export const COOLOFF_LOSS_BUDGET = 0;
export const COOLOFF_LIQUIDATABLE = 1;

export const windowExpired = (l: Limits, now: bigint): boolean => l.windowStartTs === 0n || now >= l.windowStartTs + BigInt(l.lossWindowSecs);

/** Mirror of `checks::cooloff_trigger`: `[newCooloffUntilTs, reason]` or null. */
export function cooloffTrigger(l: Limits, equity: bigint, liquidatable: boolean, now: bigint): [bigint, number] | null {
  if (l.cooloffAfterLiqSecs === 0) return null;
  let reason: number;
  if (liquidatable) reason = COOLOFF_LIQUIDATABLE;
  else if (!windowExpired(l, now) && equity < l.windowStartEquity - l.dailyLossBudgetQuote) reason = COOLOFF_LOSS_BUDGET;
  else return null;
  const next = now + BigInt(l.cooloffAfterLiqSecs);
  return [l.cooloffUntilTs > next ? l.cooloffUntilTs : next, reason];
}

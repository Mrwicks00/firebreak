// Decode a guard `Caller` account (docs/03): a key the owner allowed to trade on this account, with an optional
// per-order cap and expiry. 49 bytes, no header; the PDA is `["caller", trader, key]`.
import { encodeBase58 } from "./base58.ts";

export const CALLER_LEN = 32 + 1 + 8 + 8;
/** programs/guard/src/state.rs */
export const ROLE_NAMES: Record<number, string> = { 0: "Agent", 1: "Operator", 2: "Copy engine", 3: "Keeper", 4: "Event signer" };

export interface CallerAcct {
  key: string;
  role: number;
  /** Quote lots (1e-6 USD); 0 = no cap beyond the owner's own limits. */
  maxNotionalUsd: bigint;
  /** Chain seconds; 0 = never expires. */
  expiresTs: bigint;
}

export function decodeCaller(b: Uint8Array): CallerAcct | null {
  if (b.length < CALLER_LEN) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { key: encodeBase58(b.slice(0, 32)), role: b[32], maxNotionalUsd: v.getBigUint64(33, true), expiresTs: v.getBigInt64(41, true) };
}

// Decoder for the guard's `Exit` account (escape hatch, programs/guard/src/state.rs).
import { Reader } from "./borsh.ts";
import { encodeBase58 } from "./base58.ts";

export interface ExitAccount {
  owner: string;
  traderAccount: string;
  home: string;
  pendingHome: string;
  pendingReadyTs: bigint;
  homeDelaySecs: number;
}
export const EXIT_LEN = 32 * 4 + 8 + 4 + 1;

export function decodeExit(data: Uint8Array): ExitAccount {
  const r = new Reader(data);
  const key = () => encodeBase58(r.bytes(32));
  return { owner: key(), traderAccount: key(), home: key(), pendingHome: key(), pendingReadyTs: r.i64(), homeDelaySecs: r.u32() };
}

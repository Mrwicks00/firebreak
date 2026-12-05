// Phoenix trader accounts are PDAs of a wallet: ["trader", authority, [pda_index, subaccount_index]].
// Leaderboards show traders by PDA, so the owner wallet is recovered by proving the derivation.
import { createPublicKey, verify } from "node:crypto";
import { decodeBase58 } from "./base58.ts";
import { PHOENIX_PROGRAM } from "./ix.ts";
import { findProgramAddress, seed } from "./pda.ts";

export function phoenixTraderAccount(authority: string, pdaIndex = 0, subaccountIndex = 0): string {
  return findProgramAddress([seed("trader"), decodeBase58(authority), Uint8Array.of(pdaIndex, subaccountIndex)], PHOENIX_PROGRAM).address;
}

/** Which (pda_index, subaccount) of `wallet` is `traderAccount`, searching the usual small range. */
export function matchTraderAccount(wallet: string, traderAccount: string, maxIndex = 4): { pdaIndex: number; subaccount: number } | null {
  for (let p = 0; p < maxIndex; p++) for (let s = 0; s < maxIndex; s++) if (phoenixTraderAccount(wallet, p, s) === traderAccount) return { pdaIndex: p, subaccount: s };
  return null;
}

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** Verify an ed25519 signature (as wallets produce for signMessage) of `message` by the base58 `wallet`. */
export function verifyWalletSignature(wallet: string, message: string, signature: Uint8Array): boolean {
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(decodeBase58(wallet))]), format: "der", type: "spki" });
    return verify(null, Buffer.from(message), key, Buffer.from(signature));
  } catch {
    return false;
  }
}

export const claimMessage = (traderAccount: string, displayName: string, nonce: string) =>
  `Firebreak leader claim\ntrader: ${traderAccount}\nname: ${displayName}\nnonce: ${nonce}`;

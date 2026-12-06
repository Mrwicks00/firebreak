// Decode a guard `CopyLink` account (docs/03): base fields, plus the isolated-box extension when the link was made by
// `follow_isolated` (the account is then longer). Links made by `follow` have no extension and read as before.
import { encodeBase58 } from "./base58.ts";

export const COPY_LINK_LEN = 32 + 32 + 2 + 8 + 8 + 1 + 32 + 2; // 117
export const COPY_LINK_EXT_LEN = 32 + 1 + 1 + 8 + 8 + 8; // 58

export interface CopyLinkBox {
  childTrader: string;
  childSubaccountIndex: number;
  /** Quote lots (1e-6 USD) the owner put in the box, applied top-ups included. */
  fundedQuote: bigint;
  /** A top-up still waiting out the owner's loosen delay (0 = none) and when it can apply (chain clock). */
  pendingTopUp: bigint;
  topUpReadyTs: number;
}
export interface CopyLinkView {
  follower: string;
  leader: string;
  sizeRatioBps: number;
  maxLossQuote: bigint;
  startEquity: bigint;
  active: boolean;
  feeBps: number;
  box: CopyLinkBox | null;
}

export function decodeCopyLink(b: Uint8Array): CopyLinkView | null {
  if (b.length < COPY_LINK_LEN) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const link: CopyLinkView = {
    follower: encodeBase58(b.slice(0, 32)),
    leader: encodeBase58(b.slice(32, 64)),
    sizeRatioBps: v.getUint16(64, true),
    maxLossQuote: v.getBigUint64(66, true),
    startEquity: v.getBigInt64(74, true),
    active: b[82] === 1,
    feeBps: v.getUint16(115, true),
    box: null,
  };
  if (b.length >= COPY_LINK_LEN + COPY_LINK_EXT_LEN) {
    const o = COPY_LINK_LEN;
    if (b[o + 33] === 1) {
      link.box = {
        childTrader: encodeBase58(b.slice(o, o + 32)),
        childSubaccountIndex: b[o + 32],
        fundedQuote: v.getBigUint64(o + 34, true),
        pendingTopUp: v.getBigUint64(o + 42, true),
        topUpReadyTs: Number(v.getBigInt64(o + 50, true)),
      };
    }
  }
  return link;
}

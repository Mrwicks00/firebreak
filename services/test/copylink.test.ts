import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeCopyLink, COPY_LINK_LEN, COPY_LINK_EXT_LEN } from "../lib/copylink.ts";
import { followIsolatedInstruction, queueTopUpInstruction, unfollowIsolatedInstruction, applyTopUpInstruction, IX } from "../lib/ix.ts";

const key = (n: number) => { const b = new Uint8Array(32); b.fill(n); return b; };

test("a plain follow link has no box; an isolated one decodes its box fields", () => {
  const base = new Uint8Array(COPY_LINK_LEN);
  base.set(key(1), 0); base.set(key(2), 32);
  const v = new DataView(base.buffer);
  v.setUint16(64, 5_000, true); v.setBigUint64(66, 30_000_000n, true); v.setBigInt64(74, 50_000_000n, true); base[82] = 1; v.setUint16(115, 10, true);
  const plain = decodeCopyLink(base)!;
  assert.equal(plain.box, null);
  assert.deepEqual([plain.sizeRatioBps, plain.maxLossQuote, plain.active, plain.feeBps], [5_000, 30_000_000n, true, 10]);

  const full = new Uint8Array(COPY_LINK_LEN + COPY_LINK_EXT_LEN);
  full.set(base, 0);
  const o = COPY_LINK_LEN;
  full.set(key(9), o); full[o + 32] = 3; full[o + 33] = 1;
  const fv = new DataView(full.buffer);
  fv.setBigUint64(o + 34, 50_000_000n, true); fv.setBigUint64(o + 42, 10_000_000n, true); fv.setBigInt64(o + 50, 1_800_000_000n, true);
  const iso = decodeCopyLink(full)!;
  assert.equal(iso.box?.childSubaccountIndex, 3);
  assert.deepEqual([iso.box?.fundedQuote, iso.box?.pendingTopUp, iso.box?.topUpReadyTs], [50_000_000n, 10_000_000n, 1_800_000_000]);
  assert.equal(decodeCopyLink(new Uint8Array(10)), null);
});

test("box instructions carry tags 28-31 and the Rust account order", () => {
  const P = "11111111111111111111111111111112";
  const mk = { logAuthority: P, globalConfig: P, perpAssetMap: P, orderbook: P, splineCollection: P, globalTraderIndex: [P], activeTraderBuffer: [P] };
  const owner = "Fh7hw4kP2H8g3m4mGZVyPfQVhR9eE9nDq9y3P3h1ZVv8", child = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj", parent = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const f = followIsolatedInstruction(P, child, parent, owner, mk, { leaderTrader: parent, sizeRatioBps: 100, maxLossQuote: 1n });
  assert.equal(f.data[0], IX.FOLLOW_ISOLATED);
  assert.equal(f.accounts.at(-1)!.pubkey, parent, "the parent is the last account (no operator)");
  assert.equal(f.accounts[9].pubkey, owner);
  assert.equal(queueTopUpInstruction(P, owner, child, parent, parent, 5n).data[0], 29);
  assert.equal(applyTopUpInstruction(P, parent, parent).data[0], 30);
  assert.equal(unfollowIsolatedInstruction(P, owner, child, parent, parent).data[0], 31);
});

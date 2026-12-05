import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeBase58 } from "../lib/base58.ts";
import { IX, followInstruction, guardPdas, type MarketAccounts } from "../lib/ix.ts";
import { GUARD } from "./helpers.ts";

const k = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const mk: MarketAccounts = {
  logAuthority: k(20), globalConfig: k(21), perpAssetMap: k(22), orderbook: k(23), splineCollection: k(24),
  globalTraderIndex: [k(25)], activeTraderBuffer: [k(26)],
};

test("follow uses the order-path layout with a writable signing owner, then copy link, system program and operator PDA", () => {
  const p = guardPdas(GUARD);
  const ix = followInstruction(GUARD, k(1), k(2), mk, { leaderTrader: k(3), sizeRatioBps: 5_000, maxLossQuote: 100n, leaderOperator: k(4) });
  assert.equal(ix.data[0], IX.FOLLOW);
  assert.deepEqual([ix.accounts[9].pubkey, ix.accounts[9].isSigner, ix.accounts[9].isWritable], [k(2), true, true]);
  const tail = ix.accounts.slice(-3);
  assert.deepEqual(tail.map((a) => a.pubkey), [p.copy(k(1), k(3)), "11111111111111111111111111111111", p.operator(k(4))]);
  assert.equal(tail[0].isWritable, true);
  const noFee = followInstruction(GUARD, k(1), k(2), mk, { leaderTrader: k(3), sizeRatioBps: 5_000, maxLossQuote: 100n });
  assert.equal(noFee.accounts.length, ix.accounts.length - 1, "no operator PDA without a leader fee");
});

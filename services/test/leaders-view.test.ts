import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../lib/db.ts";
import { buildLeaderCards, kindOf, type LeaderMarketMeta } from "../leaderboard/view.ts";

const DAY = 86_400, NOW = 100 * DAY;
const markets = new Map<number, LeaderMarketMeta>([
  [0, { symbol: "SOL", assetClass: "crypto", logo: "sol.svg" }],
  [7, { symbol: "NVDA", assetClass: "equities", logo: "nv.svg" }],
  [9, { symbol: "GOLD", assetClass: "commodities" }],
]);
const fill = (s: Store, trader: string, i: number, market: number, ts: number, pnl: string | null = null) =>
  s.addFill({ signature: `s${trader}${i}`, idx: 0, slot: i, ts, traderAccount: trader, market, side: "bid", baseLots: 1n, price: 1n, realizedPnl: pnl === null ? undefined : BigInt(pnl), liquidation: false } as never);

test("kind comes from Phoenix's asset class, never a symbol list", () => {
  assert.equal(kindOf([0], markets), "Crypto");
  assert.equal(kindOf([7], markets), "Stocks");
  assert.equal(kindOf([0, 7], markets), "Mixed");
  assert.equal(kindOf([9], markets), "Other");
  assert.equal(kindOf([], markets), "New");
  assert.equal(kindOf([123], markets), "Other", "unknown market is not guessed");
});

test("a leader with no history is listed honestly: no return, no risk dots, a reason", () => {
  const s = new Store();
  s.db.prepare("INSERT INTO leaders (trader_account, owner_wallet, display_name, claimed_ts) VALUES (?,?,?,?)").run("L1", "W1", "Newcomer", 1);
  const [c] = buildLeaderCards(s, markets, NOW);
  assert.deepEqual([c.name, c.kind, c.return30Pct, c.drawdown30Pct, c.riskDots, c.ranked], ["Newcomer", "New", null, null, null, false]);
  assert.match(c.note!, /fewer than 20 trades/);
  assert.deepEqual(c.curve, []);
});

test("followers, fee, markets, curve and drawdown come from real rows", () => {
  const s = new Store();
  for (let i = 0; i < 3; i++) fill(s, "L2", i, i === 2 ? 7 : 0, NOW - 5 * DAY + i);
  for (const [i, e] of [100_000_000, 120_000_000, 90_000_000, 95_000_000].entries()) s.addEquity("L2", NOW - (4 - i) * DAY, BigInt(e));
  s.db.prepare("INSERT INTO copy_links (follower, leader, size_ratio_bps, max_loss, start_equity, leader_operator, fee_bps, active, opened_ts) VALUES ('F1','L2',5000,'1','1','op',10,1,5)").run();
  s.db.prepare("INSERT INTO copy_links (follower, leader, size_ratio_bps, max_loss, start_equity, leader_operator, fee_bps, active, opened_ts) VALUES ('F2','L2',5000,'1','1','op',10,0,5)").run();
  const [c] = buildLeaderCards(s, markets, NOW);
  assert.equal(c.followers, 1, "a closed link is not a follower");
  assert.equal(c.feeBps, 10);
  assert.equal(c.operator, "op", "a follower needs the operator key to agree to the fee");
  assert.deepEqual(c.markets.map((m) => m.symbol), ["SOL", "NVDA"]);
  assert.equal(c.kind, "Mixed");
  assert.deepEqual(c.curve, [100, 120, 90, 95]);
  assert.equal(c.drawdown30Pct, 25, "peak 120 -> trough 90");
  assert.equal(c.trades, 3);
  assert.ok(c.riskDots! >= 1 && c.riskDots! <= 5);
  assert.equal(c.return30Pct, null, "no realized P&L on these fills, so no invented return");
});

test("a zero fee is shown as no fee, and fills with P&L give a real return", () => {
  const s = new Store();
  s.db.prepare("INSERT INTO leaders (trader_account, owner_wallet, display_name, fee_bps, claimed_ts) VALUES ('L3','W3','Zed',0,1)").run();
  s.addEquity("L3", NOW - 10 * DAY, 100_000_000n);
  fill(s, "L3", 1, 0, NOW - DAY, "10000000");
  const [c] = buildLeaderCards(s, markets, NOW);
  assert.equal(c.feeBps, null);
  assert.equal(c.return30Pct, 10);
});

test("an unset operator key is not an operator", () => {
  const s = new Store();
  s.db.prepare("INSERT INTO copy_links (follower, leader, size_ratio_bps, max_loss, start_equity, leader_operator, fee_bps, active, opened_ts) VALUES ('F1','L9',5000,'1','1','11111111111111111111111111111111',0,1,5)").run();
  const [c] = buildLeaderCards(s, markets, NOW);
  assert.deepEqual([c.operator, c.feeBps], [null, null]);
});

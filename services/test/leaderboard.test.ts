import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Store, type Fill } from "../lib/db.ts";
import { encodeBase58 } from "../lib/base58.ts";
import { claimMessage, matchTraderAccount, phoenixTraderAccount, verifyWalletSignature } from "../lib/wallets.ts";
import { computeStats, isWeekend } from "../leaderboard/stats.ts";
import { MIN_TRADES, leaderboard, riskScore } from "../leaderboard/rank.ts";
import { ApiError, claimLeader, createApi } from "../leaderboard/api.ts";
import { golden } from "./helpers.ts";

const DAY = 86_400;
const NOW = 1_800_000_000; // a Friday 2027-01-15 08:00 UTC
const T1 = encodeBase58(new Uint8Array(32).fill(51));
const T2 = encodeBase58(new Uint8Array(32).fill(52));

let n = 0;
function addFill(store: Store, trader: string, daysAgo: number, over: Partial<Fill> = {}) {
  store.addFill({ signature: `f${n++}`, idx: 0, slot: n, ts: NOW - Math.floor(daysAgo * DAY), traderAccount: trader, market: 0, side: "bid", baseLots: 1n, price: 100_000n, ...over });
}
function track(store: Store, trader: string) {
  store.db.prepare("INSERT OR IGNORE INTO leaders (trader_account, owner_wallet, display_name, claimed_ts) VALUES (?,?,?,?)").run(trader, "w", trader.slice(0, 4), 1);
}
/** 30 fills over 60 days, every other one a closing fill with `pnl`. */
function history(store: Store, trader: string, pnl: bigint, over: Partial<Fill> = {}) {
  for (let i = 0; i < 30; i++) addFill(store, trader, 60 - i * 2, i % 2 ? { realizedPnl: pnl, ...over } : { ...over });
  store.addEquity(trader, NOW - 61 * DAY, 1_000_000n);
}

test("PDA -> wallet mapping matches Phoenix's derivation", () => {
  const wallet = encodeBase58(new Uint8Array(32).fill(1));
  assert.equal(phoenixTraderAccount(wallet, 0, 0), golden.pdas.phoenix_trader_0_0);
  assert.equal(phoenixTraderAccount(wallet, 1, 3), golden.pdas.phoenix_trader_1_3);
  assert.deepEqual(matchTraderAccount(wallet, golden.pdas.phoenix_trader_1_3), { pdaIndex: 1, subaccount: 3 });
  assert.equal(matchTraderAccount(wallet, T1), null);
});

test("stats: pnl, return, drawdown, win rate, leverage, liquidations, weekend share", () => {
  const store = new Store();
  history(store, T1, 10_000n, { leverageX100: 500 });
  addFill(store, T1, 5, { realizedPnl: -5_000n, liquidation: true, leverageX100: 2000 });
  store.addEquity(T1, NOW - 20 * DAY, 1_200_000n);
  store.addEquity(T1, NOW - 10 * DAY, 900_000n);
  store.addEquity(T1, NOW - 1 * DAY, 1_100_000n);
  const s = computeStats(store, T1, NOW, 90);
  assert.equal(s.trades, 31);
  assert.equal(s.pnl, 15n * 10_000n - 5_000n);
  assert.equal(s.winRateBps, Math.floor((15 * 10_000) / 16));
  assert.equal(s.liquidations, 1);
  assert.equal(s.secondsSinceLastLiquidation, 5 * DAY);
  assert.equal(s.maxDrawdownBps, 2500, "1.2M -> 0.9M is a 25% drawdown");
  assert.equal(s.returnBps, Math.floor((145_000 * 10_000) / 1_000_000), "return on the equity at the start of the window");
  assert.equal(s.avgLeverageX100, Math.round((30 * 500 + 2000) / 31));
  assert.deepEqual(s.markets, [0]);
  assert.ok(s.weekendShareBps >= 0 && s.weekendShareBps <= 10_000);
  assert.equal(isWeekend(1_800_000_000 + 1 * DAY), true, "Saturday");
  assert.equal(isWeekend(1_800_000_000), false, "Friday");
});

test("stats on an empty account are nulls and zeros, not crashes", () => {
  const s = computeStats(new Store(), T1, NOW, 30);
  assert.equal(s.trades, 0);
  assert.equal(s.pnl, null);
  assert.equal(s.returnBps, null);
  assert.equal(s.winRateBps, null);
  assert.equal(s.secondsSinceLastLiquidation, null);
});

test("follower pnl compares follower equity with the equity snapshotted at follow time", () => {
  const store = new Store();
  history(store, T1, 100n);
  store.db.prepare("INSERT INTO copy_links (follower, leader, size_ratio_bps, max_loss, start_equity, leader_operator, fee_bps, active, opened_ts) VALUES (?,?,?,?,?,?,?,1,1)").run(T2, T1, 10_000, "1", "5000", "1".repeat(32), 0);
  store.addEquity(T2, NOW - DAY, 5_700n);
  const s = computeStats(store, T1, NOW, 30);
  assert.equal(s.followers, 1);
  assert.equal(s.followerPnl, 700n);
});

test("ranking excludes thin or young records and says why", () => {
  const store = new Store();
  track(store, T1);
  for (let i = 0; i < MIN_TRADES - 1; i++) addFill(store, T1, 40 - i, { realizedPnl: 1n });
  store.addEquity(T1, NOW - 50 * DAY, 1_000n);
  let lb = leaderboard(store, NOW);
  assert.equal(lb[0].eligible, false);
  assert.match(lb[0].excludedReason!, /fewer than 20 trades/);

  const young = new Store();
  track(young, T2);
  for (let i = 0; i < 30; i++) addFill(young, T2, 10 - i / 4, { realizedPnl: 1n });
  young.addEquity(T2, NOW - 11 * DAY, 1_000n);
  lb = leaderboard(young, NOW);
  assert.match(lb[0].excludedReason!, /less than 14 days/);
});

test("ranking orders by risk-adjusted return and penalises liquidations and leverage", () => {
  const store = new Store();
  track(store, T1);
  track(store, T2);
  history(store, T1, 20_000n, { leverageX100: 300 }); // +30% return, calm
  history(store, T2, 30_000n, { leverageX100: 2500 }); // +45% return but 25x average and liquidated
  addFill(store, T2, 3, { liquidation: true, realizedPnl: 0n });
  addFill(store, T2, 2, { liquidation: true, realizedPnl: 0n });
  const lb = leaderboard(store, NOW);
  assert.equal(lb.length, 2);
  assert.equal(lb[0].trader, T1, "the calmer record outranks the higher raw return");
  assert.ok(lb[1].riskScore > lb[0].riskScore);
  assert.ok(lb[1].stats90.returnBps! > lb[0].stats90.returnBps!, "raw return is still shown alongside the risk score");
  assert.equal(riskScore(lb[0].stats90), 0);
});

test("wallet-link flags move a leader out of the ranked list as unverified", () => {
  const store = new Store();
  track(store, T1);
  history(store, T1, 5_000n);
  store.db.prepare("INSERT INTO wallet_flags (trader_account, reason, ts) VALUES (?,?,?)").run(T1, "same funding source on both sides", 1);
  const lb = leaderboard(store, NOW);
  assert.equal(lb[0].unverified, "same funding source on both sides");
});

// ---- claim ----
function wallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { address: encodeBase58(new Uint8Array(raw)), sign: (m: string) => sign(null, Buffer.from(m), privateKey).toString("base64"), privateKey };
}
function claim(w: ReturnType<typeof wallet>, over: Record<string, unknown> = {}) {
  const trader = phoenixTraderAccount(w.address);
  const base = { ownerWallet: w.address, traderAccount: trader, displayName: "Ada", nonce: String(NOW), feeBps: 10, builderCode: "BuiLdEr" };
  const r = { ...base, ...over } as typeof base;
  return { ...r, signature: w.sign(claimMessage(r.traderAccount, r.displayName, r.nonce)) };
}

test("wallet signatures verify and tampering fails", () => {
  const w = wallet();
  const sig = Buffer.from(w.sign("hello"), "base64");
  assert.equal(verifyWalletSignature(w.address, "hello", sig), true);
  assert.equal(verifyWalletSignature(w.address, "hellp", sig), false);
  assert.equal(verifyWalletSignature(wallet().address, "hello", sig), false);
  assert.equal(verifyWalletSignature("not-base58!", "hello", sig), false);
});

test("a leader claims a profile by signing with the trader wallet", () => {
  const store = new Store();
  const w = wallet();
  const out = claimLeader(store, claim(w), NOW);
  assert.equal(out.displayName, "Ada");
  const row = store.db.prepare("SELECT owner_wallet, fee_bps FROM leaders").get() as { owner_wallet: string; fee_bps: number };
  assert.deepEqual({ ...row }, { owner_wallet: w.address, fee_bps: 10 });
});

test("claims are refused for: wrong wallet, bad signature, stale nonce, steal attempts, bad fees", () => {
  const store = new Store();
  const w = wallet();
  const other = wallet();
  const status = (fn: () => unknown) => { try { fn(); return 200; } catch (e) { return (e as ApiError).status; } };
  assert.equal(status(() => claimLeader(store, claim(w, { traderAccount: phoenixTraderAccount(other.address) }), NOW)), 400, "trader is not this wallet's");
  const tampered = { ...claim(w), displayName: "Eve" };
  assert.equal(status(() => claimLeader(store, tampered, NOW)), 401);
  assert.equal(status(() => claimLeader(store, claim(w, { nonce: String(NOW - 3600) }), NOW)), 400, "replay of an old signature");
  assert.equal(status(() => claimLeader(store, claim(w, { feeBps: 101 }), NOW)), 400);
  assert.equal(status(() => claimLeader(store, claim(w, { feeBps: 5, builderCode: undefined }), NOW)), 400);
  assert.equal(status(() => claimLeader(store, claim(w, { displayName: "x" }), NOW)), 400);
  assert.equal(status(() => claimLeader(store, claim(w), NOW)), 200);
  // somebody else's wallet cannot take over the profile even with a valid claim for the same account
  store.db.prepare("UPDATE leaders SET owner_wallet = ?").run(other.address);
  assert.equal(status(() => claimLeader(store, claim(w, { displayName: "Ada2" }), NOW)), 409);
});

// ---- HTTP ----
async function withApi(store: Store, fn: (base: string) => Promise<void>) {
  const server = createApi(store, { now: () => NOW });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("HTTP API: health, ranked leaders, one leader, jobs and event feed, claim, errors", async () => {
  const store = new Store();
  track(store, T1);
  history(store, T1, 5_000n);
  store.db.prepare("INSERT INTO copy_jobs (leader_fill, follower, status, attempts, code, updated_ts) VALUES ('x:0', ?, 'refused', 1, 7001, 9)").run(T2);
  store.addGuardEvent("sigX", 0, 1, NOW, { type: "Paused", trader: T2, paused: true, ts: BigInt(NOW) });
  await withApi(store, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true });
    const lb = (await (await fetch(`${base}/leaders`)).json()) as { leaders: { trader: string; eligible: boolean; stats90: { pnl: string } }[] };
    assert.equal(lb.leaders[0].trader, T1);
    assert.equal(lb.leaders[0].eligible, true);
    assert.equal(typeof lb.leaders[0].stats90.pnl, "string", "bigints are serialised as strings");
    assert.equal((await fetch(`${base}/leaders/${T1}`)).status, 200);
    assert.equal((await fetch(`${base}/leaders/nobody`)).status, 404);
    const jobs = (await (await fetch(`${base}/followers/${T2}/jobs`)).json()) as { jobs: { code: number }[] };
    assert.equal(jobs.jobs[0].code, 7001);
    const evs = (await (await fetch(`${base}/traders/${T2}/events`)).json()) as { events: { type: string; body: { paused: boolean } }[] };
    assert.equal(evs.events[0].type, "Paused");
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    const w = wallet();
    const ok = await fetch(`${base}/leaders/claim`, { method: "POST", body: JSON.stringify(claim(w)) });
    assert.equal(ok.status, 200);
    const bad = await fetch(`${base}/leaders/claim`, { method: "POST", body: JSON.stringify({ ...claim(w), signature: Buffer.alloc(64).toString("base64") }) });
    assert.equal(bad.status, 401);
    assert.equal((await fetch(`${base}/leaders/claim`, { method: "POST", body: "{not json" })).status, 400);
    assert.equal((await fetch(`${base}/leaders/claim`, { method: "POST", body: "x".repeat(20_000) })).status, 413);
  });
});

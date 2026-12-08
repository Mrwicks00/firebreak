import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fromHex } from "../lib/base58.ts";
import { decodeLimits } from "../lib/limits.ts";
import { Store } from "../lib/db.ts";
import { createAccountServer, followingOf, type AccountPorts } from "../account/api.ts";

const g = JSON.parse(readFileSync(new URL("./fixtures/golden.json", import.meta.url), "utf8"));
const limits = decodeLimits(fromHex(g.cooloff[0].limits));

function ports(over: Partial<AccountPorts> = {}): AccountPorts {
  return {
    traders: async () => [{ trader: limits.traderAccount, owner: limits.owner }],
    limits: async (t) => (t === limits.traderAccount ? limits : null),
    exit: async () => null,
    margin: async () => ({ equity: 99_000n, liquidatable: false }),
    markets: async () => new Map(),
    now: () => limits.windowStartTs + 5n,
    sync: async () => {},
    leaders: async () => [],
    ...over,
  };
}
async function withServer<T>(p: AccountPorts, fn: (base: string) => Promise<T>): Promise<T> {
  const srv = createAccountServer(p, new Store(), { syncEveryMs: 0 });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
  } finally {
    srv.close();
  }
}

test("serves a view for a guarded account, 404 for an unknown one, 400 for junk", async () => {
  await withServer(ports(), async (base) => {
    const ok = await fetch(`${base}/api/account/${limits.traderAccount}`);
    assert.equal(ok.status, 200);
    const v = await ok.json();
    assert.equal(v.trader, limits.traderAccount);
    assert.equal(v.equityUsd, 0.099);
    assert.equal((await fetch(`${base}/api/account/11111111111111111111111111111111`)).status, 404);
    assert.equal((await fetch(`${base}/api/account/not-an-address`)).status, 400);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/account/${limits.traderAccount}`, { method: "POST" })).status, 405);
  });
});

test("a failed venue read still shows the owner's limits, just without equity", async () => {
  await withServer(ports({ margin: async () => { throw new Error("hawkeye down"); } }), async (base) => {
    const v = await (await fetch(`${base}/api/account/${limits.traderAccount}`)).json();
    assert.equal(v.equityUsd, null);
    assert.ok(v.limits.length > 0);
  });
});

test("a chain failure is a 502 that never echoes the RPC url or its key", async () => {
  const err = console.error;
  console.error = () => {};
  try {
    await withServer(ports({ limits: async () => { throw new Error("fetch https://rpc.example/?api-key=SECRET123 failed"); } }), async (base) => {
      const r = await fetch(`${base}/api/account/${limits.traderAccount}`);
      assert.equal(r.status, 502);
      assert.ok(!(await r.text()).includes("SECRET123"));
    });
  } finally {
    console.error = err;
  }
});

test("CORS: loopback origins are echoed, other sites get nothing", async () => {
  await withServer(ports(), async (base) => {
    const get = (origin: string) => fetch(`${base}/api/accounts`, { headers: { origin } }).then((r) => r.headers.get("access-control-allow-origin"));
    assert.equal(await get("http://localhost:3000"), "http://localhost:3000");
    assert.equal(await get("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
    assert.equal(await get("https://evil.example"), null);
    assert.equal(await get("http://localhost.evil.example:3000"), null);
  });
});

test("GET /api/leaders serves the cards; claim rejects junk and bad signatures", async () => {
  await withServer(ports({ leaders: async () => [{ trader: "T" } as never] }), async (base) => {
    assert.deepEqual(await (await fetch(`${base}/api/leaders`)).json(), [{ trader: "T" }]);
    const post = (body: string) => fetch(`${base}/api/leaders/claim`, { method: "POST", body, headers: { "content-type": "application/json" } });
    assert.equal((await post("{not json")).status, 400);
    const bad = await post(JSON.stringify({ ownerWallet: limits.owner, traderAccount: limits.traderAccount, displayName: "X", nonce: String(Math.floor(Date.now() / 1000)), signature: "AAAA" }));
    assert.ok([400, 401].includes(bad.status), "a wallet that does not own the trader account, or a bad signature, is refused");
    assert.equal((await post("x".repeat(20_000))).status, 413);
  });
});

// ---- wallet transaction routes ----
import { parseBuildRequest, type TxPorts } from "../account/api.ts";
const W = limits.owner; // any valid base58 address
const L = limits.traderAccount;

function txPorts(over: Partial<TxPorts> = {}): TxPorts {
  return {
    status: async (wallet) => ({ wallet, trader: L, registered: true, collateralUsd: 5, guard: false, engineAllowed: false, solLamports: 1 }),
    faucet: async () => {}, activate: async () => {},
    build: async () => [{ label: "x", tx: "AAAA" }],
    send: async () => ({ signature: "sig" }),
    ...over,
  };
}

test("build requests: shape is checked, junk is a 400 before anything is built", () => {
  const ok = { action: "follow", wallet: W, leaderTrader: L, sizeRatioBps: 5000, maxLossUsd: 50, markets: ["SOL"], weekendReduced: true };
  assert.equal(parseBuildRequest(ok).action, "follow");
  for (const a of ["pause", "resume", "revoke"]) assert.equal(parseBuildRequest({ action: a, wallet: W }).action, a);
  assert.deepEqual((parseBuildRequest({ action: "revoke", wallet: W, unfollow: [W] }) as { unfollow: string[] }).unfollow, [W]);
  assert.throws(() => parseBuildRequest({ action: "revoke", wallet: W, unfollow: ["x"] }), /unfollow/);
  assert.throws(() => parseBuildRequest({ action: "revoke" }), /wallet/);
  for (const bad of [
    null, "x", { action: "nope", wallet: W }, { action: "register", wallet: "not base58!" }, { action: "register" },
    { action: "deposit", wallet: W, amountUsd: -1 }, { action: "deposit", wallet: W, amountUsd: 1e9 }, { action: "deposit", wallet: W, amountUsd: "5" },
    { ...ok, sizeRatioBps: 5 }, { ...ok, sizeRatioBps: 1.5 }, { ...ok, maxLossUsd: 0 }, { ...ok, markets: [] }, { ...ok, markets: ["../etc"] },
    { ...ok, markets: Array(17).fill("SOL") }, { ...ok, leaderTrader: "short" }, { ...ok, leaderOperator: "bad op" },
  ]) assert.throws(() => parseBuildRequest(bad), /./, JSON.stringify(bad));
});

test("tx routes are absent without wallet support, and strict with it", async () => {
  await withServer(ports(), async (base) => {
    assert.equal((await fetch(`${base}/api/wallet/${W}`)).status, 404);
    assert.equal((await fetch(`${base}/api/tx/build`, { method: "POST", body: "{}" })).status, 404);
  });
  const calls: string[] = [];
  await withServer(ports({ tx: txPorts({ send: async (t) => { calls.push(t); return { signature: "sig" }; } }) }), async (base) => {
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", body: JSON.stringify(body) });
    assert.equal((await fetch(`${base}/api/wallet/${W}`)).status, 200);
    assert.equal((await fetch(`${base}/api/wallet/bad!`)).status, 400);
    assert.equal((await post("/api/tx/build", { action: "register", wallet: W })).status, 200);
    assert.equal((await post("/api/tx/build", { action: "deposit", wallet: W, amountUsd: -3 })).status, 400);
    assert.equal((await post("/api/tx/send", { tx: "not base64!!" })).status, 400);
    assert.equal((await post("/api/tx/send", { tx: "A".repeat(5_000) })).status, 400);
    assert.equal((await post("/api/tx/send", {})).status, 400);
    assert.equal(calls.length, 0, "nothing invalid reached the relay");
    assert.equal((await post("/api/tx/send", { tx: "AAAA" })).status, 200);
    assert.deepEqual(calls, ["AAAA"]);
    assert.equal((await post("/api/fork/faucet", { wallet: "x" })).status, 400);
    assert.equal((await post("/api/fork/faucet", { wallet: W })).status, 200);
    assert.equal((await post("/api/tx/nope", {})).status, 404);
  });
});

test("a refused transaction comes back as a readable 422, not a crash", async () => {
  const { ApiError } = await import("../leaderboard/api.ts");
  await withServer(ports({ tx: txPorts({ send: async () => { throw new ApiError(422, "LossBudgetHit (6008): The account already lost its loss budget"); } }) }), async (base) => {
    const r = await fetch(`${base}/api/tx/send`, { method: "POST", body: JSON.stringify({ tx: "AAAA" }) });
    assert.equal(r.status, 422);
    assert.match((await r.json()).error, /6008/);
  });
});

test("followingOf lists only active links of that follower, with the claimed name and real units", () => {
  const store = new Store(":memory:");
  const ins = (f: string, l: string, active: number) => store.db.prepare("INSERT INTO copy_links (follower, leader, size_ratio_bps, max_loss, start_equity, leader_operator, fee_bps, active, opened_ts) VALUES (?,?,?,?,?,?,?,?,?)").run(f, l, 5000, "50000000", "1000000000", "k", 10, active, 100);
  ins("me", "leaderA", 1); ins("me", "leaderB", 0); ins("other", "leaderC", 1);
  store.db.prepare("INSERT INTO leaders (trader_account, owner_wallet, display_name, builder_code, fee_bps, claimed_ts) VALUES ('leaderA','w','Alice',NULL,10,1)").run();
  assert.deepEqual(followingOf(store, "me"), [{ leader: "leaderA", name: "Alice", sizePct: 50, maxLossUsd: 50, feeBps: 10, sinceTs: 100 }]);
  assert.deepEqual(followingOf(store, "nobody"), []);
});

test("the limiter lets a client through up to its max, then refuses until the window passes", async () => {
  const { makeLimiter } = await import("../account/api.ts");
  let t = 0;
  const ok = makeLimiter(2, 1_000, () => t);
  assert.deepEqual([ok("a"), ok("a"), ok("a"), ok("b")], [true, true, false, true]);
  t = 1_001;
  assert.equal(ok("a"), true, "a new window starts");
});

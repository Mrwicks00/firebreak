import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fromHex } from "../lib/base58.ts";
import { decodeLimits } from "../lib/limits.ts";
import { Store } from "../lib/db.ts";
import { createAccountServer, type AccountPorts } from "../account/api.ts";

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

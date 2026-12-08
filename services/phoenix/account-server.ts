// Serves the account API against the fork (or any RPC in FORK_RPC_URL). Read-only; the fee payer key only
// satisfies Hawkeye's simulated read.
//   node account-server.ts            (PORT=8787 by default)
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { address } from "@solana/kit";
import { createPhoenixClient } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, rpc, signer } from "./fork.ts";
import { allMarkets, market, marketAccounts, pdas } from "./guardfork.ts";
import { ForkCoolOffPorts, OnChainFillSource, PhoenixMarkets } from "./adapters.ts";
import { forkTxPorts, readLink } from "./tx-api.ts";
import { readTrader } from "./adapters.ts";
import { buildLeaderCards } from "../leaderboard/view.ts";
import { createAccountServer, type AccountPorts } from "../account/api.ts";
import { decodeExit } from "../lib/exit.ts";
import { decodeCaller } from "../lib/callers.ts";
import { decodeLimits, LIMITS_LEN } from "../lib/limits.ts";
import { Indexer } from "../indexer/indexer.ts";
import { HttpRpc } from "../lib/rpc.ts";
import { Store } from "../lib/db.ts";

const PORT = Number(process.env.PORT ?? 8787);
const payer = await signer("account-reader");
await airdrop(payer.address, 1).catch(() => {}); // fork only: Hawkeye reads are simulated transactions and need a funded fee payer
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
/** Phoenix's public metadata host drops lookups now and then; one blip must not take the service down. */
async function retry<T>(what: string, fn: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw new Error(`${what}: still failing after ${tries} tries (${e instanceof Error ? e.message : "error"})`);
      await new Promise((r) => setTimeout(r, Math.min(500 * 2 ** i, 8_000)));
    }
  }
}
const mk = await retry("loading Phoenix market accounts", async () => marketAccounts(await market("SOL"), (await client.pda.getLogAuthorityAddress()) as string));
const chain = new ForkCoolOffPorts(payer, mk);
// A file, not memory: a restart must not erase claimed profiles and the history collected so far. (.cache is gitignored;
// delete the file to start clean, or set ACCOUNT_DB=:memory:.) Fills made while the service is down are not recorded:
// on restart each leader is re-baselined at its current position.
const dbPath = process.env.ACCOUNT_DB ?? new URL("../../.cache/account.db", import.meta.url).pathname;
mkdirSync(dirname(dbPath), { recursive: true });
const store = new Store(dbPath);
const indexer = new Indexer(new HttpRpc(FORK_RPC), store, { guardProgramId: GUARD_PROGRAM_ID, log: () => {} });

// Leaders' fills and equity. Fork stand-in for Phoenix's fill stream: the fill source infers fills from position
// changes (so no realized P&L); equity is sampled from Hawkeye, so curves and drawdown are real points.
const TRACKED_SYMBOLS = (process.env.LEADER_MARKETS ?? "SOL,BTC,ETH,NVDA").split(",");
const listed = await retry("loading Phoenix markets", () => allMarkets());
const assets = listed.filter((m) => TRACKED_SYMBOLS.includes(m.symbol));
const phoenixMarkets = await retry("loading market accounts", () => PhoenixMarkets.load(mk.logAuthority, assets.map((m) => m.assetId)));
const fills = new OnChainFillSource(phoenixMarkets, Object.fromEntries(assets.map((m) => [m.assetId, m.symbol])), assets.map((m) => m.assetId));
const baselined = new Set<string>();
const lastSample = new Map<string, number>();
const SAMPLE_EVERY_S = Number(process.env.EQUITY_SAMPLE_SECS ?? 30);
let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await indexer.syncGuardEvents();
    for (const leader of store.trackedLeaders()) {
      try {
        if (!baselined.has(leader)) { await fills.baseline(leader); baselined.add(leader); }
        const wall = Math.floor(Date.now() / 1000);
        if (wall - (lastSample.get(leader) ?? 0) >= SAMPLE_EVERY_S) {
          store.addEquity(leader, wall, (await chain.margin(leader)).equity);
          lastSample.set(leader, wall);
        }
      } catch (e) {
        console.error("leader sample failed:", (e instanceof Error ? e.message : "error").replace(/api-key=[^&\s"]+/g, "api-key=***").slice(0, 160));
      }
    }
    await indexer.syncFills(fills);
  } catch (e) {
    console.error("background tick failed:", (e instanceof Error ? e.message : "error").replace(/api-key=[^&\s"]+/g, "api-key=***").slice(0, 160));
  } finally {
    ticking = false;
  }
}

const marketMeta = new Map(listed.map((m) => {
  const md = (m as unknown as { metadata?: { assetClass?: string | null; name?: string; logoUri?: string | null } }).metadata ?? {};
  return [m.assetId, { symbol: m.symbol, name: md.name, assetClass: md.assetClass ?? null, logo: md.logoUri ?? null }] as const;
}));

const engineKey = (await signer("engine")).address; // public key only: the copy engine's fee payer on the fork
const ports: AccountPorts = {
  tx: forkTxPorts({ engineKey, logAuthority: mk.logAuthority }),
  async leaders() {
    return buildLeaderCards(store, marketMeta, Math.floor(Date.now() / 1000));
  },
  async traders() {
    const r = await rpc.getProgramAccounts(address(GUARD_PROGRAM_ID), { encoding: "base64", filters: [{ dataSize: BigInt(LIMITS_LEN) }] } as never).send();
    return (r as unknown as { account: { data: [string, string] } }[]).map((a) => {
      const l = decodeLimits(Buffer.from(a.account.data[0], "base64"));
      return { trader: l.traderAccount, owner: l.owner };
    });
  },
  limits: (t) => chain.limits(t),
  async box(parent, leader) {
    const link = await readLink(parent, leader);
    if (!link?.box) return null;
    const b = link.box;
    const m = await chain.margin(b.childTrader).catch(() => null);
    const t = await readTrader(b.childTrader).catch(() => null);
    return {
      child: b.childTrader, index: b.childSubaccountIndex, fundedUsd: Number(b.fundedQuote) / 1e6, pendingTopUpUsd: Number(b.pendingTopUp) / 1e6,
      topUpReadyTs: b.topUpReadyTs, equityUsd: m ? Number(m.equity) / 1e6 : null, liquidatable: m?.liquidatable ?? false,
      hasPosition: t ? t.positions.entries.some((e) => BigInt(e.value.baseLotPosition) !== 0n) : null,
    };
  },
  async callers(trader, keys) {
    if (keys.length === 0) return [];
    const r = await rpc.getMultipleAccounts(keys.map((k) => address(pdas.caller(trader, k))), { encoding: "base64" }).send();
    return r.value.flatMap((a) => (a ? [decodeCaller(Buffer.from(a.data[0], "base64"))] : [])).filter((c): c is NonNullable<typeof c> => c !== null);
  },
  async exit(owner) {
    const r = await rpc.getAccountInfo(address(pdas.exit(owner)), { encoding: "base64" }).send();
    return r.value ? decodeExit(Buffer.from(r.value.data[0], "base64")) : null;
  },
  async margin(t) {
    try {
      return await chain.margin(t);
    } catch (e) {
      console.error("margin read failed:", (e instanceof Error ? e.message : "error").replace(/api-key=[^&\s"]+/g, "api-key=***").slice(0, 200));
      throw e;
    }
  },
  async markets() {
    return new Map((await allMarkets()).map((m) => [m.assetId, { symbol: m.symbol, baseLotsDecimals: m.baseLotsDecimals, tickSize: m.tickSize }]));
  },
  now: () => chain.now(),
  sync: async () => void (await indexer.syncGuardEvents()),
};

setInterval(tick, Number(process.env.TICK_MS ?? 8_000));
void tick();
// Public demo: ALLOWED_ORIGIN = the website's address (only it may call the API from a browser); TRUST_PROXY=1 behind Caddy.
createAccountServer(ports, store, { origin: process.env.ALLOWED_ORIGIN || undefined, trustProxy: process.env.TRUST_PROXY === "1" }).listen(PORT, "127.0.0.1", () => console.log(`account api on http://127.0.0.1:${PORT}`));

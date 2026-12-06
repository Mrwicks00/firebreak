// Serves the account API against the fork (or any RPC in FORK_RPC_URL). Read-only; the fee payer key only
// satisfies Hawkeye's simulated read.
//   node account-server.ts            (PORT=8787 by default)
import { address } from "@solana/kit";
import { createPhoenixClient } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, rpc, signer } from "./fork.ts";
import { allMarkets, market, marketAccounts, pdas } from "./guardfork.ts";
import { ForkCoolOffPorts } from "./adapters.ts";
import { createAccountServer, type AccountPorts } from "../account/api.ts";
import { decodeExit } from "../lib/exit.ts";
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
const store = new Store(process.env.ACCOUNT_DB ?? ":memory:");
const indexer = new Indexer(new HttpRpc(FORK_RPC), store, { guardProgramId: GUARD_PROGRAM_ID, log: () => {} });

const ports: AccountPorts = {
  async traders() {
    const r = await rpc.getProgramAccounts(address(GUARD_PROGRAM_ID), { encoding: "base64", filters: [{ dataSize: BigInt(LIMITS_LEN) }] } as never).send();
    return (r as unknown as { account: { data: [string, string] } }[]).map((a) => {
      const l = decodeLimits(Buffer.from(a.account.data[0], "base64"));
      return { trader: l.traderAccount, owner: l.owner };
    });
  },
  limits: (t) => chain.limits(t),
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

createAccountServer(ports, store).listen(PORT, "127.0.0.1", () => console.log(`account api on http://127.0.0.1:${PORT}`));

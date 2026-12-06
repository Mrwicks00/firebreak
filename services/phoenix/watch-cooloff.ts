// Runs the cool-off watcher against the fork (or any RPC set through FORK_RPC_URL). The key only pays fees: the
// instruction is permissionless, so this key needs no registration and no authority over anyone's account.
//   node watch-cooloff.ts            (Ctrl-C to stop)
import { createPhoenixClient } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, signer } from "./fork.ts";
import { market, marketAccounts } from "./guardfork.ts";
import { ForkCoolOffPorts } from "./adapters.ts";
import { CoolOffWatcher } from "../cooloff/watcher.ts";

const INTERVAL_MS = Number(process.env.WATCH_INTERVAL_MS ?? 5_000);
const payer = await signer("cooloff-watcher");
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const logAuthority = (await client.pda.getLogAuthorityAddress()) as string;
// Any market's account set works: trigger_cooloff only reads the trader's margin, not a specific market.
const mk = await marketAccounts(await market("SOL"), logAuthority);
const watcher = new CoolOffWatcher(new ForkCoolOffPorts(payer, mk), { backoffMs: 15_000, log: (m) => console.log(new Date().toISOString(), m) });
const stop = new AbortController();
process.on("SIGINT", () => stop.abort());
console.log(`cool-off watcher up (every ${INTERVAL_MS} ms, fee payer ${payer.address})`);
await watcher.run(INTERVAL_MS, stop.signal);
process.exit(0);

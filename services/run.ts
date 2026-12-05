// Runs the indexer loop and the leaderboard API. Read-only: it never signs or sends anything.
//   HELIUS_RPC_URL=...  GUARD_PROGRAM_ID=...  [DB_PATH=firebreak.db] [PORT=8787] [POLL_SECS=5]
// The copy engine (copy-engine/) is a library: wiring it to a live Sender needs the operator's key and
// Phoenix-side adapters (FillSource, EquityReader, MarketResolver), which this process does not create.
import { Store } from "./lib/db.ts";
import { HttpRpc } from "./lib/rpc.ts";
import { Indexer } from "./indexer/indexer.ts";
import { createApi } from "./leaderboard/api.ts";

const rpcUrl = process.env.HELIUS_RPC_URL ?? process.env.RPC_URL;
const programId = process.env.GUARD_PROGRAM_ID;
if (!rpcUrl || !programId) {
  console.error("Set HELIUS_RPC_URL (or RPC_URL) and GUARD_PROGRAM_ID.");
  process.exit(2);
}
const store = new Store(process.env.DB_PATH ?? "firebreak.db");
const indexer = new Indexer(new HttpRpc(rpcUrl), store, { guardProgramId: programId, log: (m) => console.error(m) });
const port = Number(process.env.PORT ?? 8787);
createApi(store).listen(port, () => console.error(`leaderboard API on :${port}`));

const pollMs = Number(process.env.POLL_SECS ?? 5) * 1000;
for (;;) {
  try {
    const s = await indexer.syncGuardEvents();
    if (s.signatures) console.error(`indexed ${s.signatures} transactions, ${s.events} events`);
  } catch (e) {
    console.error(`index pass failed: ${(e as Error).message}`); // the RPC URL is never part of this message
  }
  await new Promise((r) => setTimeout(r, pollMs));
}

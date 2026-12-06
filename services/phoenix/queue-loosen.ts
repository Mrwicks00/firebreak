// Fork only: queue ONE loosening as a throwaway fork owner, to see a pending change on the account page.
//   node queue-loosen.ts <owner-name> <kind> <value>     e.g.  node queue-loosen.ts alice 5 1200   (max leverage -> 12.0x)
// Kinds and value widths are in programs/guard/src/pending.rs; here the value is one little-endian integer.
import { GUARD_PROGRAM_ID, send, signer } from "./fork.ts";
import { pdas, toKit, computeBudget, guardCode } from "./guardfork.ts";
import { createPhoenixClient, type Authority } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC } from "./fork.ts";
import { IX } from "../lib/ix.ts";

const [name, kindArg, valueArg] = process.argv.slice(2);
if (!name || !kindArg || valueArg === undefined) throw new Error("usage: queue-loosen.ts <owner-name> <kind> <value>");
const owner = await signer(name);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const trader = (await client.pda.getTraderAddress({ authority: owner.address as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;

const value = new Uint8Array(64);
let v = BigInt(valueArg);
for (let i = 0; i < 8 && v > 0n; i++, v >>= 8n) value[i] = Number(v & 0xffn);
const data = new Uint8Array([IX.QUEUE_LOOSEN, Number(kindArg), ...value]);
const ix = {
  programId: GUARD_PROGRAM_ID,
  accounts: [
    { pubkey: owner.address, isSigner: true, isWritable: false },
    { pubkey: pdas.limits(trader), isSigner: false, isWritable: true },
  ],
  data,
};
try {
  console.log("queue_loosen", (await send([computeBudget(200_000), toKit(ix)], owner)).slice(0, 16) + "…", `kind ${kindArg} value ${valueArg} on ${trader}`);
} catch (e) {
  console.error("refused:", guardCode(e) ?? (e as Error).message.slice(0, 200));
  process.exit(1);
}

import { createPhoenixClient, type Authority } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, call, send, signer } from "./fork.ts";
const who = process.argv[2] ?? "alice";
const amount = BigInt(process.argv[3] ?? "2000000000"); // 2000 collateral units (6 decimals)
const owner = await signer(who);
await call("surfnet_setTokenAccount", [owner.address, "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A", { amount: Number(amount) * 2 }]);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const ix = await client.ixs.buildDepositFunds({ authority: owner.address as Authority, amount });
console.log("deposit ix accounts:", (ix as any).accounts?.length);
const sig = await send([ix as never], owner);
console.log("DEPOSITED", amount.toString(), sig);
process.exit(0);

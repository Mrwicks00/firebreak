import { createPhoenixClient, type Authority } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, call, send, signer } from "./fork.ts";
import { readTrader } from "./adapters.ts";
const who = process.argv[2] ?? "alice";
const amount = BigInt(process.argv[3] ?? "2000000000"); // 2000 collateral units (6 decimals)
const owner = await signer(who);
const pdaClient = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const existing = (await pdaClient.pda.getTraderAddress({ authority: owner.address as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
try {
  if ((await readTrader(existing)).state.quoteLotCollateral >= amount / 2n) {
    console.log("already funded, skipping deposit");
    process.exit(0);
  }
} catch {
  /* trader not readable yet: go on and deposit */
}
await call("surfnet_setTokenAccount", [owner.address, "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A", { amount: Number(amount) * 2 }]);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const ix = await client.ixs.buildDepositFunds({ authority: owner.address as Authority, amount });
console.log("deposit ix accounts:", (ix as any).accounts?.length);
const sig = await send([ix as never], owner);
console.log("DEPOSITED", amount.toString(), sig);
process.exit(0);

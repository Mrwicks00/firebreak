// Probe: can a Phoenix trader be registered on the fork without an invite?
import { buildRegisterTraderIx, createPhoenixClient, type Authority, type TraderAddress } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, airdrop, rpc, send, signer, address } from "./fork.ts";

// `addr:<authority>` registers a trader whose authority is a PDA (the escape-hatch exit PDA); a throwaway payer funds it.
const arg = process.argv[2] ?? "alice";
const pda = arg.startsWith("addr:") ? arg.slice(5) : null;
const owner = await signer(pda ? "payer" : arg);
const authority = pda ?? owner.address;
await airdrop(owner.address);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const traderAccount = (await client.pda.getTraderAddress({ authority: authority as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as TraderAddress;
const [logAuthorityAddress, globalConfigurationAddress] = await Promise.all([client.pda.getLogAuthorityAddress(), client.pda.getGlobalConfigurationAddress()]);
console.log("authority", authority, "\ntrader account", traderAccount);
if ((await rpc.getAccountInfo(address(traderAccount), { encoding: "base64" }).send()).value) {
  console.log("already registered, skipping");
  process.exit(0);
}
const ix = buildRegisterTraderIx({
  programAddress: client.pda.getProgramAddress(), logAuthorityAddress, globalConfigurationAddress,
  payer: owner.address, trader: authority as Authority, traderAccount, maxPositions: 128n, traderPdaIndex: 0, traderSubaccountIndex: 0,
});
try {
  const sig = await send([ix as never], owner);
  console.log("REGISTERED ok", sig);
} catch (e) {
  console.log("REGISTER FAILED:", (e as Error).message);
}
const acc = await rpc.getAccountInfo(address(traderAccount), { encoding: "base64" }).send();
console.log("trader account exists:", acc.value !== null, acc.value ? `owner ${acc.value.owner}, ${acc.value.data[0].length} b64 chars` : "");
process.exit(0);

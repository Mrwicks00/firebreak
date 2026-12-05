// Probe: can a Phoenix trader be registered on the fork without an invite?
import { buildRegisterTraderIx, createPhoenixClient, type Authority, type TraderAddress } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, airdrop, rpc, send, signer, address } from "./fork.ts";

const owner = await signer(process.argv[2] ?? "alice");
await airdrop(owner.address);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const traderAccount = (await client.pda.getTraderAddress({ authority: owner.address as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as TraderAddress;
const [logAuthorityAddress, globalConfigurationAddress] = await Promise.all([client.pda.getLogAuthorityAddress(), client.pda.getGlobalConfigurationAddress()]);
console.log("owner", owner.address, "\ntrader account", traderAccount);
if ((await rpc.getAccountInfo(address(traderAccount), { encoding: "base64" }).send()).value) {
  console.log("already registered, skipping");
  process.exit(0);
}
const ix = buildRegisterTraderIx({
  programAddress: client.pda.getProgramAddress(), logAuthorityAddress, globalConfigurationAddress,
  payer: owner.address, trader: owner.address as Authority, traderAccount, maxPositions: 128n, traderPdaIndex: 0, traderSubaccountIndex: 0,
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

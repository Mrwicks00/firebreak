// Fork-only: emulate Phoenix's invite activation. Mainnet activates a trader through a delegated "trader
// onboarder" holding a permission (bit 4) from the risk authority. On the fork we plant that permission
// account for a throwaway onboarder key (using the real Flight permission account as the byte template),
// then run the real `onboard_trader_delegated` instruction.
import { createPhoenixClient, type Authority } from "@ellipsis-labs/rise";
import { address, getProgramDerivedAddress, getAddressEncoder, getUtf8Encoder } from "@solana/kit";
import { API_URL, FORK_RPC, airdrop, call, rpc, send, signer } from "./fork.ts";

const PHOENIX = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
const FLIGHT_PERMISSION_TEMPLATE = "J1sGrEMLTyvRHjqcYTJ6jscpvN2J4hc6t9HXZW4LVZhb"; // real mainnet account, cloned lazily
const who = process.argv[2] ?? "alice";

// `addr:<authority>`: the trader authority is a PDA (escape-hatch exit PDA); it never signs here.
const owner = who.startsWith("addr:") ? { address: who.slice(5) } : await signer(who);
const onboarder = await signer("onboarder");
await airdrop(onboarder.address);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const keys = (await (await fetch(`${API_URL}/exchange/keys`)).json()) as { currentAuthorities: { riskAuthority: string } };
const riskAuthority = keys.currentAuthorities.riskAuthority;

const addr = getAddressEncoder();
const [permissionPda, bump] = await getProgramDerivedAddress({
  programAddress: address(PHOENIX),
  seeds: [getUtf8Encoder().encode("permission"), addr.encode(address(riskAuthority)), addr.encode(onboarder.address)],
});

const tpl = await rpc.getAccountInfo(address(FLIGHT_PERMISSION_TEMPLATE), { encoding: "base64" }).send();
if (!tpl.value) throw new Error("template permission account not found");
const data = Buffer.from(tpl.value.data[0], "base64");
Buffer.from(addr.encode(address(riskAuthority))).copy(data, 8); // authority
Buffer.from(addr.encode(onboarder.address)).copy(data, 40); // user
data[72] = bump; // bump
data.writeBigUInt64LE(1n << 4n, 80); // TRADER_ONBOARDING_PERMISSION
data.writeBigInt64LE(0n, 88); // never expires
await call("surfnet_setAccount", [permissionPda, { lamports: 2_000_000, data: data.toString("hex"), owner: PHOENIX, executable: false, rentEpoch: 0 }]);
console.log("planted onboarder permission", permissionPda);

const ix = await client.ixs.buildOnboardTraderDelegated({
  authority: onboarder.address as Authority,
  traderAuthority: owner.address as Authority,
  permissionAccount: permissionPda,
  traderPdaIndex: 0,
  traderSubaccountIndex: 0,
});
try {
  console.log("ACTIVATED", await send([ix as never], onboarder));
} catch (e: any) {
  console.log("ACTIVATE FAILED:", (e.context?.logs ?? [e.message]).join("\n").slice(-1500));
}
process.exit(0);

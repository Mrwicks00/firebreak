// Is a deployed program frozen? Reads its ProgramData and fails (exit 1) if an upgrade authority is set.
// Usage: node escape/verify-immutable.ts <program-id> [rpc-url]   (default rpc: $FORK_RPC_URL or the local fork)
// For a timelocked (not frozen) deployment, check the Squads multisig that holds the authority instead
// (escape/sources.ts parseSquadsMultisig: threshold and time_lock).
import { parseProgramData, programDataAddress } from "./sources.ts";

const program = process.argv[2];
if (!program) {
  console.error("usage: node escape/verify-immutable.ts <program-id> [rpc-url]");
  process.exit(2);
}
const rpcUrl = process.argv[3] ?? process.env.FORK_RPC_URL ?? "http://127.0.0.1:8899";
const res = await fetch(rpcUrl, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [programDataAddress(program), { encoding: "base64" }] }),
});
const body = (await res.json()) as { result?: { value: { data: [string, string] } | null } };
const value = body.result?.value;
if (!value) {
  console.log(`${program}: no ProgramData account (not an upgradeable-loader program, or not deployed here)`);
  process.exit(1);
}
const { upgradeAuthority, deploySlot } = parseProgramData(Uint8Array.from(Buffer.from(value.data[0], "base64")));
if (upgradeAuthority === null) {
  console.log(`${program}: FROZEN (no upgrade authority), last deployed at slot ${deploySlot}`);
} else {
  console.log(`${program}: NOT FROZEN, upgrade authority ${upgradeAuthority}`);
  process.exit(1);
}

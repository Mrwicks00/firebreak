// Read-only mainnet check (docs/13): does Phoenix's collateral permission for Flight's
// collateral-transfer authority exist (Phoenix-owned, bit 15 set, not expired)?
//   HELIUS_RPC_URL=... node scripts/check-flight-permission.ts
import { decodeBase58, encodeBase58 } from "../lib/base58.ts";
import { findProgramAddress, seed } from "../lib/pda.ts";
import { PHOENIX_PROGRAM } from "../lib/ix.ts";

const FLIGHT = "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W";
const rpc = process.env.HELIUS_RPC_URL;
if (!rpc) throw new Error("set HELIUS_RPC_URL");
const API = process.env.PHOENIX_API_URL ?? "https://perp-api.phoenix.trade";

const keys = (await (await fetch(`${API}/exchange/keys`)).json()) as { currentAuthorities: { rootAuthority: string } };
const root = keys.currentAuthorities.rootAuthority;
const flightAuth = findProgramAddress([seed("collateral_transfer_authority"), decodeBase58(PHOENIX_PROGRAM)], FLIGHT).address;
const permission = findProgramAddress([seed("permission"), decodeBase58(root), decodeBase58(flightAuth)], PHOENIX_PROGRAM).address;

const res = (await (await fetch(rpc, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [permission, { encoding: "base64" }] }),
})).json()) as { result: { value: null | { owner: string; data: [string, string]; lamports: number } } };

console.log("root authority      :", root);
console.log("flight authority PDA:", flightAuth);
console.log("permission account  :", permission);
const v = res.result.value;
if (!v) { console.log("RESULT: permission account DOES NOT EXIST on mainnet"); process.exit(1); }
const d = Buffer.from(v.data[0], "base64");
const perm = d.readBigUInt64LE(80);
const expires = d.readBigInt64LE(88);
const authority = encodeBase58(new Uint8Array(d.subarray(8, 40)));
const user = encodeBase58(new Uint8Array(d.subarray(40, 72)));
console.log("owner               :", v.owner, v.owner === PHOENIX_PROGRAM ? "(Phoenix)" : "(NOT Phoenix)");
console.log("authority / user    :", authority === root ? "root" : authority, "/", user === flightAuth ? "flight authority" : user);
console.log("permission bits     : 0x" + perm.toString(16), "bit15 =", (perm >> 15n) & 1n ? "SET" : "NOT SET");
console.log("expires_at          :", expires === 0n ? "never (0)" : expires.toString());
const ok = v.owner === PHOENIX_PROGRAM && ((perm >> 15n) & 1n) === 1n && authority === root && user === flightAuth;
console.log(ok ? "RESULT: OK" : "RESULT: PROBLEM");
process.exit(ok ? 0 : 1);

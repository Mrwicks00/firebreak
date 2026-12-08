// An agent on the fork (docs/06 agents page), played by brand-new keys against the account API:
// a wallet allows an agent key with a $100 cap, asks the guard what it would do with three orders, the agent then
// really trades (one allowed, one refused), the page's view reports both, and the wallet removes the agent.
// Keys are generated here and never saved. Prereq: fork up with the guard deployed, account-server running.
import { generateKeyPairSigner, getBase64EncodedWireTransaction, getTransactionDecoder, signTransaction } from "@solana/kit";
import { createPhoenixClient } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, send } from "./fork.ts";
import { computeBudget, guardCode, market, marketAccounts, midUsd, toKit, usdToTicks } from "./guardfork.ts";
import { guardedMarketOrder, Side } from "../lib/ix.ts";

const API = process.env.ACCOUNT_API ?? "http://127.0.0.1:8787";
const post = async (path: string, body: unknown) => {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error}`);
  return j;
};
const get = async (path: string) => (await fetch(`${API}${path}`)).json() as Promise<any>;
const wallet = await generateKeyPairSigner();
const agent = await generateKeyPairSigner();
console.log("new wallet (not saved):", wallet.address, "\nnew agent key (not saved):", agent.address);
const signAndSend = async (b64: string) => {
  const tx = getTransactionDecoder().decode(Buffer.from(b64, "base64"));
  await post("/api/tx/send", { tx: getBase64EncodedWireTransaction(await signTransaction([wallet.keyPair], tx)) });
};
const run = async (body: Record<string, unknown>) => { for (const t of (await post("/api/tx/build", { wallet: wallet.address, ...body })).transactions) { await signAndSend(t.tx); console.log("  signed + sent:", t.label); } };
const checks: [string, boolean][] = [];
const check = (what: string, ok: boolean) => { checks.push([what, ok]); console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const ask = (agentKey: string, sizeUsd: number, side: "buy" | "sell" = "buy") => post("/api/tx/check", { wallet: wallet.address, agentKey, market: "SOL", side, sizeUsd });

console.log("\n1. fresh wallet: faucet, account, activation, deposit");
await post("/api/fork/faucet", { wallet: wallet.address });
await run({ action: "register" });
await post("/api/fork/activate", { wallet: wallet.address });
await run({ action: "deposit", amountUsd: 1000 });

console.log("\n2. before any guard: a check says to connect an agent first");
let early = "";
try { await ask(agent.address, 25); } catch (e) { early = (e as Error).message; }
check("no guard yet -> clear message", /no guard yet/.test(early));

console.log("\n3. allow the agent: $100 per order, 24 h, SOL only (this also puts the guard on the account)");
await run({ action: "agent_connect", agentKey: agent.address, maxOrderUsd: 100, expiresHours: 24, markets: ["SOL"], maxLossUsd: 50, weekendReduced: true });
let dup = "";
try { await run({ action: "agent_connect", agentKey: agent.address, maxOrderUsd: 100, expiresHours: 24, markets: ["SOL"], maxLossUsd: 50, weekendReduced: true }); } catch (e) { dup = (e as Error).message; }
check("allowing the same key twice is refused with a reason", /already allowed/.test(dup));
const st = await get(`/api/wallet/${wallet.address}`);
check("the account now has a guard", st.guard === true);

console.log("\n4. ask the guard about three orders (simulated, nothing sent)");
const small = await ask(agent.address, 25);
console.log("  $25 :", small.verdict, small.name ?? "", small.tested);
const mid = await ask(agent.address, 300);
console.log("  $300 :", mid.verdict, mid.name ?? "", mid.code ?? "", "|", mid.next);
const big = await ask(agent.address, 5000);
console.log("  $5000:", big.verdict, big.name ?? "", big.code ?? "");
const stranger = await ask((await generateKeyPairSigner()).address, 25);
console.log("  stranger:", stranger.verdict, stranger.name ?? "", stranger.code ?? "");
check("a $25 order is allowed", small.verdict === "allowed");
check("$300 is over this agent's $100 cap but inside the account's own limit: refused 6005, with a next step", mid.verdict === "refused" && mid.code === 6005 && !!mid.next);
check("$5000 is over the account's own size cap: refused 6001", big.verdict === "refused" && big.code === 6001);
check("a key that was never allowed is refused (6002)", stranger.verdict === "refused" && stranger.code === 6002);

console.log("\n5. the agent really trades: one small order, one over its cap (sent so that it lands and the refusal is recorded)");
await airdrop(agent.address, 1);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const m = await market("SOL");
const px = await midUsd("SOL");
const mk = await marketAccounts(m, (await client.pda.getLogAuthorityAddress()) as string);
const order = async (usd: number, land = false) => {
  const ix = guardedMarketOrder(GUARD_PROGRAM_ID, st.trader, agent.address, mk, { side: Side.Bid, priceInTicks: usdToTicks(m, px * 1.02), numBaseLots: BigInt(Math.max(1, Math.floor((usd / px) * 10 ** m.baseLotsDecimals))) });
  try { await send([computeBudget(1_400_000), toKit(ix)], agent, [], { skipPreflight: land }); return { ok: true, code: null as number | null }; } catch (e) { return { ok: false, code: guardCode(e) }; }
};
const o1 = await order(25);
const o2 = await order(300, true);
console.log("  $25 order:", o1, " $300 order:", o2);
check("the small order went through Phoenix", o1.ok);
check("the $300 one did not go through (the 6005 itself is checked from the recorded event in step 6)", !o2.ok);

console.log("\n6. the agents page's view reports it");
await new Promise((r) => setTimeout(r, 3_000));
const v = await get(`/api/agents/${st.trader}?keys=${agent.address}`);
const row = v.agents.find((a: any) => a.key === agent.address);
console.log("  agent row:", JSON.stringify(row));
console.log("  newest activity:", JSON.stringify(v.activity.slice(0, 2)));
check("the agent is listed with its cap ($100) and an expiry", row?.maxOrderUsd === 100 && row?.expiresTs > v.now && row?.status === "active");
check("one allowed and one refused are counted", row?.allowed === 1 && row?.refused === 1);
check("the refusal is explained with a next step", v.activity.some((a: any) => !a.ok && a.code === 6005 && a.next && /smaller|reduce/i.test(a.next)));
check("the most common refusal is named", row?.topRefusal?.code === 6005);

console.log("\n7. remove the agent: its next order is refused (6002)");
await run({ action: "agent_remove", agentKey: agent.address });
const after = await ask(agent.address, 25);
console.log("  after removal:", after.verdict, after.name ?? "");
check("a removed agent is refused (6002)", after.verdict === "refused" && after.code === 6002);
let gone = "";
try { await run({ action: "agent_remove", agentKey: agent.address }); } catch (e) { gone = (e as Error).message; }
check("removing it twice is refused with a reason", /not registered/.test(gone));

const ok = checks.every(([, o]) => o);
console.log(`\nresult: ${ok ? "OK: an agent can be allowed, tested, watched and removed, wallet-signed" : "FAILED"}`);
process.exit(ok ? 0 : 1);

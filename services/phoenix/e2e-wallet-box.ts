// A copy in its own box (docs/14), on the fork, played by a brand-new wallet key against the account API:
// open a box with $50 (3 wallet-signed batches), see it on /api/following, add $20 (a loosening: it waits), stop it
// (position closed if open, link closed, box swept home). The key is generated here and never saved.
// Prereq: fork up with the current guard deployed, account-server running, a leader the API lists.
import { generateKeyPairSigner, getBase64EncodedWireTransaction, getTransactionDecoder, signTransaction } from "@solana/kit";

const API = process.env.ACCOUNT_API ?? "http://127.0.0.1:8787";
const post = async (path: string, body: unknown) => {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error}`);
  return j;
};
const get = async (path: string) => (await (await fetch(`${API}${path}`)).json()) as any;
const wallet = await generateKeyPairSigner();
console.log("new wallet (not saved):", wallet.address);
const signAndSend = async (label: string, b64: string) => {
  const tx = getTransactionDecoder().decode(Buffer.from(b64, "base64"));
  const signed = await signTransaction([wallet.keyPair], tx);
  const { signature } = await post("/api/tx/send", { tx: getBase64EncodedWireTransaction(signed) });
  console.log(`  signed + sent: ${label} -> ${signature.slice(0, 16)}…`);
};
const run = async (body: Record<string, unknown>) => { for (const t of (await post("/api/tx/build", { wallet: wallet.address, ...body })).transactions) await signAndSend(t.label, t.tx); };
const step = (n: string) => console.log(`\n${n}`);
const checks: [string, boolean][] = [];
const check = (what: string, ok: boolean) => { checks.push([what, ok]); console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

step("1-4. fresh wallet: faucet, account, activation, $1000 deposit");
await post("/api/fork/faucet", { wallet: wallet.address });
await run({ action: "register" });
await post("/api/fork/activate", { wallet: wallet.address });
await run({ action: "deposit", amountUsd: 1000 });
const status0 = await get(`/api/wallet/${wallet.address}`);

const leaders = (await get("/api/leaders")) as any[];
const leader = leaders.find((l) => l.name === "Fork SOL") ?? leaders[0];
if (!leader) throw new Error("no leader to follow");
const market = leader.markets[0]?.symbol ?? "SOL";

step(`5. open a $50 box copying ${leader.name ?? leader.trader} on ${market}`);
await run({ action: "follow_box", leaderTrader: leader.trader, leaderOperator: leader.operator ?? undefined, sizeRatioBps: 5_000, boxUsd: 50, market, weekendReduced: true });
await new Promise((r) => setTimeout(r, 4_000));
const rows = (await get(`/api/following/${status0.trader}`)) as any[];
const row = rows.find((r) => r.leader === leader.trader);
console.log("   following row:", JSON.stringify(row));
check("the follow shows up with a box", !!row?.box);
check("the box holds what the wallet put in", Math.abs((row?.box?.equityUsd ?? 0) - 50) < 1 && row?.box?.fundedUsd === 50);
const main1 = (await get(`/api/wallet/${wallet.address}`)).collateralUsd;
check("the main account paid for it ($950 left)", Math.abs(main1 - 950) < 1);

step("6. add $20 to the box: it is a loosening, so copying waits");
await run({ action: "box_top_up", leaderTrader: leader.trader, amountUsd: 20 });
const r2 = ((await get(`/api/following/${status0.trader}`)) as any[]).find((r) => r.leader === leader.trader);
console.log("   box:", JSON.stringify(r2?.box));
check("the top-up is pending, not yet part of the box's limit", r2?.box?.pendingTopUpUsd === 20 && r2?.box?.fundedUsd === 50);
check("the wait is about the owner's 72 hours", r2?.box?.topUpReadyTs > 0);
let early = "";
try { await run({ action: "box_top_up", leaderTrader: leader.trader, amountUsd: 100_000 }); } catch (e) { early = (e as Error).message; }
check("a top-up larger than the main account is refused up front", /less than/.test(early));

step("7. stop the copy: link closed, box swept home");
await run({ action: "box_stop", leaderTrader: leader.trader });
await new Promise((r) => setTimeout(r, 3_000));
const after = (await get(`/api/following/${status0.trader}`)) as any[];
check("the copy no longer shows as active", !after.some((r) => r.leader === leader.trader));
const main2 = (await get(`/api/wallet/${wallet.address}`)).collateralUsd;
check("the money came back to the main account (about $1000 again)", Math.abs(main2 - 1000) < 1);

const ok = checks.every(([, o]) => o);
console.log(`\nresult: ${ok ? "OK: a copy in its own box works end to end, wallet-signed" : "FAILED"}`);
process.exit(ok ? 0 : 1);

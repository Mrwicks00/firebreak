// Plays the part of a browser wallet against the account API, on the fork. Everything the web app will do, in order:
// ask the server for UNSIGNED transactions, sign them locally with a brand-new key, hand the signed bytes back.
// The key is generated here and never saved. Prereq: fork up, account-server running, a leader the API lists.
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
const step = (n: string) => console.log(`\n${n}`);

step("0. status before anything");
console.log("  ", JSON.stringify(await get(`/api/wallet/${wallet.address}`)));

step("1. fork faucet (cheatcode: free SOL + fake USDC)");
await post("/api/fork/faucet", { wallet: wallet.address });

step("2. create the Phoenix account (wallet signs)");
for (const t of (await post("/api/tx/build", { action: "register", wallet: wallet.address })).transactions) await signAndSend(t.label, t.tx);

step("3. fork activation (stands in for Phoenix's invite flow)");
await post("/api/fork/activate", { wallet: wallet.address });

step("4. deposit $1000 (wallet signs)");
for (const t of (await post("/api/tx/build", { action: "deposit", wallet: wallet.address, amountUsd: 1000 })).transactions) await signAndSend(t.label, t.tx);

const leaders = (await get("/api/leaders")) as any[];
const leader = leaders.find((l) => l.name === "Fork SOL") ?? leaders[0];
if (!leader) throw new Error("no leader to follow");
step(`5. follow ${leader.name ?? leader.trader} (wallet signs setup + follow)`);
const built = await post("/api/tx/build", {
  action: "follow", wallet: wallet.address, leaderTrader: leader.trader, sizeRatioBps: 5_000, maxLossUsd: 50,
  markets: leader.markets.length ? leader.markets.map((m: any) => m.symbol) : ["SOL"], weekendReduced: true,
});
for (const t of built.transactions) await signAndSend(t.label, t.tx);

step("6. what the app would show now");
const status = await get(`/api/wallet/${wallet.address}`);
console.log("  ", JSON.stringify(status));
await new Promise((r) => setTimeout(r, 4_000)); // the service indexes events on its next pass
const view = await get(`/api/account/${status.trader}`);
console.log("   state:", view.state, "| limits rows:", view.limits.length, "| feed:", view.feed.map((f: any) => f.text).join(" / "));
const ok = status.registered && status.guard && status.engineAllowed && view.feed.some((f: any) => /Started copying/.test(f.text));
console.log(`\nresult: ${ok ? "OK: wallet-signed follow works end to end" : "FAILED"}`);
process.exit(ok ? 0 : 1);

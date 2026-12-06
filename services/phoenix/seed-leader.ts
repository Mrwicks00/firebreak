// Fork only: make a real leader the Discover page can list. Registers + activates + funds a throwaway trader,
// claims a profile through the API with a real ed25519 wallet signature, then trades on real Phoenix.
//   node seed-leader.ts <key-name> <SYMBOL> <usd-notional> "<display name>"      e.g.  node seed-leader.ts lead-btc BTC 150 "Fork BTC"
// Order matters on the fork: the profile is claimed FIRST so the account service starts tracking the (flat) account,
// and only trades made after that are recorded (the fork's fill source reads position changes, it has no history).
// SKIP_SETUP=1 reuses an already registered and funded key; TRADES (default 4) alternates buys and sells.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { OrderFlags, SelfTradeBehavior, Side as PxSide, baseLots, createPhoenixClient, quoteLots, ticks, type Authority, type ImmediateOrCancelOrderPacket } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, send, signer } from "./fork.ts";
import { computeBudget, market, midUsd, usdToTicks } from "./guardfork.ts";
import { claimMessage } from "../lib/wallets.ts";

const [keyName, symbol, usdArg, displayName] = process.argv.slice(2);
if (!keyName || !symbol || !usdArg || !displayName) throw new Error('usage: seed-leader.ts <key-name> <SYMBOL> <usd-notional> "<display name>"');
const here = fileURLToPath(new URL(".", import.meta.url));
const run = (script: string, ...args: string[]) => {
  for (let i = 0; i < 4; i++) {
    try { return execFileSync("node", [script, ...args], { cwd: here, stdio: "pipe", env: process.env }); } catch (e) { if (i === 3) throw e; }
  }
};
if (!process.env.SKIP_SETUP) { run("register.ts", keyName); run("activate.ts", keyName); run("deposit.ts", keyName, "1000000000"); }

const owner = await signer(keyName);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
await client.exchange.ready();
const m = await market(symbol);
const lots = BigInt(Math.max(1, Math.round((Number(usdArg) / (await midUsd(symbol))) * 10 ** m.baseLotsDecimals)));

// 1. claim the profile (the service tracks the account from here on)
const trader = (await client.pda.getTraderAddress({ authority: owner.address as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
const nonce = String(Math.floor(Date.now() / 1000));
const [sigDict] = await owner.signMessages([{ content: new TextEncoder().encode(claimMessage(trader, displayName, nonce)), signatures: {} }]);
const signature = Buffer.from(sigDict[owner.address] as Uint8Array).toString("base64");
const res = await fetch(`${process.env.ACCOUNT_API ?? "http://127.0.0.1:8787"}/api/leaders/claim`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ ownerWallet: owner.address, traderAccount: trader, displayName, nonce, signature }),
});
console.log("claim:", res.status, JSON.stringify(await res.json()));
await new Promise((r) => setTimeout(r, Number(process.env.BASELINE_WAIT_MS ?? 14_000))); // let the service baseline the account

// 2. trade, one service tick apart so each trade is its own fill
const packet = (side: PxSide, px: number): ImmediateOrCancelOrderPacket => ({
  side, priceInTicks: ticks(usdToTicks(m, px)), numBaseLots: baseLots(lots), numQuoteLots: null,
  minBaseLotsToFill: baseLots(1n), minQuoteLotsToFill: quoteLots(1n), selfTradeBehavior: SelfTradeBehavior.Abort,
  matchLimit: null, clientOrderId: 0n, lastValidSlot: null, orderFlags: OrderFlags.None, cancelExisting: false,
});
for (let i = 0; i < Number(process.env.TRADES ?? 4); i++) {
  const buy = i % 2 === 0;
  const px = await midUsd(symbol);
  await send([computeBudget(1_400_000), (await client.ixs.buildPlaceMarketOrder({ authority: owner.address as Authority, symbol: symbol as never, orderPacket: packet(buy ? PxSide.Bid : PxSide.Ask, px * (buy ? 1.02 : 0.98)) })) as never], owner);
  console.log(`${keyName} ${buy ? "bought" : "sold"} ~$${usdArg} of ${symbol} (${lots} lots) at ~$${px}`);
  await new Promise((r) => setTimeout(r, 9_000));
}

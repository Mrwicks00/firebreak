// Fork scenario against REAL Phoenix state: owner -> guard (limits, delegation, agent caller) -> guarded orders.
//   SOL (crypto, always open): in-limit order allowed, oversized refused (6001).
//   NVDA (stock): refused 6009 while Phoenix's real asset-map flags say the session is closed.
import { createPhoenixClient, type Authority } from "@ellipsis-labs/rise";
import { address } from "@solana/kit";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, call, rpc, send, signer } from "./fork.ts";
import { computeBudget, exchangeKeys, guardCode, lotsToBase, market, marketAccounts, midUsd, pdas, toKit, usdToTicks } from "./guardfork.ts";
import { guardedMarketOrder, initLimitsData, registerCallerData, Side, type TxInstruction } from "../lib/ix.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";
import { ensureCaller, ensureLimits } from "./guardsetup.ts";

const owner = await signer("alice");
const agent = await signer("agent");
await airdrop(agent.address, 10);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const trader = (await client.pda.getTraderAddress({ authority: owner.address as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
const logAuthority = (await client.pda.getLogAuthorityAddress()) as string;
const name = (c: number | null) => (c === null ? "no code" : `${c} ${GUARD_ERRORS.find((e) => e.code === c)?.name ?? ""}`.trim());

const SYSTEM = "11111111111111111111111111111111";
const exists = async (a: string) => (await rpc.getAccountInfo(address(a), { encoding: "base64" }).send()).value !== null;

await ensureLimits(client, owner, trader);
await ensureCaller(owner, trader, agent.address, 0);

// ---- orders ----
async function tryOrder(symbol: string, side: "bid" | "ask", lots: bigint, label: string) {
  const m = await market(symbol);
  const mid = await midUsd(symbol);
  const px = usdToTicks(m, side === "bid" ? mid * 1.02 : mid * 0.98);
  const ix = guardedMarketOrder(GUARD_PROGRAM_ID, trader, agent.address, await marketAccounts(m, logAuthority), {
    side: side === "bid" ? Side.Bid : Side.Ask, priceInTicks: px, numBaseLots: lots,
  });
  try {
    const sig = await send([computeBudget(1_400_000), toKit(ix)], agent);
    const tx = await rpc.getTransaction(sig as never, { maxSupportedTransactionVersion: 0, encoding: "json" }).send();
    const logs = (tx?.meta?.logMessages ?? []).filter((l) => l.startsWith("Program data:")).length;
    console.log(`${label}: ALLOWED  ${symbol} ${side} ${lotsToBase(m, lots)} @ ~$${mid.toFixed(2)}  (${logs} event log(s), sig ${sig.slice(0, 12)}…)`);
    return { ok: true as const, sig };
  } catch (e: any) {
    const logs: string[] = e?.context?.logs ?? e?.cause?.context?.logs ?? [];
    const gl = logs.filter((l) => l.includes("failed: custom program error")).pop() ?? "";
    console.log(`${label}: REFUSED  ${symbol} ${side} ${lotsToBase(m, lots)}  -> ${name(guardCode(e))}   [${gl.slice(-70)}]`);
    if (process.env.VERBOSE) console.log(logs.map((l) => "    " + l.slice(0, 200)).join("\n") || String(e?.cause?.message ?? e?.message).slice(0, 400));
    return { ok: false as const, code: guardCode(e), logs };
  }
}

console.log("trader account", trader);
await tryOrder("SOL", "bid", 100n, "1. in-limit SOL buy (1 SOL)   ");
await tryOrder("SOL", "bid", 5_000n, "2. oversized SOL buy (50 SOL) ");
await tryOrder("NVDA", "bid", 10n, "3. NVDA buy, session closed   ");
process.exit(0);

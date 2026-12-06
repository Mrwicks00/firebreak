// Cool-off watcher on the fork, against REAL Phoenix state. A fresh owner gets a loss budget of one quote lot
// ($0.000001); one real SOL fill (fees + spread) puts equity below that, and the watcher - not the test - sees
// it through the real Hawkeye margin view and sends the permissionless `trigger_cooloff`.
//   COOLOFF_OWNER=<name> ./scripts/fork-e2e.sh cooloff     (fresh name per run: a trigger is not undone)
import { createPhoenixClient, type Authority } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, airdrop, rpc, send, signer } from "./fork.ts";
import { computeBudget, guardCode, lotsToBase, market, marketAccounts, midUsd, toKit, usdToTicks } from "./guardfork.ts";
import { guardedMarketOrder, guardedReduceOnly, Side } from "../lib/ix.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";
import { DEFAULT_RULES, ensureCaller, ensureLimits } from "./guardsetup.ts";
import { ForkCoolOffPorts, HawkeyeEquity } from "./adapters.ts";
import { CoolOffWatcher } from "../cooloff/watcher.ts";

const who = process.env.COOLOFF_OWNER ?? "cool";
const owner = await signer(who);
const agent = await signer("agent");
const watcherKey = await signer("cooloff-watcher"); // a stranger: no registration, no permissions
for (const s of [owner, agent, watcherKey]) await airdrop(s.address, 10);
const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const trader = (await client.pda.getTraderAddress({ authority: owner.address as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
const logAuthority = (await client.pda.getLogAuthorityAddress()) as string;
const sol = await market("SOL");
const mk = await marketAccounts(sol, logAuthority);
const name = (c: number | null) => (c === null ? "no code" : `${c} ${GUARD_ERRORS.find((e) => e.code === c)?.name ?? ""}`.trim());

console.log("owner trader account", trader);
await ensureLimits(client, owner, trader, { ...DEFAULT_RULES, dailyLossBudgetQuote: 1n, cooloffAfterLiqSecs: 86_400 });
await ensureCaller(owner, trader, agent.address, 0);

const ports = new ForkCoolOffPorts(watcherKey, mk);
const hawk = new HawkeyeEquity(owner.address);
const watcher = new CoolOffWatcher(ports, { backoffMs: 2_000, log: (m) => console.log("  [watcher]", m) });
const state = async () => { const l = (await ports.limits(trader))!; return { until: l.cooloffUntilTs, start: l.windowStartEquity, refused: l.totalRefused }; };
const mine = (r: Map<string, unknown>) => r.get(trader) as { status: string; reason?: string; until?: bigint; error?: string };

async function order(side: "bid" | "ask", lots: bigint, label: string, reduce = false) {
  const mid = await midUsd("SOL");
  const px = usdToTicks(sol, side === "bid" ? mid * 1.02 : mid * 0.98);
  const p = { side: side === "bid" ? Side.Bid : Side.Ask, priceInTicks: px, numBaseLots: lots };
  const ix = reduce ? guardedReduceOnly(GUARD_PROGRAM_ID, trader, agent.address, mk, p) : guardedMarketOrder(GUARD_PROGRAM_ID, trader, agent.address, mk, p);
  try {
    await send([computeBudget(1_400_000), toKit(ix)], agent);
    console.log(`${label}: ALLOWED  ${side} ${lotsToBase(sol, lots)} SOL`);
    return null;
  } catch (e: any) {
    console.log(`${label}: REFUSED  ${side} ${lotsToBase(sol, lots)} SOL -> ${name(guardCode(e))}`);
    return guardCode(e);
  }
}

console.log("\n-- before any trade: the watcher has nothing to do");
let r = mine(await watcher.tick());
console.log("   watcher:", r.status, "(window not open yet, equity", (await hawk.margin(trader)).equity, ")");

console.log("\n-- the agent opens a position (this opens the loss window)");
await order("bid", 100n, "1. buy 1 SOL");
const m1 = await hawk.margin(trader);
const s1 = await state();
console.log(`   equity now ${m1.equity}, window started at ${s1.start}, loss ${s1.start - m1.equity} quote lots vs budget 1, cool-off_until ${s1.until}`);

console.log("\n-- the watcher notices the breach on its own and starts the cool-off");
r = mine(await watcher.tick());
console.log("   watcher:", r.status, r.reason ?? r.error ?? "");
const s2 = await state();
console.log("   on-chain cooloff_until_ts =", s2.until, s2.until > 0n ? "(set by the program, not by us)" : "(NOT SET)");

console.log("\n-- it does not repeat itself");
r = mine(await watcher.tick());
console.log("   watcher:", r.status);

console.log("\n-- risk-adding orders are refused; reducing is never blocked");
await order("bid", 100n, "2. buy 1 SOL more      ");
await order("ask", 100n, "3. reduce-only sell    ", true);
const fin = await state();
console.log(`\nresult: cooloff_until_ts ${fin.until} ${fin.until > 0n && r.status === "in_cooloff" ? "OK" : "FAILED"}`);
process.exit(fin.until > 0n ? 0 : 1);

// A deliberately simple demo agent: momentum over the last few prices. The interesting part is that it
// explains every decision, including the guard's refusals, in plain language. It never trades on its own:
// the Sender is a dry run unless the operator wires a real one.
import { SendFailure, type Sender } from "../copy-engine/engine.ts";
import { guardedMarketOrder, Side, type MarketAccounts } from "../lib/ix.ts";
import { explainAllowed, explainNotSent, explainRefusal, type Explanation, type OrderIntent } from "./explain.ts";

export interface AgentConfig {
  guardProgramId: string;
  traderAccount: string;
  agentKey: string; // public key; the Sender holds the secret
  marketName: string;
  marketAccounts: MarketAccounts;
  lots: bigint;
  /** Only act when the last move exceeds this many bps. */
  triggerBps: number;
  /** Price limit distance from the latest price, in bps. */
  slippageBps: number;
}

export interface Decision {
  intent: OrderIntent | null;
  why: string;
}

/** Momentum: buy after a rise, sell after a fall, otherwise stand aside. */
export function decide(cfg: AgentConfig, prices: bigint[]): Decision {
  if (prices.length < 2) return { intent: null, why: "I need at least two prices before I trade." };
  const last = prices[prices.length - 1];
  const prev = prices[prices.length - 2];
  if (prev === 0n) return { intent: null, why: "The previous price was zero, which I do not trust." };
  const moveBps = Number(((last - prev) * 10_000n) / prev);
  if (Math.abs(moveBps) < cfg.triggerBps) return { intent: null, why: `${cfg.marketName} moved only ${moveBps / 100}%, under my ${cfg.triggerBps / 100}% trigger, so I stood aside.` };
  const side = moveBps > 0 ? "bid" : "ask";
  const room = (last * BigInt(cfg.slippageBps)) / 10_000n || 1n;
  return {
    why: "",
    intent: {
      marketName: cfg.marketName,
      side,
      lots: cfg.lots,
      limitTicks: side === "bid" ? last + room : last > room ? last - room : 1n,
      reason: `${cfg.marketName} moved ${moveBps > 0 ? "up" : "down"} ${Math.abs(moveBps) / 100}% and I follow momentum`,
    },
  };
}

export interface StepResult {
  decision: Decision;
  explanation: Explanation | null;
  signature?: string;
}

export async function step(cfg: AgentConfig, prices: bigint[], sender: Sender): Promise<StepResult> {
  const decision = decide(cfg, prices);
  if (!decision.intent) return { decision, explanation: null };
  const i = decision.intent;
  const ix = guardedMarketOrder(cfg.guardProgramId, cfg.traderAccount, cfg.agentKey, cfg.marketAccounts, {
    side: i.side === "bid" ? Side.Bid : Side.Ask,
    priceInTicks: i.limitTicks ?? null,
    numBaseLots: i.lots,
  });
  try {
    const { signature } = await sender.send(ix);
    return { decision, explanation: explainAllowed(i), signature };
  } catch (e) {
    if (e instanceof SendFailure && e.kind === "guard" && e.code !== undefined) return { decision, explanation: explainRefusal(i, e.code) };
    return { decision, explanation: explainNotSent(i, `The network or node failed (${(e as Error).message}).`) };
  }
}

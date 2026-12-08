// Plain-language explanations of what the guard did. Used by the sample agent and reusable by the app.
import { GUARD_ERRORS, guardError } from "../lib/errors.ts";
import type { GuardEvent } from "../lib/events.ts";

/** What can be done about each refusal, and by whom. */
const NEXT_STEP: Record<number, string> = {
  6001: "Send a smaller order, or the owner can raise the per-order size cap (raising a limit waits out the loosen delay).",
  6002: "The owner has to allow this key again (register it as a caller).",
  6003: "The owner unpauses the account; unpausing waits out the loosen delay. Reducing positions still works meanwhile.",
  6004: "The owner adds this market to the allowed list (a loosening, so it waits out the delay).",
  6005: "Send a smaller order, or reduce the existing position first.",
  6006: "Quote a price closer to the market price and include a price limit on every market order.",
  6007: "Reduce the position or add collateral; the order that tipped it over was undone.",
  6008: "Wait for the loss window to roll over, or the owner reviews the budget. Reducing positions still works.",
  6009: "Wait until the market session reopens, or trade a crypto market. Reducing positions still works.",
  6010: "Wait for the cool-off to end.",
  6011: "Wait for the queued change to become ready, then apply it.",
  6012: "Pass the guard account that belongs to this trader account.",
  6013: "Try again when the market price is fresh; the oracle was stale.",
  6014: "The owner raises the loosen delay to at least 72 hours first, then follows.",
  6018: "Nothing to do: the owner has not enabled event-risk mode (set an event leverage cap first).",
  6016: "Wait for the market to reopen, or for Phoenix and Pyth prices to converge; do not force the entry.",
  6017: "Post a fresh Pyth price update for this market in the same transaction, then retry.",
  6015: "Nothing to do: the cool-off starts only after a verified loss-budget breach or when the account is liquidatable.",
  7001: "Copying stopped because this follow reached its maximum loss; unfollow and follow again to reset the baseline.",
  7002: "Follow the leader first (or check the link was not closed).",
  6019: "This copy lives in its own box: send the order to the box account, not the main account (the copy service needs to be fixed).",
  6020: "This copy belongs to a different box: use the box named in the copy link (the copy service needs to be fixed).",
  7003: "The leader's fee accounts must be attached to copied orders; the copy service needs to be fixed.",
  7004: "Money was just added to this copy's box: wait until the owner's loosening delay passes, then the top-up applies and copying resumes.",
  8001: "Only the owner or a registered keeper key can start an escape withdrawal.",
  8002: "Escape withdrawals only pay the owner's pre-registered home wallet; send to that wallet's token account.",
  8003: "Wait for the home-wallet change delay to pass, then apply it.",
  8004: "Choose a home-wallet change delay of at least 24 hours.",
};

/** What can be done about a refusal code, and by whom (undefined when there is nothing specific). */
export const nextStepFor = (code: number): string | undefined => NEXT_STEP[code];

export interface OrderIntent {
  marketName: string;
  side: "bid" | "ask";
  lots: bigint;
  /** Why the agent wanted this trade, in its own words. */
  reason: string;
  limitTicks?: bigint;
}

export interface Explanation {
  verdict: "allowed" | "refused" | "not-sent";
  headline: string;
  detail: string;
  code?: number;
  nextStep?: string;
}

const verb = (i: OrderIntent) => `${i.side === "bid" ? "buy" : "sell"} ${i.lots} lot${i.lots === 1n ? "" : "s"} of ${i.marketName}`;

export function explainAllowed(i: OrderIntent): Explanation {
  return {
    verdict: "allowed",
    headline: `Placed: ${verb(i)}.`,
    detail: `I wanted to ${verb(i)} because ${i.reason}. The guard checked it against the owner's limits (caller, market, size, price band, loss budget, session, leverage) and let it through.`,
  };
}

export function explainRefusal(i: OrderIntent, code: number): Explanation {
  const e = guardError(code);
  if (!e) {
    return { verdict: "not-sent", headline: `Could not ${verb(i)}.`, detail: `The transaction failed with an error I do not recognise (${code}). Nothing was placed.`, code };
  }
  return {
    verdict: "refused",
    headline: `Refused: ${verb(i)} (${e.name}, ${code}).`,
    detail: `I wanted to ${verb(i)} because ${i.reason}. The guard refused it: ${e.explain} Nothing reached the market, and the account is unchanged.`,
    code,
    nextStep: NEXT_STEP[code],
  };
}

export function explainNotSent(i: OrderIntent, why: string): Explanation {
  return {
    verdict: "not-sent",
    headline: `Not sent: ${verb(i)}.`,
    detail: `${why} This was not a guard decision; the order never reached the program.`,
  };
}

/** One line per on-chain event, for activity feeds. */
export function explainEvent(ev: GuardEvent, marketNames: Record<string, string> = {}): string {
  const market = (m: bigint) => marketNames[m.toString()] ?? `market ${m}`;
  switch (ev.type) {
    case "OrderAllowed":
      return `Allowed: ${ev.side === 0 ? "buy" : "sell"} ${ev.baseLots} lots of ${market(ev.market)} at ${ev.price}.`;
    case "OrderRefused": {
      const e = guardError(ev.code);
      return `Refused on ${market(ev.market)}: ${e ? `${e.name} - ${e.explain}` : `error ${ev.code}`}`;
    }
    case "Followed":
      return `Now copying a leader at ${ev.sizeRatioBps / 100}% size, stopping after a loss of ${ev.maxLossQuote} quote lots${ev.feeBps ? `, paying the leader ${ev.feeBps / 100}% per order` : ""}.`;
    case "Unfollowed":
      return "Stopped copying the leader.";
    case "Paused":
      return ev.paused ? "Trading paused by the owner." : "Trading resumed.";
    case "Revoked":
      return "The owner revoked the guard's access.";
    case "LimitsChanged":
      return "The owner tightened the limits.";
    case "LoosenQueued":
      return `A loosening of the limits was queued; it takes effect at ${ev.readyTs}.`;
    case "EquitySnapshot":
      return `Loss window reset at equity ${ev.equity}.`;
    case "OperatorRegistered":
      return `An operator registered with a ${ev.feeBps / 100}% fee.`;
    case "EventRiskSet":
      return `Event-risk window open until ${ev.untilTs}: leverage is capped lower until then.`;
    case "CoolOffStarted":
      return `Cool-off started (${ev.reason === 0 ? "loss budget breached" : "account liquidatable"}): no new risk until ${ev.untilTs}.`;
    case "EscapeEnabled":
      return `Escape hatch switched on; exits go only to the home wallet ${ev.home}.`;
    case "EscapeExit":
      return `${ev.byKeeper ? "The keeper" : "The owner"} moved ${ev.amount} collateral lots to the home wallet.`;
    case "EscapeRefused": {
      const e = guardError(ev.code);
      return `Escape request refused: ${e ? `${e.name} - ${e.explain}` : `error ${ev.code}`}`;
    }
    case "HomeChange":
      return ["Home wallet change queued", "Home wallet change applied", "Home wallet change cancelled"][ev.kind] + ".";
  }
}

/** Every guard code has an explanation and a next step (checked by a test). */
export const ALL_CODES = GUARD_ERRORS.map((e) => e.code);
export const nextStep = (code: number) => NEXT_STEP[code];

// Guard error codes (docs/03), with a plain-language explanation for each. The Rust test `spec.rs`
// pins the table in docs/03; `test/errors.test.ts` pins this copy to the same table.
export interface GuardErrorInfo {
  code: number;
  name: string;
  /** What happened, for a human. */
  explain: string;
  /** Retrying the same order cannot succeed until something changes. */
  retryable: boolean;
}

const E = (code: number, name: string, explain: string, retryable = false): GuardErrorInfo => ({
  code,
  name,
  explain,
  retryable,
});

export const GUARD_ERRORS: GuardErrorInfo[] = [
  E(6001, "OverSizeCap", "The order is bigger than the per-order size cap for this market."),
  E(6002, "CallerNotAllowed", "This key is not (or is no longer) allowed to trade this account."),
  E(6003, "Paused", "The account owner paused trading; only reducing positions and cancels work."),
  E(6004, "MarketNotAllowed", "This market is not on the account's allowed-markets list."),
  E(6005, "OverNotional", "The order or resulting position is larger than the dollar-size limit."),
  E(6006, "OutsidePriceBand", "The order's price is too far from the market price (or carries no price limit).", true),
  E(6007, "OverLeverage", "The trade would take leverage above the account's cap, so it was undone."),
  E(6008, "LossBudgetHit", "The account already lost its loss budget for this window; new risk is blocked."),
  E(6009, "WeekendRiskBlocked", "This stock market is in a closed session and weekend mode blocks new risk."),
  E(6010, "CoolOffActive", "A cool-off after a liquidation is still running."),
  E(6011, "LoosenNotReady", "A loosening of limits is still waiting out its delay."),
  E(6012, "BadGuardPda", "The guard account passed does not belong to this trader account."),
  E(6013, "MarkPriceStale", "The market price is too old to check the order against, so it was refused.", true),
  E(6014, "LoosenDelayTooShort", "Following needs a loosen delay of at least 72 hours on this account."),
  E(6015, "CoolOffNotWarranted", "A cool-off can only start when the account breached its loss budget or is liquidatable."),
  E(6016, "PythDrift", "While the market is closed, the Phoenix price is too far from the Pyth reference price."),
  E(6017, "PythUnavailable", "The Pyth cross-check is on but no usable fresh Pyth price was supplied."),
  E(6018, "EventRiskOff", "Event-risk mode is not switched on for this account, so there is nothing to signal."),
  E(6019, "NotIsolatedChild", "This copy lives in its own box, but the order was sent to a different account."),
  E(6020, "ChildMismatch", "This copy belongs to a different box than the account the order was sent to."),
  E(7001, "CopyMaxLossHit", "This copy relationship reached its maximum loss; copying is stopped."),
  E(7002, "CopyLinkInactive", "There is no active copy link for this order."),
  E(7003, "CopyBuilderMissing", "The leader's fee accounts were missing, so the copy order was refused."),
  E(7004, "TopUpNotReady", "Money added to this copy's box is still waiting out your loosening delay, so copying is paused until it is ready."),
  E(8001, "EscapeNotAuthorized", "Only the owner or a registered keeper can use the escape hatch."),
  E(8002, "WrongDestination", "The escape hatch only pays the owner's pre-registered home wallet."),
  E(8003, "HomeChangeNotReady", "The home wallet change is still inside its delay (or none is queued)."),
  E(8004, "EscapeDelayTooShort", "The home wallet change delay must be at least 24 hours."),
];

const BY_CODE = new Map(GUARD_ERRORS.map((e) => [e.code, e]));

export function guardError(code: number): GuardErrorInfo | undefined {
  return BY_CODE.get(code);
}

/** Guard code from a JSON-RPC transaction error (`{InstructionError:[i,{Custom:n}]}`), if it is ours. */
export function guardCodeFromTxError(err: unknown): number | undefined {
  const ie = (err as { InstructionError?: [number, unknown] } | null)?.InstructionError;
  const c = (ie?.[1] as { Custom?: number } | undefined)?.Custom;
  return typeof c === "number" && BY_CODE.has(c) ? c : undefined;
}

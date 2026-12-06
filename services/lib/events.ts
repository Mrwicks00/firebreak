// Guard events: `Program data: <base64([tag] ++ borsh(body))>` log lines (see programs/guard/src/events.rs).
import { encodeBase58 } from "./base58.ts";
import { Reader } from "./borsh.ts";

export const EVENT_TAGS = {
  OrderAllowed: 1,
  OrderRefused: 2,
  LimitsChanged: 3,
  LoosenQueued: 4,
  Followed: 5,
  Unfollowed: 6,
  Paused: 7,
  Revoked: 8,
  EquitySnapshot: 9,
  OperatorRegistered: 10,
  EscapeEnabled: 11,
  EscapeExit: 12,
  EscapeRefused: 13,
  HomeChange: 14,
  CoolOffStarted: 15,
  EventRiskSet: 16,
  IsolatedOpened: 17,
  TopUpQueued: 18,
  TopUpApplied: 19,
} as const;

export type GuardEvent =
  | { type: "OrderAllowed"; trader: string; caller: string; market: bigint; side: number; baseLots: bigint; price: bigint; ts: bigint }
  | { type: "OrderRefused"; trader: string; caller: string; market: bigint; code: number; ts: bigint }
  | { type: "LimitsChanged"; trader: string; ts: bigint }
  | { type: "LoosenQueued"; trader: string; kind: number; readyTs: bigint }
  | {
      type: "Followed";
      followerTrader: string;
      leaderTrader: string;
      sizeRatioBps: number;
      maxLossQuote: bigint;
      startEquity: bigint;
      leaderOperator: string;
      feeBps: number;
      ts: bigint;
    }
  | { type: "Unfollowed"; followerTrader: string; leaderTrader: string; ts: bigint }
  | { type: "Paused"; trader: string; paused: boolean; ts: bigint }
  | { type: "Revoked"; trader: string; ts: bigint }
  | { type: "EquitySnapshot"; trader: string; equity: bigint; windowStartTs: bigint; ts: bigint }
  | { type: "OperatorRegistered"; operator: string; builderCode: string; feeBps: number; ts: bigint }
  | { type: "EscapeEnabled"; trader: string; owner: string; home: string; homeDelaySecs: number; ts: bigint }
  | { type: "EscapeExit"; trader: string; signer: string; amount: bigint; homeToken: string; byKeeper: boolean; ts: bigint }
  | { type: "EscapeRefused"; trader: string; signer: string; code: number; ts: bigint }
  /** kind: 0 queued, 1 applied, 2 cancelled */
  | { type: "HomeChange"; trader: string; kind: number; home: string; readyTs: bigint; ts: bigint }
  /** reason: 0 loss budget breached, 1 account liquidatable */
  | { type: "CoolOffStarted"; trader: string; untilTs: bigint; reason: number; ts: bigint }
  | { type: "EventRiskSet"; trader: string; signer: string; untilTs: bigint; ts: bigint }
  /** A copy opened in its own box (docs/14). `trader` is the BOX (so it lands in the box's own feed); `parentTrader` is what the link is keyed by. */
  | { type: "IsolatedOpened"; trader: string; parentTrader: string; leaderTrader: string; childSubaccountIndex: number; fundedQuote: bigint; ts: bigint }
  /** `trader` is the box; `amount` is the whole top-up now pending. */
  | { type: "TopUpQueued"; trader: string; leaderTrader: string; amount: bigint; readyTs: bigint; ts: bigint }
  | { type: "TopUpApplied"; trader: string; leaderTrader: string; amount: bigint; fundedQuote: bigint; ts: bigint };

export function decodeEvent(data: Uint8Array): GuardEvent {
  const r = new Reader(data);
  const key = () => encodeBase58(r.bytes(32));
  const tag = r.u8();
  let ev: GuardEvent;
  switch (tag) {
    case 1:
      ev = { type: "OrderAllowed", trader: key(), caller: key(), market: r.u64(), side: r.u8(), baseLots: r.u64(), price: r.u64(), ts: r.i64() };
      break;
    case 2:
      ev = { type: "OrderRefused", trader: key(), caller: key(), market: r.u64(), code: r.u32(), ts: r.i64() };
      break;
    case 3:
      ev = { type: "LimitsChanged", trader: key(), ts: r.i64() };
      break;
    case 4:
      ev = { type: "LoosenQueued", trader: key(), kind: r.u8(), readyTs: r.i64() };
      break;
    case 5:
      ev = {
        type: "Followed",
        followerTrader: key(),
        leaderTrader: key(),
        sizeRatioBps: r.u16(),
        maxLossQuote: r.u64(),
        startEquity: r.i64(),
        leaderOperator: key(),
        feeBps: r.u16(),
        ts: r.i64(),
      };
      break;
    case 6:
      ev = { type: "Unfollowed", followerTrader: key(), leaderTrader: key(), ts: r.i64() };
      break;
    case 7:
      ev = { type: "Paused", trader: key(), paused: r.bool(), ts: r.i64() };
      break;
    case 8:
      ev = { type: "Revoked", trader: key(), ts: r.i64() };
      break;
    case 9:
      ev = { type: "EquitySnapshot", trader: key(), equity: r.i64(), windowStartTs: r.i64(), ts: r.i64() };
      break;
    case 10:
      ev = { type: "OperatorRegistered", operator: key(), builderCode: key(), feeBps: r.u16(), ts: r.i64() };
      break;
    case 11:
      ev = { type: "EscapeEnabled", trader: key(), owner: key(), home: key(), homeDelaySecs: r.u32(), ts: r.i64() };
      break;
    case 12:
      ev = { type: "EscapeExit", trader: key(), signer: key(), amount: r.u64(), homeToken: key(), byKeeper: r.bool(), ts: r.i64() };
      break;
    case 13:
      ev = { type: "EscapeRefused", trader: key(), signer: key(), code: r.u32(), ts: r.i64() };
      break;
    case 14:
      ev = { type: "HomeChange", trader: key(), kind: r.u8(), home: key(), readyTs: r.i64(), ts: r.i64() };
      break;
    case 16:
      ev = { type: "EventRiskSet", trader: key(), signer: key(), untilTs: r.i64(), ts: r.i64() };
      break;
    case 15:
      ev = { type: "CoolOffStarted", trader: key(), untilTs: r.i64(), reason: r.u8(), ts: r.i64() };
      break;
    case 17: {
      const parentTrader = key(), trader = key(), leaderTrader = key();
      ev = { type: "IsolatedOpened", trader, parentTrader, leaderTrader, childSubaccountIndex: r.u8(), fundedQuote: r.u64(), ts: r.i64() };
      break;
    }
    case 18:
      ev = { type: "TopUpQueued", trader: key(), leaderTrader: key(), amount: r.u64(), readyTs: r.i64(), ts: r.i64() };
      break;
    case 19:
      ev = { type: "TopUpApplied", trader: key(), leaderTrader: key(), amount: r.u64(), fundedQuote: r.u64(), ts: r.i64() };
      break;
    default:
      throw new Error(`unknown guard event tag ${tag}`);
  }
  r.done();
  return ev;
}

const PREFIX = "Program data: ";

/**
 * Guard events in a transaction's logs. Only lines logged while the guard program is the running
 * program count (tracked with the runtime's invoke/success lines), so another program cannot forge one.
 */
export function eventsFromLogs(logs: string[], guardProgramId: string): GuardEvent[] {
  const out: GuardEvent[] = [];
  const stack: string[] = [];
  for (const line of logs) {
    const invoke = /^Program (\S+) invoke \[\d+\]$/.exec(line);
    if (invoke) {
      stack.push(invoke[1]);
      continue;
    }
    if (/^Program \S+ (success|failed.*)$/.test(line)) {
      stack.pop();
      continue;
    }
    if (line.startsWith(PREFIX) && stack[stack.length - 1] === guardProgramId) {
      try {
        out.push(decodeEvent(Uint8Array.from(Buffer.from(line.slice(PREFIX.length), "base64"))));
      } catch {
        // not a guard event body (another log_data user); ignore
      }
    }
  }
  return out;
}

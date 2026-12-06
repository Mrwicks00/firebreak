// Event-risk signaler (docs/09 A). Pure decision logic plus the instruction to send; the transport
// (sign + submit as a ROLE_EVENT key) is the caller's job. The guard bounds whatever we ask for, so a
// wrong or hostile signal can at worst lower leverage for the owner's own window cap.

import { IX, setEventRiskData } from "../lib/ix.ts";

/** One observed risk event. `source` is whatever produced it (calendar file, prediction market...). */
export interface EventReading {
  id: string;
  /** 0..1 chance the event resolves in the dangerous direction, if the source is a market. */
  probability?: number;
  /** Unix seconds when the event resolves / risk ends. */
  resolvesAt: bigint;
  /** Observed liquidity in USD; thin books are ignored. */
  liquidityUsd?: number;
  /** A calendar source asserts "risky" directly (scheduled data release, vote...). */
  scheduled?: boolean;
}

export interface SignalerConfig {
  /** Fire when a market probability is at least this far from certainty-in-either-direction. */
  uncertaintyBand: [number, number];
  minLiquidityUsd: number;
  /** Open the window this long before resolution and keep it until `resolvesAt + tailSecs`. */
  leadSecs: number;
  tailSecs: number;
}

export const DEFAULT_CONFIG: SignalerConfig = { uncertaintyBand: [0.15, 0.85], minLiquidityUsd: 5_000, leadSecs: 3_600, tailSecs: 900 };

/** Is this reading a reason to cap leverage right now? */
export function isRisky(r: EventReading, now: bigint, c: SignalerConfig = DEFAULT_CONFIG): boolean {
  if (now > r.resolvesAt + BigInt(c.tailSecs)) return false;
  if (now < r.resolvesAt - BigInt(c.leadSecs)) return false;
  if (r.scheduled) return true;
  if (r.probability === undefined || !Number.isFinite(r.probability)) return false;
  if ((r.liquidityUsd ?? 0) < c.minLiquidityUsd) return false;
  return r.probability >= c.uncertaintyBand[0] && r.probability <= c.uncertaintyBand[1];
}

/** Window end to request, or null when nothing is risky. The guard clamps it to the owner's cap. */
export function windowEnd(readings: EventReading[], now: bigint, c: SignalerConfig = DEFAULT_CONFIG): bigint | null {
  let end: bigint | null = null;
  for (const r of readings) {
    if (!isRisky(r, now, c)) continue;
    const e = r.resolvesAt + BigInt(c.tailSecs);
    if (end === null || e > end) end = e;
  }
  return end;
}

export interface EventRiskInstruction {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: Uint8Array;
}

/** The `set_event_risk` instruction for `signer` (must be registered with ROLE.Event or be the owner). */
export function eventRiskInstruction(
  programId: string,
  signer: string,
  limitsPda: string,
  callerPda: string,
  untilTs: bigint,
): EventRiskInstruction {
  return {
    programId,
    accounts: [
      { pubkey: signer, isSigner: true, isWritable: false },
      { pubkey: limitsPda, isSigner: false, isWritable: true },
      { pubkey: callerPda, isSigner: false, isWritable: false },
    ],
    data: setEventRiskData(untilTs),
  };
}

export const SET_EVENT_RISK_TAG = IX.SET_EVENT_RISK;

// Follower order sizing (docs/04): leader_size x follower_equity / leader_equity x size_ratio.
export interface SizeInput {
  leaderBaseLots: bigint;
  leaderEquity: bigint;
  followerEquity: bigint;
  /** 10_000 = 1.00x. */
  ratioBps: number;
  /** Smallest order worth sending, in base lots. */
  minLots?: bigint;
}

/** Whole base lots to copy, rounded down; 0n means skip (too small, or no usable equity). */
export function followerLots(i: SizeInput): bigint {
  if (i.leaderEquity <= 0n || i.followerEquity <= 0n || i.leaderBaseLots <= 0n || i.ratioBps <= 0) return 0n;
  const lots = (i.leaderBaseLots * i.followerEquity * BigInt(i.ratioBps)) / (i.leaderEquity * 10_000n);
  return lots >= (i.minLots ?? 1n) ? lots : 0n;
}

/**
 * Worst acceptable price for a copied order: the leader's fill price moved against the follower by
 * `slippageBps` (buys may pay up to it, sells may receive down to it). Always at least one tick of room.
 */
export function limitPriceTicks(side: "bid" | "ask", leaderPrice: bigint, slippageBps: number): bigint {
  const room = (leaderPrice * BigInt(slippageBps)) / 10_000n || 1n;
  if (side === "bid") return leaderPrice + room;
  return leaderPrice > room ? leaderPrice - room : 1n;
}

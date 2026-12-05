// Danger signals (docs/08): pure comparison of two snapshots of a venue's admin surface.
// Freezing the program (authority -> none) is an improvement and never a signal.

export type Sensitivity = "strict" | "normal";

export interface VenueSnapshot {
  venue: string;
  /** Program upgrade authority; null = frozen (immutable). */
  upgradeAuthority: string | null;
  /** Slot of the last deployment (ProgramData.slot). */
  deploySlot: bigint;
  squads?: { threshold: number; timeLockSecs: number; members: string[] };
  /** Durable nonce accounts controlled by venue admin keys (the Drift staging pattern). */
  durableNonceAccounts: number;
  /** Admin instruction names observed since the previous snapshot. */
  adminActions: string[];
  halted: boolean;
  insuranceBalance: bigint;
}

export type SignalKind =
  | "UPGRADE_AUTHORITY_CHANGED"
  | "PROGRAM_REDEPLOYED"
  | "SQUADS_TIMELOCK_REDUCED"
  | "SQUADS_THRESHOLD_REDUCED"
  | "SQUADS_MEMBERS_CHANGED"
  | "DURABLE_NONCE_APPEARED"
  | "ADMIN_GUARD_TOGGLED"
  | "VENUE_HALTED"
  | "INSURANCE_OUTFLOW";

export interface Signal {
  venue: string;
  kind: SignalKind;
  /** "admin" signals fire in strict mode too; "market" signals only in normal mode. */
  severity: "admin" | "market";
  detail: string;
}

export interface DetectOptions {
  sensitivity: Sensitivity;
  /** Is a deployment at this slot expected (announced window)? Default: never. */
  expectedDeploy?: (slot: bigint) => boolean;
  /** Admin instruction names that switch off a safety check or change risk parameters. */
  dangerousAdminActions: string[];
  /** Insurance balance drop (basis points of the previous balance) that counts as a spike. */
  insuranceDropBps: number;
}

export const DEFAULT_DANGEROUS_ADMIN_ACTIONS = [
  "DisableOracleCheck",
  "DisableWithdrawCheck",
  "SetOracleAuthority",
  "UpdateRiskParams",
  "SetWithdrawLimit",
  "AddAdmin",
];

export function detect(prev: VenueSnapshot, cur: VenueSnapshot, o: DetectOptions): Signal[] {
  const out: Signal[] = [];
  const push = (kind: SignalKind, severity: Signal["severity"], detail: string) => out.push({ venue: cur.venue, kind, severity, detail });

  if (cur.upgradeAuthority !== prev.upgradeAuthority && cur.upgradeAuthority !== null) {
    push("UPGRADE_AUTHORITY_CHANGED", "admin", `upgrade authority ${prev.upgradeAuthority ?? "none"} -> ${cur.upgradeAuthority}`);
  }
  if (cur.deploySlot > prev.deploySlot && !(o.expectedDeploy?.(cur.deploySlot) ?? false)) {
    push("PROGRAM_REDEPLOYED", "admin", `program redeployed at slot ${cur.deploySlot} outside an announced window`);
  }
  if (prev.squads && cur.squads) {
    if (cur.squads.timeLockSecs < prev.squads.timeLockSecs) {
      push("SQUADS_TIMELOCK_REDUCED", "admin", `time lock ${prev.squads.timeLockSecs}s -> ${cur.squads.timeLockSecs}s`);
    }
    if (cur.squads.threshold < prev.squads.threshold) {
      push("SQUADS_THRESHOLD_REDUCED", "admin", `threshold ${prev.squads.threshold} -> ${cur.squads.threshold}`);
    }
    const a = [...prev.squads.members].sort().join(",");
    const b = [...cur.squads.members].sort().join(",");
    if (a !== b) push("SQUADS_MEMBERS_CHANGED", "admin", "multisig members changed");
  }
  if (cur.durableNonceAccounts > prev.durableNonceAccounts) {
    push("DURABLE_NONCE_APPEARED", "admin", `${cur.durableNonceAccounts - prev.durableNonceAccounts} new durable nonce account(s) under admin control`);
  }
  const bad = cur.adminActions.filter((a) => o.dangerousAdminActions.includes(a));
  if (bad.length) push("ADMIN_GUARD_TOGGLED", "admin", `admin instruction(s): ${[...new Set(bad)].join(", ")}`);

  if (!prev.halted && cur.halted) push("VENUE_HALTED", "market", "venue halted or paused");
  if (prev.insuranceBalance > 0n) {
    const drop = prev.insuranceBalance - cur.insuranceBalance;
    if (drop > 0n && (drop * 10_000n) / prev.insuranceBalance >= BigInt(o.insuranceDropBps)) {
      push("INSURANCE_OUTFLOW", "market", `insurance fund ${prev.insuranceBalance} -> ${cur.insuranceBalance}`);
    }
  }
  return o.sensitivity === "strict" ? out.filter((s) => s.severity === "admin") : out;
}

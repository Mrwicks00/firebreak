// Real venue sources: read-only account reads. Nothing here signs or sends.
import { decodeBase58, encodeBase58 } from "../lib/base58.ts";
import { findProgramAddress } from "../lib/pda.ts";
import type { VenueSnapshot } from "./signals.ts";
import type { VenueSource } from "./monitor.ts";

export const BPF_LOADER_UPGRADEABLE = "BPFLoaderUpgradeab1e11111111111111111111111";

export interface AccountReader {
  /** Raw account data, or null if the account does not exist. */
  getAccountData(address: string): Promise<Uint8Array | null>;
}

export const programDataAddress = (program: string): string =>
  findProgramAddress([decodeBase58(program)], BPF_LOADER_UPGRADEABLE).address;

/** ProgramData: u32 tag (3), u64 deploy slot, Option<Pubkey> upgrade authority. */
export function parseProgramData(d: Uint8Array): { deploySlot: bigint; upgradeAuthority: string | null } {
  if (d.length < 13) throw new Error("ProgramData too short");
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (v.getUint32(0, true) !== 3) throw new Error("not a ProgramData account");
  const deploySlot = v.getBigUint64(4, true);
  const has = d[12];
  if (has === 0) return { deploySlot, upgradeAuthority: null };
  if (has !== 1 || d.length < 45) throw new Error("bad upgrade authority option");
  return { deploySlot, upgradeAuthority: encodeBase58(d.slice(13, 45)) };
}

/**
 * Squads v4 `Multisig`: 8-byte discriminator, create_key, config_authority, threshold u16, time_lock u32,
 * transaction_index u64, stale_transaction_index u64, rent_collector Option<Pubkey>, bump u8,
 * members Vec<{ key, permissions u8 }>. NOTE: this layout is written from the Squads v4 source and is
 * not yet verified against a mainnet multisig account (docs/13).
 */
export function parseSquadsMultisig(d: Uint8Array): { threshold: number; timeLockSecs: number; members: string[] } {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let o = 8 + 32 + 32;
  const threshold = v.getUint16(o, true);
  o += 2;
  const timeLockSecs = v.getUint32(o, true);
  o += 4 + 8 + 8;
  o += d[o] === 1 ? 33 : 1;
  o += 1; // bump
  const n = v.getUint32(o, true);
  o += 4;
  if (n > 256 || o + n * 33 > d.length) throw new Error("bad members vec");
  const members: string[] = [];
  for (let i = 0; i < n; i++) members.push(encodeBase58(d.slice(o + i * 33, o + i * 33 + 32)));
  return { threshold, timeLockSecs, members };
}

export interface RpcVenueConfig {
  venue: string;
  program: string;
  /** Squads multisig that controls the program, if known. */
  squadsMultisig?: string;
  /** Extra observations the RPC cannot give directly (admin tx feed, halt flag, insurance balance). */
  extra?: () => Promise<Pick<VenueSnapshot, "durableNonceAccounts" | "adminActions" | "halted" | "insuranceBalance">>;
}

export class RpcVenueSource implements VenueSource {
  private reader: AccountReader;
  private cfg: RpcVenueConfig;
  constructor(reader: AccountReader, cfg: RpcVenueConfig) {
    this.reader = reader;
    this.cfg = cfg;
  }

  async snapshot(): Promise<VenueSnapshot> {
    const pd = await this.reader.getAccountData(programDataAddress(this.cfg.program));
    if (!pd) throw new Error(`no ProgramData for ${this.cfg.venue}`);
    const { deploySlot, upgradeAuthority } = parseProgramData(pd);
    let squads: VenueSnapshot["squads"];
    if (this.cfg.squadsMultisig) {
      const raw = await this.reader.getAccountData(this.cfg.squadsMultisig);
      if (!raw) throw new Error("squads multisig account missing");
      squads = parseSquadsMultisig(raw);
    }
    const extra = (await this.cfg.extra?.()) ?? { durableNonceAccounts: 0, adminActions: [], halted: false, insuranceBalance: 0n };
    return { venue: this.cfg.venue, upgradeAuthority, deploySlot, squads, ...extra };
  }
}

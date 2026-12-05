// Program-derived addresses: sha256(seeds || bump || program_id || "ProgramDerivedAddress"), bump from
// 255 down until the hash is NOT a valid ed25519 point.
import { createHash } from "node:crypto";
import { decodeBase58, encodeBase58 } from "./base58.ts";

const P = 2n ** 255n - 19n;
const D = (-121665n * modInv(121666n)) % P;

function mod(a: bigint): bigint {
  const r = a % P;
  return r >= 0n ? r : r + P;
}
function modPow(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = mod(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}
function modInv(a: bigint): bigint {
  return modPow(a, P - 2n);
}

/** Is `bytes` a canonical encoding of a point on the ed25519 curve? */
export function isOnCurve(bytes: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  y &= (1n << 255n) - 1n; // drop the sign bit
  if (y >= P) return false;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const x2 = mod(u * modInv(v));
  if (x2 === 0n) return true;
  return modPow(x2, (P - 1n) / 2n) === 1n; // Euler criterion: x2 is a quadratic residue
}

export function findProgramAddress(seeds: Uint8Array[], programId: string): { address: string; bump: number } {
  const program = decodeBase58(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256");
    for (const s of seeds) {
      if (s.length > 32) throw new Error("seed too long");
      h.update(s);
    }
    h.update(Uint8Array.of(bump));
    h.update(program);
    h.update("ProgramDerivedAddress");
    const digest = new Uint8Array(h.digest());
    if (!isOnCurve(digest)) return { address: encodeBase58(digest), bump };
  }
  throw new Error("no viable bump");
}

const enc = new TextEncoder();
export const seed = (s: string) => enc.encode(s);

// Shared helpers for the local mainnet fork (Surfpool). Fork only: nothing here talks to mainnet except
// Surfpool's own lazy account fetches and Phoenix's public read-only metadata API.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  address, appendTransactionMessageInstructions, createSolanaRpc, createTransactionMessage, getSignatureFromTransaction,
  pipe, sendTransactionWithoutConfirmingFactory, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners, createSolanaRpcSubscriptions,
  addSignersToInstruction, createKeyPairSignerFromPrivateKeyBytes, type Address, type Instruction, type KeyPairSigner,
} from "@solana/kit";

export const FORK_RPC = process.env.FORK_RPC_URL ?? "http://127.0.0.1:8899";
export const FORK_WS = process.env.FORK_WS_URL ?? "ws://127.0.0.1:8900";
export const API_URL = process.env.PHOENIX_API_URL ?? "https://perp-api.phoenix.trade";
export const GUARD_PROGRAM_ID = "Hg892PCuS1yice7tzcaEt3S3sYw4AApNjDJnk849SZMk";

const HERE = dirname(fileURLToPath(import.meta.url));
const KEYS = join(HERE, "../../.cache/fork-keys.json"); // gitignored; throwaway fork-only keys

export const rpc = createSolanaRpc(FORK_RPC);
export const rpcSubscriptions = createSolanaRpcSubscriptions(FORK_WS);

/** Cheatcode / raw JSON-RPC call to the fork. */
export async function call<T = unknown>(method: string, params: unknown[]): Promise<T> {
  const r = await fetch(FORK_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = (await r.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result as T;
}

/** Throwaway signers for the fork, created on first use and kept only in the gitignored cache. */
export async function signer(name: string): Promise<KeyPairSigner> {
  const store: Record<string, string> = existsSync(KEYS) ? JSON.parse(readFileSync(KEYS, "utf8")) : {};
  if (!store[name]) {
    store[name] = randomBytes(32).toString("hex");
    mkdirSync(dirname(KEYS), { recursive: true });
    writeFileSync(KEYS, JSON.stringify(store), { mode: 0o600 });
  }
  return createKeyPairSignerFromPrivateKeyBytes(Uint8Array.from(Buffer.from(store[name], "hex")));
}

export async function airdrop(to: string, sol = 100) {
  await call("requestAirdrop", [to, sol * 1_000_000_000]);
}

/** Sign and send; `signers` are added to every instruction so account-meta signers resolve. */
/** `skipPreflight`: let a transaction the guard will refuse land (and fail) on chain, so its `OrderRefused` event is recorded. */
export async function send(instructions: Instruction[], feePayer: KeyPairSigner, extra: KeyPairSigner[] = [], opts: { skipPreflight?: boolean } = {}): Promise<string> {
  const all = [feePayer, ...extra];
  const ixs = instructions.map((i) => addSignersToInstruction(all, i));
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const tx = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(tx);
  await sendTransactionWithoutConfirmingFactory({ rpc })(tx as never, { commitment: "confirmed", skipPreflight: opts.skipPreflight ?? false });
  for (let i = 0; i < 40; i++) {
    const st = (await rpc.getSignatureStatuses([sig as never]).send()).value[0];
    if (st?.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`tx ${sig} not confirmed`);
}

export { address, type Address };

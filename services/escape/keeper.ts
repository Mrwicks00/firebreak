// The exit keeper (docs/08): on a danger signal, optionally close risk (reduce-only), then withdraw
// to the owner's home wallet through the guard's `escape_withdraw`. The keeper key is a registered
// ROLE_KEEPER caller: on-chain it can only reduce risk and call `escape_withdraw`, which pays only the
// pre-registered home wallet (8002 otherwise) and pauses the guard in the same transaction.
import type { TxInstruction } from "../lib/ix.ts";
import type { Signal } from "./signals.ts";

/** Thrown by `send` when the chain refused. `code` is the guard error code when there is one. */
export class ExitError extends Error {
  code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

export interface ExitPorts {
  /** Collateral that Phoenix will let the trader withdraw right now (quote atoms). */
  withdrawable(): Promise<bigint>;
  /** Reduce-only close instructions for every open position; [] when flat. */
  reduceOnlyCloseIxs(): Promise<TxInstruction[]>;
  /** `escape_withdraw` for `amount`, destined for the home wallet's token account. */
  withdrawIx(amount: bigint): TxInstruction;
  send(ixs: TxInstruction[]): Promise<{ signature: string }>;
  sleep?(ms: number): Promise<void>;
}

export interface KeeperOptions {
  /** Close positions before withdrawing (user setting). Failure to close never blocks the withdrawal. */
  closeFirst: boolean;
  /** Retries for transient (non-guard) failures, per step. */
  retries: number;
  baseDelayMs: number;
}

export type StepName = "close" | "withdraw";
export interface Step {
  name: StepName;
  ok: boolean;
  signature?: string;
  error?: string;
  code?: number;
  amount?: bigint;
}
export interface ExitReport {
  status: "exited" | "nothing_to_withdraw" | "failed" | "already_exited" | "in_progress";
  signals: Signal[];
  steps: Step[];
}

export class Keeper {
  private ports: ExitPorts;
  private opts: KeeperOptions;
  private done = false;
  private busy = false;

  constructor(ports: ExitPorts, opts: KeeperOptions) {
    this.ports = ports;
    this.opts = opts;
  }

  /** Re-enter the venue after a manual return: the keeper may exit again. */
  rearm(): void {
    this.done = false;
  }

  async handle(signals: Signal[]): Promise<ExitReport> {
    if (this.busy) return { status: "in_progress", signals, steps: [] };
    if (this.done) return { status: "already_exited", signals, steps: [] };
    this.busy = true;
    try {
      return await this.run(signals);
    } finally {
      this.busy = false;
    }
  }

  private async run(signals: Signal[]): Promise<ExitReport> {
    const steps: Step[] = [];
    if (this.opts.closeFirst) {
      try {
        const ixs = await this.ports.reduceOnlyCloseIxs();
        if (ixs.length) steps.push(await this.attempt("close", () => this.ports.send(ixs)));
      } catch (e) {
        steps.push({ name: "close", ok: false, error: msg(e) });
      }
    }
    // Withdraw. Re-read the withdrawable amount (closing frees margin); if the amount was too
    // optimistic, re-read once and try again. Guard refusals are configuration errors: never retried.
    for (let round = 0; round < 2; round++) {
      let amount: bigint;
      try {
        amount = await this.ports.withdrawable();
      } catch (e) {
        steps.push({ name: "withdraw", ok: false, error: `could not read withdrawable: ${msg(e)}` });
        return { status: "failed", signals, steps };
      }
      if (amount <= 0n) return { status: "nothing_to_withdraw", signals, steps };
      const step = await this.attempt("withdraw", () => this.ports.send([this.ports.withdrawIx(amount)]), amount);
      steps.push(step);
      if (step.ok) {
        this.done = true;
        return { status: "exited", signals, steps };
      }
      if (step.code !== undefined) break; // the guard said no; retrying changes nothing
    }
    return { status: "failed", signals, steps };
  }

  private async attempt(name: StepName, fn: () => Promise<{ signature: string }>, amount?: bigint): Promise<Step> {
    const sleep = this.ports.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let last: unknown;
    for (let i = 0; i <= this.opts.retries; i++) {
      try {
        const { signature } = await fn();
        return { name, ok: true, signature, amount };
      } catch (e) {
        last = e;
        if (e instanceof ExitError && e.code !== undefined) break;
        if (i < this.opts.retries) await sleep(this.opts.baseDelayMs * 2 ** i);
      }
    }
    return { name, ok: false, error: msg(last), code: last instanceof ExitError ? last.code : undefined, amount };
  }
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

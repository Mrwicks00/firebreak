// Cool-off watcher (docs/09 B). Nothing on-chain starts a cool-off by itself: someone has to call the
// permissionless `trigger_cooloff` while the account is actually liquidatable or over its loss budget.
// This service does that for a set of guarded accounts.
//
// Safety model: the program is the judge. It re-reads Hawkeye and refuses (6015) anything unwarranted, so
// a wrong, late or malicious watcher cannot start a cool-off that isn't true, and cannot shorten one. The
// off-chain check below only saves fees and noise. A missed trigger is the failure mode that matters, so
// every account is isolated (one failure never stops the others) and failures are retried next tick.
import { cooloffTrigger, type Limits } from "../lib/limits.ts";

export interface MarginView {
  equity: bigint;
  liquidatable: boolean;
}

/** Thrown by `trigger` when the chain refused. `code` is the guard error code when there is one. */
export class TriggerError extends Error {
  code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

export interface WatcherPorts {
  /** Trader accounts that have a guard bound to them. */
  watched(): Promise<string[]>;
  limits(trader: string): Promise<Limits | null>;
  margin(trader: string): Promise<MarginView>;
  trigger(trader: string): Promise<{ signature: string }>;
  /** The CHAIN's unix time (Clock sysvar), not the local clock: the program decides with it, and a watcher running
   *  ahead of the chain could think a loss window had expired and miss a real trigger. */
  now(): Promise<bigint> | bigint;
}

export type WatchStatus =
  | { status: "triggered"; reason: "loss_budget" | "liquidatable"; signature: string; until: bigint }
  | { status: "idle" } //            nothing warrants a cool-off
  | { status: "off" } //             module not enabled on this account
  | { status: "in_cooloff"; until: bigint } // already cooling: nothing to add
  | { status: "raced"; code: number } //   the program said not warranted (state moved between read and send)
  | { status: "backoff"; untilMs: number } // recent failure; will retry
  | { status: "error"; error: string; code?: number };

export interface WatcherOptions {
  /** Retry delay after a failed attempt for one account. */
  backoffMs: number;
  log?: (m: string) => void;
  nowMs?: () => number;
}

export class CoolOffWatcher {
  private ports: WatcherPorts;
  private o: Required<WatcherOptions>;
  private retryAt = new Map<string, number>();

  constructor(ports: WatcherPorts, o: WatcherOptions) {
    this.ports = ports;
    this.o = { log: () => {}, nowMs: () => Date.now(), ...o };
  }

  /** One pass over every watched account. Never throws for a single account's failure. */
  async tick(): Promise<Map<string, WatchStatus>> {
    const out = new Map<string, WatchStatus>();
    let traders: string[];
    try {
      traders = await this.ports.watched();
    } catch (e) {
      this.o.log(`cannot list watched accounts: ${String((e as Error)?.message ?? e)}`);
      return out;
    }
    for (const t of traders) out.set(t, await this.one(t));
    return out;
  }

  private async one(trader: string): Promise<WatchStatus> {
    const wait = this.retryAt.get(trader);
    if (wait !== undefined && this.o.nowMs() < wait) return { status: "backoff", untilMs: wait };
    try {
      const l = await this.ports.limits(trader);
      if (!l || l.cooloffAfterLiqSecs === 0) return { status: "off" };
      const now = await this.ports.now();
      if (now < l.cooloffUntilTs) return { status: "in_cooloff", until: l.cooloffUntilTs };
      const m = await this.ports.margin(trader);
      const decision = cooloffTrigger(l, m.equity, m.liquidatable, now);
      if (!decision) return { status: "idle" };
      try {
        const { signature } = await this.ports.trigger(trader);
        this.retryAt.delete(trader);
        this.o.log(`cool-off started for ${trader} (${decision[1] === 1 ? "liquidatable" : "loss budget"}) until ${decision[0]}: ${signature}`);
        return { status: "triggered", reason: decision[1] === 1 ? "liquidatable" : "loss_budget", signature, until: decision[0] };
      } catch (e) {
        const code = (e as TriggerError)?.code;
        if (code === 6015) return { status: "raced", code }; // the program disagreed: trust it, look again next tick
        throw e;
      }
    } catch (e) {
      const err = e as TriggerError;
      this.retryAt.set(trader, this.o.nowMs() + this.o.backoffMs);
      this.o.log(`watch failed for ${trader}: ${err?.message ?? e}`);
      return { status: "error", error: String(err?.message ?? e).slice(0, 300), code: err?.code };
    }
  }

  /** Loop until `signal` aborts. */
  async run(intervalMs: number, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.tick();
      await new Promise<void>((res) => {
        const t = setTimeout(res, intervalMs);
        signal.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true });
      });
    }
  }
}

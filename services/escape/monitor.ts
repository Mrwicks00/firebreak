// Polls a venue source and reports signals. The first successful read is the baseline (no signals).
// A source that keeps failing is reported as blind rather than silently treated as safe.
import { detect, type DetectOptions, type Signal, type VenueSnapshot } from "./signals.ts";

export interface VenueSource {
  snapshot(): Promise<VenueSnapshot>;
}

export interface MonitorHooks {
  onSignals(signals: Signal[]): void | Promise<void>;
  /** Called after `blindAfter` consecutive source failures, then once per further failure. */
  onBlind?(consecutiveFailures: number, err: unknown): void;
}

export class DangerMonitor {
  private source: VenueSource;
  private opts: DetectOptions;
  private hooks: MonitorHooks;
  private blindAfter: number;
  private prev: VenueSnapshot | null = null;
  private failures = 0;

  constructor(source: VenueSource, opts: DetectOptions, hooks: MonitorHooks, blindAfter = 3) {
    this.source = source;
    this.opts = opts;
    this.hooks = hooks;
    this.blindAfter = blindAfter;
  }

  /** One poll. Returns the signals it raised (also passed to `onSignals`). Never throws. */
  async tick(): Promise<Signal[]> {
    let cur: VenueSnapshot;
    try {
      cur = await this.source.snapshot();
    } catch (e) {
      this.failures++;
      if (this.failures >= this.blindAfter) this.hooks.onBlind?.(this.failures, e);
      return [];
    }
    this.failures = 0;
    const prev = this.prev;
    this.prev = cur;
    if (!prev) return [];
    const signals = detect(prev, cur, this.opts);
    if (signals.length) await this.hooks.onSignals(signals);
    return signals;
  }
}

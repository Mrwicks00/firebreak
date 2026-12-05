// Minimal JSON-RPC client over fetch with retry/backoff. Reads only; nothing here signs or sends.
export interface SignatureInfo {
  signature: string;
  slot: number;
  err: unknown | null;
  blockTime?: number | null;
}
export interface TxInfo {
  slot: number;
  blockTime: number | null;
  meta: { err: unknown | null; logMessages?: string[] } | null;
}

/** What the indexer needs from a node; tests use a fake. */
export interface RpcClient {
  getSignaturesForAddress(address: string, opts: { limit: number; before?: string; until?: string }): Promise<SignatureInfo[]>;
  getTransaction(signature: string): Promise<TxInfo | null>;
}

export interface RetryOpts {
  retries: number;
  baseDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function withRetry<T>(fn: () => Promise<T>, o: RetryOpts, isRetryable: (e: unknown) => boolean = () => true): Promise<T> {
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let last: unknown;
  for (let attempt = 0; attempt <= o.retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (attempt === o.retries || !isRetryable(e)) break;
      await sleep(o.baseDelayMs * 2 ** attempt);
    }
  }
  throw last;
}

export class HttpRpc implements RpcClient {
  private url: string;
  private retry: RetryOpts;
  constructor(url: string, retry: RetryOpts = { retries: 4, baseDelayMs: 250 }) {
    this.url = url;
    this.retry = retry;
  }

  // The URL can carry an API key: never include it in an error message.
  private async call<T>(method: string, params: unknown[]): Promise<T> {
    return withRetry(
      async () => {
        const res = await fetch(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        if (res.status === 429 || res.status >= 500) throw new RetryableError(`rpc ${method}: HTTP ${res.status}`);
        if (!res.ok) throw new Error(`rpc ${method}: HTTP ${res.status}`);
        const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
        if (body.error) throw new Error(`rpc ${method}: ${body.error.code} ${body.error.message}`);
        return body.result as T;
      },
      this.retry,
      (e) => e instanceof RetryableError || e instanceof TypeError, // TypeError = network failure from fetch
    );
  }

  getSignaturesForAddress(address: string, opts: { limit: number; before?: string; until?: string }) {
    return this.call<SignatureInfo[]>("getSignaturesForAddress", [address, { ...opts, commitment: "confirmed" }]);
  }
  getTransaction(signature: string) {
    return this.call<TxInfo | null>("getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  }
}

class RetryableError extends Error {}

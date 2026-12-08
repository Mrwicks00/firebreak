"use client";
// Connect an agent: work out what this wallet still needs, ask the server for unsigned transactions, have the wallet
// sign them, relay them. Same shape as the follow flow, and safe to run again after a failure.
import { useCallback, useRef, useState } from "react";
import { getJson, postJson, type WalletStatus } from "@/lib/api";
import { useWallet } from "@/lib/wallet";
import type { Stage, StageState } from "@/lib/follow";

const FORK_DEPOSIT_USD = 1_000;
const MIN_SOL = 100_000_000;
type Built = { transactions: { label: string; tx: string }[] };

export interface ConnectChoice { agentKey: string; maxOrderUsd: number; expiresHours: number; markets: string[]; maxLossUsd: number; weekendReduced: boolean }

export function useConnectAgent(onDone: (key: string) => void) {
  const wallet = useWallet();
  const [stages, setStages] = useState<Stage[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const run = useCallback(async (c: ConnectChoice) => {
    if (busy.current || !wallet.address) return;
    busy.current = true; setRunning(true); setError(null);
    const me = wallet.address;
    let live: Stage[] = [];
    const show = (next: Stage[]) => { live = next; setStages(next); };
    const mark = (id: string, state: StageState, note?: string) => show(live.map((s) => (s.id === id ? { ...s, state, note } : s)));
    let current = "";
    const step = async (id: string, fn: () => Promise<void>) => { current = id; mark(id, "doing"); await fn(); mark(id, "done"); };
    const signAndSend = async (txs: Built["transactions"]) => { for (const tx of await wallet.sign(txs.map((t) => t.tx))) await postJson("/api/tx/send", { tx }); };
    try {
      const st = await getJson<WalletStatus>(`/api/wallet/${me}`);
      const needFunds = st.solLamports < MIN_SOL, needAccount = !st.registered, needActivation = !st.registered || st.collateralUsd === null, needDeposit = st.collateralUsd === null || st.collateralUsd < 10;
      show([
        ...(needFunds ? [{ id: "funds", label: "Get free test funds", fork: true, state: "todo" as const }] : []),
        ...(needAccount ? [{ id: "account", label: "Create your Phoenix account", state: "todo" as const }] : []),
        ...(needActivation ? [{ id: "activate", label: "Activate the account", fork: true, state: "todo" as const }] : []),
        ...(needDeposit ? [{ id: "deposit", label: `Deposit $${FORK_DEPOSIT_USD.toLocaleString()} test USDC`, fork: true, state: "todo" as const }] : []),
        { id: "connect", label: st.guard ? "Approve in your wallet: allow this agent" : "Approve in your wallet: put the guard on your account and allow this agent", state: "todo" },
      ]);
      if (needFunds) await step("funds", () => postJson("/api/fork/faucet", { wallet: me }));
      if (needAccount) await step("account", async () => signAndSend((await postJson<Built>("/api/tx/build", { action: "register", wallet: me })).transactions));
      if (needActivation) await step("activate", () => postJson("/api/fork/activate", { wallet: me }));
      if (needDeposit) await step("deposit", async () => signAndSend((await postJson<Built>("/api/tx/build", { action: "deposit", wallet: me, amountUsd: FORK_DEPOSIT_USD })).transactions));
      await step("connect", async () => signAndSend((await postJson<Built>("/api/tx/build", { action: "agent_connect", wallet: me, ...c })).transactions));
      onDone(c.agentKey);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Something went wrong.";
      if (current) mark(current, "error", msg);
      setError(msg);
    } finally { busy.current = false; setRunning(false); }
  }, [wallet, onDone]);
  return { stages, running, error, run, reset: () => { setStages([]); setError(null); } };
}

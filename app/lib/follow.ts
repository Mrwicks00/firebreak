"use client";
// The "follow a leader" flow: figure out what this wallet still needs, ask the server for unsigned transactions,
// have the wallet sign them, and relay them. Safe to run again after a failure: each step checks chain state first.
import { useCallback, useRef, useState } from "react";
import { getJson, postJson, type LeaderCard, type WalletStatus } from "@/lib/api";
import { useWallet } from "@/lib/wallet";

export type StageState = "todo" | "doing" | "done" | "error";
export interface Stage { id: string; label: string; fork?: boolean; state: StageState; note?: string }
/** A copy runs in its own box: `boxUsd` is all it can use, and it copies exactly one market. */
export interface FollowChoice { boxUsd: number; sizeRatioBps: number; market: string; weekendReduced: boolean }

const FORK_DEPOSIT_USD = 1_000;
const MIN_SOL = 100_000_000; // 0.1 SOL: opening a Phoenix account alone needs ~0.028 SOL of rent, plus fees

type Built = { transactions: { label: string; tx: string }[] };

export function useFollowFlow() {
  const wallet = useWallet();
  const [stages, setStages] = useState<Stage[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneTrader, setDoneTrader] = useState<string | null>(null);
  const busy = useRef(false);

  const reset = useCallback(() => { setStages([]); setError(null); setDoneTrader(null); }, []);

  const run = useCallback(async (leader: LeaderCard, choice: FollowChoice) => {
    if (busy.current || !wallet.address) return;
    busy.current = true;
    setRunning(true); setError(null); setDoneTrader(null);
    const me = wallet.address;
    let live: Stage[] = [];
    const show = (next: Stage[]) => { live = next; setStages(next); };
    const mark = (id: string, state: StageState, note?: string) => show(live.map((s) => (s.id === id ? { ...s, state, note } : s)));
    let current = "";
    const step = async (id: string, fn: () => Promise<void>) => {
      current = id; mark(id, "doing");
      await fn();
      mark(id, "done");
    };
    const signAndSend = async (txs: Built["transactions"]) => {
      const signed = await wallet.sign(txs.map((t) => t.tx)); // one wallet prompt for the whole batch
      for (const tx of signed) await postJson("/api/tx/send", { tx });
    };

    try {
      const st = await getJson<WalletStatus>(`/api/wallet/${me}`);
      const needFunds = st.solLamports < MIN_SOL;
      const needAccount = !st.registered;
      const needActivation = !st.registered || st.collateralUsd === null;
      const needDeposit = st.collateralUsd === null || st.collateralUsd < choice.boxUsd;
      show([
        ...(needFunds ? [{ id: "funds", label: "Get free test funds", fork: true, state: "todo" as const }] : []),
        ...(needAccount ? [{ id: "account", label: "Create your Phoenix account", state: "todo" as const }] : []),
        ...(needActivation ? [{ id: "activate", label: "Activate the account", fork: true, state: "todo" as const }] : []),
        ...(needDeposit ? [{ id: "deposit", label: `Deposit $${FORK_DEPOSIT_USD.toLocaleString()} test USDC`, fork: true, state: "todo" as const }] : []),
        { id: "follow", label: `Approve in your wallet: open a $${choice.boxUsd} box and start copying`, state: "todo" },
      ]);

      if (needFunds) await step("funds", () => postJson("/api/fork/faucet", { wallet: me }));
      if (needAccount) await step("account", async () => {
        await signAndSend((await postJson<Built>("/api/tx/build", { action: "register", wallet: me })).transactions);
      });
      if (needActivation) await step("activate", () => postJson("/api/fork/activate", { wallet: me }));
      if (needDeposit) await step("deposit", async () => {
        await signAndSend((await postJson<Built>("/api/tx/build", { action: "deposit", wallet: me, amountUsd: FORK_DEPOSIT_USD })).transactions);
      });
      await step("follow", async () => {
        const built = await postJson<Built>("/api/tx/build", {
          action: "follow_box", wallet: me, leaderTrader: leader.trader, leaderOperator: leader.operator ?? undefined,
          sizeRatioBps: choice.sizeRatioBps, boxUsd: choice.boxUsd, market: choice.market, weekendReduced: choice.weekendReduced,
        });
        await signAndSend(built.transactions);
      });
      setDoneTrader((await getJson<WalletStatus>(`/api/wallet/${me}`)).trader);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Something went wrong.";
      if (current) mark(current, "error", msg);
      setError(msg);
    } finally {
      busy.current = false;
      setRunning(false);
    }
  }, [wallet]);

  return { stages, running, error, doneTrader, run, reset };
}

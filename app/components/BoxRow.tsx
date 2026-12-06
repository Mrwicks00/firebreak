"use client";
// One copy that runs in its own box (docs/14): how much is in it, a pending top-up with its countdown, add money,
// or stop. Everything that moves money is signed in the wallet; the page only builds the request.
import { useState } from "react";
import { Button } from "@/components/ui";
import { hms, postJson, short, useChainCountdown, type BoxView, type FollowingRow } from "@/lib/api";
import { useWallet } from "@/lib/wallet";

const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export default function BoxRow({ row, box, chainNow, mine }: { row: FollowingRow; box: BoxView; chainNow: number | null; mine: boolean }) {
  const wallet = useWallet();
  const left = useChainCountdown(box.pendingTopUpUsd > 0 ? box.topUpReadyTs : null, chainNow);
  const [amount, setAmount] = useState(20);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ busy: string | null; error: string | null; note: string | null }>({ busy: null, error: null, note: null });

  async function act(kind: "box_top_up" | "box_stop") {
    if (!wallet.address) return wallet.openModal(true);
    setState({ busy: kind, error: null, note: null });
    try {
      const { transactions } = await postJson<{ transactions: { label: string; tx: string }[] }>("/api/tx/build", {
        action: kind, wallet: wallet.address, leaderTrader: row.leader, ...(kind === "box_top_up" ? { amountUsd: amount } : {}),
      });
      for (const tx of await wallet.sign(transactions.map((t) => t.tx))) await postJson("/api/tx/send", { tx });
      setState({ busy: null, error: null, note: kind === "box_stop" ? "Stopped. The box's money is back in your account." : "Added. Copying waits until your loosening delay passes." });
      setOpen(false);
    } catch (e) {
      setState({ busy: null, error: e instanceof Error ? e.message : "Something went wrong.", note: null });
    }
  }

  return (
    <li className="py-4 text-[14px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><span className="font-medium">{row.name ?? "Unclaimed profile"}</span> <span className="text-[12px] text-white/45">{short(row.leader)}</span>
          <span className="ml-2 rounded border border-[var(--color-mint)]/40 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[var(--color-mint)]">own box</span></div>
        <div className="text-[12.5px] text-white/60">{row.sizePct}% size · {row.feeBps ? `${row.feeBps / 100}% fee` : "no fee"}</div>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="glass rounded-xl p-4"><div className="text-[12px] text-white/55">In the box now</div><div className="mt-1 text-[22px] font-semibold tabular-nums">{box.equityUsd === null ? "…" : usd(box.equityUsd)}</div><div className="text-[11.5px] text-white/45">you put in {usd(box.fundedUsd)}</div></div>
        <div className="glass rounded-xl p-4"><div className="text-[12px] text-white/55">Your main account</div><div className="mt-1 text-[14.5px] font-medium">Not part of this copy</div><div className="text-[11.5px] text-white/45">{box.liquidatable ? "This box is below its margin; the main account is a separate account." : box.hasPosition ? "Has an open position in the box." : "No open position."}</div></div>
        <div className="glass rounded-xl p-4"><div className="text-[12px] text-white/55">Top-up</div>
          {box.pendingTopUpUsd > 0
            ? <><div className="mt-1 text-[14.5px] font-medium">{usd(box.pendingTopUpUsd)} waiting</div><div className="text-[11.5px] text-white/45">{left === null ? "waiting" : left > 0 ? `copying resumes in ${hms(left)}` : "ready: it applies on the next copied order"}</div></>
            : <><div className="mt-1 text-[14.5px] font-medium">None pending</div><div className="text-[11.5px] text-white/45">adding money waits 72 h</div></>}
        </div>
      </div>
      {mine && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {open ? (
            <>
              <label className="flex items-center gap-2 text-[13px] text-white/70">Add $<input aria-label="Top-up amount in dollars" type="number" min={1} step={1} value={amount} onChange={(e) => setAmount(Math.max(1, Number(e.target.value) || 1))} className="w-20 rounded-lg border border-white/20 bg-transparent px-2 py-1.5 text-white" /></label>
              <Button onClick={() => act("box_top_up")} disabled={!!state.busy}>{state.busy === "box_top_up" ? "Approve in your wallet…" : "Add to box"}</Button>
              <Button variant="ghost" onClick={() => setOpen(false)} disabled={!!state.busy}>Cancel</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setOpen(true)} disabled={!!state.busy}>Top up</Button>
              <Button variant="ghost" onClick={() => act("box_stop")} disabled={!!state.busy}>{state.busy === "box_stop" ? "Approve in your wallet…" : "Stop and bring the money back"}</Button>
            </>
          )}
        </div>
      )}
      {state.error && <p className="mt-2 text-[12.5px] text-[#ff9b9b]">{state.error}</p>}
      {state.note && <p className="mt-2 text-[12.5px] text-white/60">{state.note}</p>}
      <p className="mt-3 text-[11.5px] leading-snug text-white/40">Worst case: the box. This copy can only use what is in it, and your other money sits in a separate account. Phoenix&rsquo;s own rules decide how a box that falls below its margin is closed; we have not been able to test that part.</p>
    </li>
  );
}

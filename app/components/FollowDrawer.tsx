"use client";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Button, Portal, Tag, ease } from "@/components/ui";
import Link from "next/link";
import { short, type LeaderCard } from "@/lib/api";
import { useWallet } from "@/lib/wallet";
import { useFollowFlow } from "@/lib/follow";

export default function FollowDrawer({ leader, onClose }: { leader: LeaderCard | null; onClose: () => void }) {
  const [box, setBox] = useState(50);
  const [ratio, setRatio] = useState(50);
  const [mk, setMk] = useState<string>("");
  const name = leader ? (leader.name ?? short(leader.trader)) : "";
  const wallet = useWallet();
  const flow = useFollowFlow();
  const [weekend, setWeekend] = useState(true);
  const [step, setStep] = useState<"set" | "review">("set");

  useEffect(() => { if (leader) { setStep("set"); setMk(leader.markets[0]?.symbol ?? ""); } flow.reset(); }, [leader]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  useEffect(() => { document.body.style.overflow = leader ? "hidden" : ""; return () => { document.body.style.overflow = ""; }; }, [leader]);

  const fill = ((box - 10) / 490) * 100, fill2 = ((ratio - 10) / 190) * 100;
  return (
    <Portal><AnimatePresence>
      {leader && (
        <>
          <motion.div className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }} onClick={onClose} />
          <motion.aside role="dialog" aria-modal="true" aria-label={`Follow ${name}`} className="fixed bottom-0 right-0 top-0 z-[80] flex w-full max-w-[460px] flex-col overflow-y-auto border-l border-[var(--color-line)] bg-[#050b09] p-7 sm:p-9"
            initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }} transition={{ duration: 0.5, ease }}>
            <div className="flex items-center justify-between">
              <Tag>{step === "set" ? "Step 1 of 2" : "Step 2 of 2"}</Tag>
              <button onClick={onClose} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/15 text-white/70 transition-colors hover:border-[var(--color-mint)]/60 hover:text-white">✕</button>
            </div>
            <h2 className="mt-6 text-[34px] font-medium leading-tight tracking-tight">Follow <span className="text-mint-grad">{name}</span></h2>

            <AnimatePresence mode="wait" initial={false}>
              {step === "set" ? (
                <motion.div key="set" initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={{ duration: 0.3, ease }} className="mt-8 flex flex-1 flex-col">
                  <div className="glass rounded-2xl p-6">
                    <div className="flex items-baseline justify-between"><span className="text-[13px] text-white/60">Put in this copy&rsquo;s own box</span><span className="text-[40px] font-semibold tabular-nums text-mint-grad">${box}</span></div>
                    <input aria-label="Dollars to put in the box" type="range" min={10} max={500} step={5} value={box} onChange={(e) => setBox(+e.target.value)} className="fb-range mt-4" style={{ ["--fill" as string]: `${fill}%` }} />
                    <p className="mt-3 text-[12px] leading-snug text-white/50">This copy can only use what is in its box. The rest of your money stays in your main account, which this copy cannot touch. Worst case: the box.</p>
                  </div>
                  <div className="mt-5">
                    <div className="flex justify-between text-[13px]"><span className="text-white/60">Size vs leader</span><span className="font-medium tabular-nums">{ratio}%</span></div>
                    <input aria-label="Size ratio" type="range" min={10} max={200} step={5} value={ratio} onChange={(e) => setRatio(+e.target.value)} className="fb-range mt-3" style={{ ["--fill" as string]: `${fill2}%` }} />
                  </div>
                  <div className="mt-6"><div className="mb-2 text-[13px] text-white/60">Market to copy <span className="text-white/40">(one per box)</span></div>
                    {leader.markets.length === 0 && <p className="text-[12.5px] text-white/50">This leader hasn&rsquo;t traded any market yet, so there is nothing to copy.</p>}
                    <div className="flex flex-wrap gap-2">{leader.markets.map(({ symbol: m, logo }) => { const on = mk === m; return (
                      <button key={m} onClick={() => setMk(m)} aria-pressed={on} className={`flex items-center gap-2 rounded-lg border py-2 pl-2.5 pr-4 text-[13px] font-medium transition-all duration-300 ${on ? "border-white bg-white text-[var(--color-ink)]" : "border-white/20 text-white/70 hover:border-white/50"}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {logo && <img src={logo} alt="" width={18} height={18} className="h-[18px] w-[18px] rounded-full" />}{m}</button>); })}</div></div>
                  <button onClick={() => setWeekend(!weekend)} role="switch" aria-checked={weekend} className="glass mt-6 flex items-center justify-between rounded-xl p-4 text-left">
                    <span><span className="block text-[14px] font-medium">Weekend mode</span><span className="block text-[12px] text-white/50">Lower leverage while stock markets are closed</span></span>
                    <span className={`relative h-6 w-11 rounded-full transition-colors duration-300 ${weekend ? "bg-[var(--color-mint)]" : "bg-white/20"}`}><motion.span className="absolute top-0.5 h-5 w-5 rounded-full bg-white" animate={{ left: weekend ? 22 : 2 }} transition={{ type: "spring", stiffness: 600, damping: 38 }} /></span>
                  </button>
                  <div className="mt-auto pt-8"><Button onClick={() => setStep("review")} disabled={!mk} className="w-full">Review</Button></div>
                </motion.div>
              ) : (
                <motion.div key="review" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.3, ease }} className="mt-8 flex flex-1 flex-col">
                  <ul className="glass divide-y divide-[var(--color-line)] rounded-2xl text-[14px]">
                    {[["Box", `$${box}, moved from your account`], ["Size", `${ratio}% of ${name}`], ["Market", mk], ["Weekend mode", weekend ? "On" : "Off"], ["Leader fee", leader.feeBps === null ? "None" : `${leader.feeBps / 100}% per copied order`], ["Loosening later", "Waits 72 h"]].map(([k, v]) => (
                      <li key={k} className="flex justify-between gap-4 px-5 py-3.5"><span className="text-white/55">{k}</span><span className="text-right font-medium">{v}</span></li>))}
                  </ul>
                  <p className="mt-5 text-[12.5px] leading-relaxed text-white/55">Signing opens a separate Phoenix account just for this copy and moves the box amount into it, puts the guard on it, and starts copying. Only you can move money in or out. We never ask for a deposit; everything stays in your own Phoenix accounts.</p>
                  {flow.stages.length > 0 && (
                    <ul className="glass mt-4 divide-y divide-[var(--color-line)] rounded-xl text-[13px]" aria-live="polite">
                      {flow.stages.map((st) => (
                        <li key={st.id} className="flex items-start gap-3 px-4 py-3">
                          <span className={`mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full text-[11px] ${st.state === "done" ? "bg-[var(--color-mint)]/20 text-[var(--color-mint)]" : st.state === "error" ? "bg-[var(--color-danger)]/20 text-[var(--color-danger)]" : st.state === "doing" ? "border border-[var(--color-mint)] text-[var(--color-mint)]" : "border border-white/20 text-white/30"}`}>
                            {st.state === "done" ? "✓" : st.state === "error" ? "✕" : st.state === "doing" ? <motion.span className="h-1.5 w-1.5 rounded-full bg-[var(--color-mint)]" animate={{ opacity: [1, 0.2, 1] }} transition={{ duration: 1, repeat: Infinity }} /> : ""}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className={st.state === "todo" ? "text-white/45" : "text-white"}>{st.label}</span>
                            {st.fork && <span className="ml-2 rounded border border-white/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-white/45">local fork only</span>}
                            {st.note && <span className="mt-1 block text-[12px] text-[#ff9b9b]">{st.note}</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {flow.doneTrader && <p className="mt-4 text-[13px] text-white/70">You are now copying {name}. <Link href="/account" onClick={onClose} className="font-medium text-[var(--color-mint)] underline underline-offset-4">See it on My account</Link></p>}
                  {!wallet.address && <p className="mt-4 text-[12.5px] text-white/50">Connect a wallet to continue. Nothing is signed until you approve it in your wallet.</p>}
                  <div className="mt-auto flex gap-3 pt-8">
                    <Button variant="ghost" onClick={() => { flow.reset(); setStep("set"); }} disabled={flow.running} className="flex-1">Back</Button>
                    {!wallet.address
                      ? <Button onClick={() => wallet.openModal(true)} className="flex-[2]">Connect wallet</Button>
                      : flow.doneTrader
                        ? <Button onClick={onClose} className="flex-[2]">Done</Button>
                        : <Button onClick={() => flow.run(leader, { boxUsd: box, sizeRatioBps: ratio * 100, market: mk, weekendReduced: weekend })} disabled={flow.running || !mk} className="flex-[2]">{flow.running ? "Working…" : flow.error ? "Try again" : "Follow " + name}</Button>}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.aside>
        </>
      )}
    </AnimatePresence></Portal>
  );
}

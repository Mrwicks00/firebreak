"use client";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Button, Card, Count, Portal, Reveal, Tag, ease } from "@/components/ui";
import { FEED, LIMITS } from "@/lib/demo";

const BUDGET = 50, USED = 18.4;

function useCountdown(seconds: number) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => { const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000); return () => clearInterval(t); }, []);
  const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function Confirm({ open, title, body, action, onClose, onConfirm }: { open: boolean; title: string; body: string; action: string; onClose: () => void; onConfirm: () => void }) {
  return (
    <Portal><AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-5 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div role="alertdialog" aria-label={title} className="glass w-full max-w-[420px] rounded-2xl bg-[#050b09] p-7" initial={{ opacity: 0, y: 20, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10 }} transition={{ duration: 0.35, ease }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-[22px] font-medium">{title}</h3>
            <p className="mt-3 text-[14px] leading-relaxed text-white/65">{body}</p>
            <div className="mt-7 flex gap-3"><Button variant="ghost" onClick={onClose} className="flex-1">Cancel</Button><Button onClick={onConfirm} className="flex-1">{action}</Button></div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence></Portal>
  );
}

export default function Account() {
  const [paused, setPaused] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [modal, setModal] = useState<null | "stop" | "revoke">(null);
  const [escape, setEscape] = useState(true);
  const countdown = useCountdown(71 * 3600 + 12 * 60 + 40);
  const pct = (USED / BUDGET) * 100;
  const state = revoked ? "Revoked" : paused ? "Paused" : "Active";

  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-32 pt-44 sm:px-8 sm:pt-40">
      <Reveal className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <Tag>My account</Tag>
          <h1 className="mt-5 text-[clamp(40px,6vw,72px)] leading-[1.02] tracking-[-0.02em]">Your <span className="text-mint-grad">guard</span></h1>
        </div>
        <div className="flex gap-3">
          <Button variant="ghost" onClick={() => setModal("stop")} disabled={revoked}>{paused ? "Resume" : "Stop all"}</Button>
          <Button variant="ghost" onClick={() => setModal("revoke")} disabled={revoked} className="!border-[var(--color-danger)]/40 !text-[#ff9b9b] hover:!bg-[var(--color-danger)]/10">Revoke</Button>
        </div>
      </Reveal>

      {/* status row */}
      <div className="mt-10 grid gap-5 lg:grid-cols-[1.4fr_1fr_1fr]">
        <Reveal><Card className="p-7">
          <div className="flex items-center justify-between"><span className="text-[13px] text-white/60">Loss used vs your budget</span><Tag tone={revoked ? "danger" : paused ? "mute" : "mint"}>{state}</Tag></div>
          <div className="mt-4 flex items-baseline gap-2"><span className="text-[44px] font-semibold tabular-nums"><Count to={USED} decimals={2} prefix="$" /></span><span className="text-[16px] text-white/45">of ${BUDGET}.00 today</span></div>
          <div className="mt-5 h-2.5 overflow-hidden rounded-full bg-white/10"><motion.div className="h-full origin-left rounded-full bg-gradient-to-r from-[var(--color-mint-deep)] to-[var(--color-mint)]" initial={{ scaleX: 0 }} animate={{ scaleX: pct / 100 }} transition={{ duration: 1.4, ease, delay: 0.3 }} style={{ width: "100%" }} /></div>
          <p className="mt-3 text-[12px] text-white/50">At 100% the program refuses new risk until the window rolls. Reducing a position is never blocked.</p>
        </Card></Reveal>
        <Reveal delay={0.08}><Card className="h-full p-7"><div className="text-[13px] text-white/60">Allowed today</div><div className="mt-4 text-[44px] font-semibold tabular-nums text-mint-grad"><Count to={37} /></div><div className="mt-1 text-[12px] text-white/50">orders passed all checks</div></Card></Reveal>
        <Reveal delay={0.16}><Card className="h-full p-7"><div className="text-[13px] text-white/60">Refused today</div><div className="mt-4 text-[44px] font-semibold tabular-nums"><Count to={9} /></div><div className="mt-1 text-[12px] text-white/50">stopped before reaching the market</div></Card></Reveal>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        {/* feed */}
        <Reveal><Card className="p-7">
          <div className="flex items-center justify-between"><h2 className="text-[20px] font-medium">Order feed</h2><span className="flex items-center gap-2 text-[11px] text-white/45"><span className="h-1.5 w-1.5 rounded-full bg-[var(--color-mint)]" />from guard events</span></div>
          <ul className="mt-5 divide-y divide-[var(--color-line)]">
            {FEED.map((f, i) => (
              <motion.li key={i} initial={{ opacity: 0, x: -14 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} transition={{ duration: 0.5, ease, delay: i * 0.06 }} className="flex gap-4 py-4">
                <span className={`mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full text-[13px] ${f.ok ? "bg-[var(--color-mint)]/15 text-[var(--color-mint)]" : "bg-[var(--color-danger)]/15 text-[var(--color-danger)]"}`}>{f.ok ? "✓" : "✕"}</span>
                <div className="min-w-0 flex-1"><div className="text-[14.5px]">{f.text}</div><div className={`mt-0.5 text-[12.5px] ${f.ok ? "text-white/50" : "text-[#ff9b9b]"}`}>{f.note}</div></div>
                <span className="flex-none text-[11px] tabular-nums text-white/35">{f.t}</span>
              </motion.li>
            ))}
          </ul>
        </Card></Reveal>

        <div className="flex flex-col gap-5">
          {/* limits */}
          <Reveal delay={0.06}><Card className="p-7">
            <h2 className="text-[20px] font-medium">Limits</h2>
            <dl className="mt-4 divide-y divide-[var(--color-line)] text-[14px]">{LIMITS.map(([k, v]) => <div key={k} className="flex justify-between py-2.5"><dt className="text-white/55">{k}</dt><dd className="font-medium">{v}</dd></div>)}</dl>
            <p className="mt-3 text-[12px] text-white/45">Tightening is instant. Loosening waits.</p>
          </Card></Reveal>
          {/* pending */}
          <Reveal delay={0.12}><Card className="p-7">
            <div className="flex items-center justify-between"><h2 className="text-[20px] font-medium">Pending loosening</h2><Tag tone="mute">Queued</Tag></div>
            <p className="mt-4 text-[14px]">Max leverage <span className="text-white/50">5.0×</span> → <span className="font-medium">8.0×</span></p>
            <div className="mt-3 flex items-baseline gap-3"><span className="text-[34px] font-semibold tabular-nums text-mint-grad">{countdown}</span><span className="text-[12px] text-white/50">until it can be applied</span></div>
            <p className="mt-2 text-[12px] leading-snug text-white/45">Cancel it any time before then. This is what stops a hijacked key from quietly raising your risk.</p>
          </Card></Reveal>
        </div>
      </div>

      {/* escape hatch */}
      <Reveal className="mt-5"><Card className="grid gap-8 p-7 lg:grid-cols-[1.2fr_1fr] lg:p-9">
        <div>
          <div className="flex items-center gap-3"><h2 className="text-[24px] font-medium">Escape hatch</h2><Tag tone={escape ? "mint" : "mute"}>{escape ? "On" : "Off"}</Tag></div>
          <p className="mt-3 max-w-[520px] text-[14.5px] leading-relaxed text-white/65">If the venue&rsquo;s admin keys change in a way that puts your funds at risk, a keeper moves your collateral to your pre-registered home wallet in the same transaction, and pauses your guard. It can&rsquo;t send it anywhere else.</p>
          <button role="switch" aria-checked={escape} onClick={() => setEscape(!escape)} className="mt-6 flex items-center gap-3 text-[14px]">
            <span className={`relative h-6 w-11 rounded-full transition-colors duration-300 ${escape ? "bg-[var(--color-mint)]" : "bg-white/20"}`}><motion.span className="absolute top-0.5 h-5 w-5 rounded-full bg-white" animate={{ left: escape ? 22 : 2 }} transition={{ type: "spring", stiffness: 600, damping: 38 }} /></span>
            Escape hatch {escape ? "enabled" : "disabled"}
          </button>
        </div>
        <dl className="divide-y divide-[var(--color-line)] self-center text-[14px]">
          {[["Home wallet", "7xKe…f3Qa"], ["Changing it", "24 h minimum wait"], ["Watching", "Phoenix upgrade authority"], ["Last signal", "None"]].map(([k, v]) => <div key={k} className="flex justify-between py-3"><dt className="text-white/55">{k}</dt><dd className="font-medium">{v}</dd></div>)}
        </dl>
      </Card></Reveal>
      <p className="mt-8 text-[12px] text-white/35">Demo data. Buttons update this page only; no transaction is signed or sent in this build.</p>

      <Confirm open={modal === "stop"} title={paused ? "Resume your guard?" : "Stop all activity?"} action={paused ? "Resume" : "Stop all"}
        body={paused ? "Your agents and copy links can place orders again, within your limits." : "Pauses your guard and stops copying. Existing positions stay open and can still be reduced."}
        onClose={() => setModal(null)} onConfirm={() => { setPaused(!paused); setModal(null); }} />
      <Confirm open={modal === "revoke"} title="Revoke the guard?" action="Revoke"
        body="Takes your Phoenix account back from the guard. Agents and copy links stop working until you set it up again." onClose={() => setModal(null)} onConfirm={() => { setRevoked(true); setModal(null); }} />
    </div>
  );
}

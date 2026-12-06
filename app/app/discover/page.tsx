"use client";
import { useMemo, useState } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { Button, Card, Reveal, Sparkline, Tag, ease } from "@/components/ui";
import FollowDrawer from "@/components/FollowDrawer";
import { LEADERS, type Leader } from "@/lib/demo";

const FILTERS = ["All", "Crypto", "Stocks"] as const;
const SORTS = { ret30: "30-day return", dd: "Lowest drawdown", followers: "Followers" } as const;

export default function Discover() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [sort, setSort] = useState<keyof typeof SORTS>("ret30");
  const [target, setTarget] = useState<Leader | null>(null);

  const list = useMemo(() => {
    const l = LEADERS.filter((x) => filter === "All" || x.kind === filter);
    return [...l].sort((a, b) => (sort === "dd" ? a.dd - b.dd : b[sort] - a[sort]));
  }, [filter, sort]);

  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-32 pt-44 sm:px-8 sm:pt-40">
      <Reveal><Tag>Discover</Tag></Reveal>
      <Reveal delay={0.06}><h1 className="mt-5 text-[clamp(40px,6vw,72px)] leading-[1.02] tracking-[-0.02em]"><span className="text-mint-grad">Leaders</span> worth following</h1></Reveal>
      <Reveal delay={0.12}><p className="mt-5 max-w-[560px] text-[17px] leading-relaxed text-white/70">Every follower keeps their own guard. You pick a max loss; the program stops copying when you hit it, whatever the leader does.</p></Reveal>

      <Reveal delay={0.18}>
        <div className="mt-10 flex flex-wrap items-center justify-between gap-4">
          <LayoutGroup>
            <div className="glass flex rounded-xl p-1" role="tablist" aria-label="Market filter">
              {FILTERS.map((f) => (
                <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className="relative rounded-lg px-5 py-2.5 text-[13px] font-medium text-white/75 transition-colors hover:text-white">
                  {filter === f && <motion.span layoutId="filterpill" className="absolute inset-0 rounded-lg bg-white" transition={{ type: "spring", stiffness: 520, damping: 40 }} />}
                  <span className={`relative ${filter === f ? "text-[var(--color-ink)]" : ""}`}>{f}</span>
                </button>
              ))}
            </div>
          </LayoutGroup>
          <label className="flex items-center gap-3 text-[13px] text-white/60">
            Sort by
            <select value={sort} onChange={(e) => setSort(e.target.value as keyof typeof SORTS)} className="glass cursor-pointer rounded-lg bg-black px-3 py-2.5 text-[13px] text-white outline-none focus:border-[var(--color-mint)]/60">
              {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k} className="bg-black">{v}</option>)}
            </select>
          </label>
        </div>
      </Reveal>

      <motion.div layout className="mt-8 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        <AnimatePresence mode="popLayout">
          {list.map((l, i) => (
            <motion.div key={l.id} layout initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }} transition={{ duration: 0.5, ease, delay: i * 0.04, layout: { duration: 0.45, ease } }}>
              <Card className="flex h-full flex-col p-6">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[var(--color-mint)] to-[var(--color-mint-deep)] text-[17px] font-semibold text-[var(--color-ink)]">{l.name[0]}</div>
                    <div><div className="text-[18px] font-medium">{l.name}</div><div className="text-[12px] text-white/45">{l.handle}</div></div>
                  </div>
                  <Tag tone="mute">{l.kind}</Tag>
                </div>
                <div className="mt-6 h-14"><Sparkline data={l.curve} /></div>
                <dl className="mt-6 grid grid-cols-3 gap-3 text-[12px]">
                  <div><dt className="text-white/45">30-day</dt><dd className="mt-1 text-[20px] font-medium text-[var(--color-mint)]">+{l.ret30}%</dd></div>
                  <div><dt className="text-white/45">Max drawdown</dt><dd className="mt-1 text-[20px] font-medium">−{l.dd}%</dd></div>
                  <div><dt className="text-white/45">Risk</dt><dd className="mt-2 flex gap-1">{[1, 2, 3, 4, 5].map((n) => <span key={n} className={`h-2 w-4 rounded-sm ${n <= l.risk ? "bg-[var(--color-mint)]" : "bg-white/12"}`} />)}</dd></div>
                </dl>
                <div className="mt-6 flex items-center justify-between border-t border-[var(--color-line)] pt-5">
                  <div className="text-[12px] text-white/50"><span className="text-[15px] font-medium text-white">{l.followers.toLocaleString()}</span> followers · {l.fee}% fee</div>
                  <Button onClick={() => setTarget(l)} className="!px-5 !py-2.5">Follow</Button>
                </div>
              </Card>
            </motion.div>
          ))}
        </AnimatePresence>
      </motion.div>
      <p className="mt-10 text-[12px] text-white/35">Demo leaders. On the live fork the list comes from the leaderboard API, ranked by risk-adjusted return, not raw profit.</p>
      <FollowDrawer leader={target} onClose={() => setTarget(null)} />
    </div>
  );
}

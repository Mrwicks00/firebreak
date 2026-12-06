"use client";
import { useMemo, useState } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { Button, Card, Reveal, Sparkline, Tag, ease } from "@/components/ui";
import FollowDrawer from "@/components/FollowDrawer";
import { API, short, usePoll, type FollowingRow, type LeaderCard, type WalletStatus } from "@/lib/api";
import { useWallet } from "@/lib/wallet";

const FILTERS = ["All", "Crypto", "Stocks"] as const;
const SORTS = { ret30: "30-day return", dd: "Lowest drawdown", followers: "Followers" } as const;
const nm = (l: LeaderCard) => l.name ?? short(l.trader);

export default function Discover() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [sort, setSort] = useState<keyof typeof SORTS>("ret30");
  const [target, setTarget] = useState<LeaderCard | null>(null);
  const { data, error, loading } = usePoll<LeaderCard[]>("/api/leaders", 6000);
  const wallet = useWallet();
  const me = usePoll<WalletStatus>(wallet.address ? `/api/wallet/${wallet.address}` : null, 6000);
  const mine = usePoll<FollowingRow[]>(me.data?.registered ? `/api/following/${me.data.trader}` : null, 5000);
  const followed = new Set((mine.data ?? []).map((f) => f.leader));

  // Missing numbers sort last in either direction: "no data" is never ranked above real data.
  const list = useMemo(() => {
    const l = (data ?? []).filter((x) => filter === "All" || x.kind === filter || x.kind === "Mixed");
    const key = (x: LeaderCard) => (sort === "ret30" ? x.return30Pct : sort === "dd" ? x.drawdown30Pct : x.followers);
    return [...l].sort((a, b) => {
      const [ka, kb] = [key(a), key(b)];
      if (ka === null || kb === null) return ka === kb ? 0 : ka === null ? 1 : -1;
      return sort === "dd" ? ka - kb : kb - ka;
    });
  }, [data, filter, sort]);
  const down = !data && error === "unreachable";

  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-32 pt-44 sm:px-8 sm:pt-40">
      <Reveal><Tag>Discover</Tag></Reveal>
      <Reveal delay={0.06}><h1 className="mt-5 text-[clamp(40px,6vw,72px)] leading-[1.02] tracking-[-0.02em]"><span className="text-mint-grad">Leaders</span> worth following</h1></Reveal>
      <Reveal delay={0.12}><p className="mt-5 max-w-[560px] text-[17px] leading-relaxed text-white/70">Every copy gets its own box: a separate account holding only the money you choose. The rest of your money is not part of the copy. Worst case: the box.</p></Reveal>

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

      {down && <Card className="mt-8 p-8"><h2 className="text-[20px] font-medium">Can&rsquo;t reach the leaderboard</h2><p className="mt-2 max-w-[560px] text-[14px] text-white/60">Leaders are read from a small read-only service. Start it with <code className="rounded bg-white/10 px-1.5 py-0.5 text-[13px]">node account-server.ts</code> in <code className="rounded bg-white/10 px-1.5 py-0.5 text-[13px]">services/phoenix</code> (expected at {API}).</p></Card>}
      {!data && loading && <div className="mt-8 grid gap-5 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="glass h-[330px] animate-pulse rounded-2xl" />)}</div>}
      {data && data.length === 0 && <Card className="mt-8 p-8"><h2 className="text-[20px] font-medium">No leaders yet</h2><p className="mt-2 max-w-[560px] text-[14px] text-white/60">A trader appears here once someone follows them or they claim a profile. Nobody has on this network.</p></Card>}
      {data && data.length > 0 && list.length === 0 && <p className="mt-8 text-[14px] text-white/50">No {filter.toLowerCase()} leaders yet.</p>}
      <motion.div layout className="mt-8 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        <AnimatePresence mode="popLayout">
          {list.map((l, i) => (
            <motion.div key={l.trader} layout initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }} transition={{ duration: 0.5, ease, delay: i * 0.04, layout: { duration: 0.45, ease } }}>
              <Card className="flex h-full flex-col p-6">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[var(--color-mint)] to-[var(--color-mint-deep)] text-[17px] font-semibold text-[var(--color-ink)]">{nm(l)[0].toUpperCase()}</div>
                    <div><div className="text-[18px] font-medium">{nm(l)}</div><div className="text-[12px] text-white/45">{l.name ? short(l.trader) : "Unclaimed profile"}</div></div>
                  </div>
                  <Tag tone="mute">{l.kind}</Tag>
                </div>
                <div className="mt-6 h-14">{new Set(l.curve).size >= 2 ? <Sparkline data={l.curve} /> : <div className="flex h-full items-center text-[12px] text-white/40">{l.curve.length >= 2 ? "Equity flat so far" : "Collecting equity history…"}</div>}</div>
                <dl className="mt-6 grid grid-cols-3 gap-3 text-[12px]">
                  <div><dt className="text-white/45">30-day</dt><dd className={`mt-1 text-[20px] font-medium ${l.return30Pct === null ? "text-white/35" : l.return30Pct >= 0 ? "text-[var(--color-mint)]" : "text-[#ff9b9b]"}`}>{l.return30Pct === null ? "—" : `${l.return30Pct >= 0 ? "+" : "−"}${Math.abs(l.return30Pct).toFixed(1)}%`}</dd></div>
                  <div><dt className="text-white/45">Max drawdown</dt><dd className={`mt-1 text-[20px] font-medium ${l.drawdown30Pct === null ? "text-white/35" : ""}`}>{l.drawdown30Pct === null ? "—" : l.drawdown30Pct.toFixed(1) === "0.0" ? "0.0%" : `−${l.drawdown30Pct.toFixed(1)}%`}</dd></div>
                  <div><dt className="text-white/45">Risk</dt><dd className="mt-2 flex gap-1">{l.riskDots === null ? <span className="text-[20px] font-medium leading-none text-white/35">—</span> : [1, 2, 3, 4, 5].map((n) => <span key={n} className={`h-2 w-4 rounded-sm ${n <= (l.riskDots ?? 0) ? "bg-[var(--color-mint)]" : "bg-white/12"}`} />)}</dd></div>
                </dl>
                {!l.ranked && l.note && <p className="mt-4 text-[11.5px] leading-snug text-white/40">Not ranked yet: {l.note}.</p>}
                <div className="mt-6 flex items-center justify-between border-t border-[var(--color-line)] pt-5">
                  <div className="text-[12px] text-white/50"><span className="text-[15px] font-medium text-white">{l.followers.toLocaleString()}</span> {l.followers === 1 ? "follower" : "followers"} · {l.feeBps === null ? "no fee" : `${l.feeBps / 100}% fee`}</div>
                  {followed.has(l.trader)
                    ? <span className="inline-flex items-center gap-2 rounded-full border border-[var(--color-mint)]/40 bg-[var(--color-mint)]/10 px-5 py-2.5 text-[14px] font-medium text-[var(--color-mint)]"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 7.5l3 3 6-7" /></svg>Following</span>
                    : <Button onClick={() => setTarget(l)} className="!px-5 !py-2.5">Follow</Button>}
                </div>
              </Card>
            </motion.div>
          ))}
        </AnimatePresence>
      </motion.div>
      <p className="mt-10 max-w-[760px] text-[12px] leading-relaxed text-white/35">Live from {API.replace(/^https?:\/\//, "")}. Leaders are ranked by risk-adjusted return, not raw profit, and only after 20 trades and 14 days of history. Drawdown and the curve come from sampled account equity; a dash means there is not enough real data yet. On the local fork returns stay blank because fills carry no realized P&amp;L.</p>
      <FollowDrawer leader={target} onClose={() => setTarget(null)} />
    </div>
  );
}

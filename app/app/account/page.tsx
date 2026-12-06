"use client";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Button, Card, Count, Portal, Reveal, Tag, ease } from "@/components/ui";
import Link from "next/link";
import { API, clock, postJson, hms, short, useChainCountdown, usePoll, type AccountRef, type AccountView, type FollowingRow, type WalletStatus } from "@/lib/api";
import { useWallet } from "@/lib/wallet";
import BoxRow from "@/components/BoxRow";

function Confirm({ open, title, body, action, onClose, onConfirm, busy, error }: { open: boolean; title: string; body: string; action: string; onClose: () => void; onConfirm: () => void; busy?: boolean; error?: string | null }) {
  return (
    <Portal><AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-5 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div role="alertdialog" aria-label={title} className="glass w-full max-w-[420px] rounded-2xl bg-[#050b09] p-7" initial={{ opacity: 0, y: 20, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10 }} transition={{ duration: 0.35, ease }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-[22px] font-medium">{title}</h3>
            <p className="mt-3 text-[14px] leading-relaxed text-white/65">{body}</p>
            {error && <p role="alert" className="mt-4 text-[13px] text-[#ff9b9b]">{error}</p>}
            <div className="mt-7 flex gap-3"><Button variant="ghost" onClick={onClose} disabled={busy} className="flex-1">Cancel</Button><Button onClick={onConfirm} disabled={busy} className="flex-1">{busy ? "Check your wallet…" : action}</Button></div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence></Portal>
  );
}

export default function Account() {
  const [pick, setPick] = useState<string | null>(null);
  const [modal, setModal] = useState<null | "stop" | "revoke">(null);
  const accounts = usePoll<AccountRef[]>("/api/accounts", 15000);
  useEffect(() => { const q = new URLSearchParams(location.search).get("trader"); if (q) setPick(q); }, []);
  const wallet = useWallet();
  const mine = usePoll<WalletStatus>(wallet.address ? `/api/wallet/${wallet.address}` : null, 6000);
  // A copy runs in its own box, and each box has its own guard. So a wallet that only copies has no guard on its main
  // account: its boxes are found through the main account's copy links.
  const own = usePoll<FollowingRow[]>(mine.data?.registered ? `/api/following/${mine.data.trader}` : null, 6000);
  const boxes = (own.data ?? []).flatMap((r) => (r.box ? [r.box.child] : []));
  // A connected wallet sees its own guard first (or its first box); with none connected this lists what exists on the network.
  const trader = pick ?? (mine.data?.guard ? mine.data.trader : null) ?? boxes[0] ?? accounts.data?.[0]?.trader ?? null;
  const isBox = !!trader && boxes.includes(trader);
  const isMine = (!!mine.data?.guard && trader === mine.data.trader) || isBox;
  const other = usePoll<FollowingRow[]>(trader && !isMine ? `/api/following/${trader}` : null, 6000);
  const following = isMine ? own : other;
  const { data: v, error, loading } = usePoll<AccountView>(trader ? `/api/account/${trader}` : null, 4000);
  const pendingLeft = useChainCountdown(v?.pending && !v.pending.ready ? v.pending.readyTs : null, v?.now ?? null);
  const coolLeft = useChainCountdown(v?.cooloffUntilTs ?? null, v?.now ?? null);
  const [act, setAct] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  async function change(action: "pause" | "resume" | "revoke") {
    if (!wallet.address) return;
    setAct({ busy: true, error: null });
    try {
      const { transactions } = await postJson<{ transactions: { label: string; tx: string }[] }>("/api/tx/build", { action, wallet: wallet.address, ...(action === "revoke" ? { unfollow: (following.data ?? []).map((f) => f.leader) } : {}) });
      for (const tx of await wallet.sign(transactions.map((t) => t.tx))) await postJson("/api/tx/send", { tx });
      setAct({ busy: false, error: null });
      setModal(null);
    } catch (e) {
      setAct({ busy: false, error: e instanceof Error ? e.message : "Something went wrong." });
    }
  }
  // Only the wallet that owns the guard on screen can change it; anyone else is sent to connect.
  const ask = (m: "stop" | "revoke") => { setAct({ busy: false, error: null }); if (!wallet.address) wallet.openModal(true); else setModal(m); };
  const choose = (t: string) => { setPick(t); history.replaceState(null, "", `?trader=${t}`); };

  const down = !v && (accounts.error || error === "unreachable");
  const empty = !v && !loading && accounts.data && accounts.data.length === 0;
  const pct = v && v.loss.budgetUsd > 0 ? Math.min(100, (v.loss.usedUsd / v.loss.budgetUsd) * 100) : 0;
  const state = v?.state === "paused" ? "Paused" : v?.state === "cooloff" ? "Cool-off" : "Active";
  const tone = v?.state === "paused" ? "mute" : v?.state === "cooloff" ? "danger" : "mint";

  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-32 pt-44 sm:px-8 sm:pt-40">
      <Reveal className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <Tag>My account</Tag>
          <h1 className="mt-5 text-[clamp(40px,6vw,72px)] leading-[1.02] tracking-[-0.02em]">Your <span className="text-mint-grad">guard</span></h1>
        </div>
        <div className="flex gap-3">
          <Button variant="ghost" onClick={() => ask("stop")} disabled={!v || isBox || (!!wallet.address && !isMine)}>{v?.state === "paused" ? "Resume" : "Stop all"}</Button>
          <Button variant="ghost" onClick={() => ask("revoke")} disabled={!v || isBox || (!!wallet.address && !isMine)} className="!border-[var(--color-danger)]/40 !text-[#ff9b9b] hover:!bg-[var(--color-danger)]/10">Revoke</Button>
        </div>
      </Reveal>

      {wallet.address && v && !isMine && mine.data?.guard && <p className="mt-4 text-[12.5px] text-white/45">This is not your account, so Stop all and Revoke are off. <button onClick={() => choose(mine.data!.trader)} className="text-[var(--color-mint)] underline underline-offset-4">Switch to yours</button></p>}
      {wallet.address && mine.data && !mine.data.guard && boxes.length === 0 && (
        <p className="mt-6 text-[13px] text-white/60">Your wallet ({short(wallet.address)}) has no guard yet, so this shows other accounts on the network. <Link href="/discover" className="font-medium text-[var(--color-mint)] underline underline-offset-4">Follow a leader</Link> to set yours up.</p>
      )}
      {isMine && !isBox && <p className="mt-6 text-[13px] text-white/60">Showing your connected wallet&rsquo;s account.</p>}
      {isBox && <p className="mt-6 text-[13px] text-white/60">Showing your connected wallet&rsquo;s copy box. Stop or top up a copy from the Following card below; each copy has its own guard.{boxes.length > 1 && <> Switch box: {boxes.map((b, i) => <button key={b} onClick={() => choose(b)} className={`ml-2 rounded-md border px-2 py-0.5 text-[12px] ${b === trader ? "border-[var(--color-mint)]/50 text-[var(--color-mint)]" : "border-white/15 text-white/60"}`}>Box {i + 1}</button>)}</>}</p>}
      {accounts.data && accounts.data.length > 1 && !isMine && (
        <div className="mt-6 flex flex-wrap items-center gap-2 text-[12px]">
          <span className="text-white/45">Other accounts on this fork</span>
          {accounts.data.map((a) => <button key={a.trader} onClick={() => choose(a.trader)} className={`rounded-md border px-2.5 py-1 tabular-nums transition-colors ${a.trader === trader ? "border-[var(--color-mint)]/50 bg-[var(--color-mint)]/10 text-[var(--color-mint)]" : "border-white/15 text-white/60 hover:border-white/30"}`}>{short(a.trader)}</button>)}
        </div>
      )}

      {down && <Card className="mt-10 p-8"><h2 className="text-[20px] font-medium">Can&rsquo;t reach the account API</h2><p className="mt-2 max-w-[560px] text-[14px] text-white/60">This page reads your guard straight from chain state through a small read-only service. Start it with <code className="rounded bg-white/10 px-1.5 py-0.5 text-[13px]">node account-server.ts</code> in <code className="rounded bg-white/10 px-1.5 py-0.5 text-[13px]">services/phoenix</code> (expected at {API}).</p></Card>}
      {empty && <Card className="mt-10 p-8"><h2 className="text-[20px] font-medium">No guarded account yet</h2><p className="mt-2 max-w-[560px] text-[14px] text-white/60">Nothing on this network has set up a guard. Once an account runs <code className="rounded bg-white/10 px-1.5 py-0.5 text-[13px]">init_limits</code>, it shows up here.</p></Card>}
      {!v && !down && !empty && <div className="mt-10 grid gap-5 lg:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="glass h-[190px] animate-pulse rounded-2xl" />)}</div>}
      {error && error !== "unreachable" && !v && <Card className="mt-10 p-8"><p className="text-[14px] text-[#ff9b9b]">{error}</p></Card>}

      {v && <>
      {v.state === "cooloff" && coolLeft !== null && (
        <Reveal className="mt-8"><div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--color-danger)]/35 bg-[var(--color-danger)]/10 px-6 py-4">
          <p className="text-[14px]"><span className="font-medium text-[#ff9b9b]">Cool-off running.</span> <span className="text-white/70">No new risk is accepted; reducing a position still works.</span></p>
          <span className="text-[20px] font-semibold tabular-nums">{hms(coolLeft)}</span>
        </div></Reveal>
      )}
      {v.liquidatable && <p className="mt-4 text-[13px] text-[#ff9b9b]">Phoenix reports this account as liquidatable right now.</p>}

      {/* status row */}
      <div className="mt-8 grid gap-5 lg:grid-cols-[1.4fr_1fr_1fr]">
        <Reveal><Card className="p-7">
          <div className="flex items-center justify-between"><span className="text-[13px] text-white/60">Loss used vs your budget</span><Tag tone={tone}>{state}</Tag></div>
          <div className="mt-4 flex items-baseline gap-2"><span className="text-[44px] font-semibold tabular-nums"><Count to={v.loss.usedUsd} decimals={2} prefix="$" /></span><span className="text-[16px] text-white/45">of ${v.loss.budgetUsd.toLocaleString("en-US", { maximumFractionDigits: v.loss.budgetUsd < 1 ? 6 : 2 })} this window</span></div>
          <div className="mt-5 h-2.5 overflow-hidden rounded-full bg-white/10"><motion.div className="h-full origin-left rounded-full bg-gradient-to-r from-[var(--color-mint-deep)] to-[var(--color-mint)]" initial={{ scaleX: 0 }} animate={{ scaleX: pct / 100 }} transition={{ duration: 1.2, ease }} style={{ width: "100%" }} /></div>
          <p className="mt-3 text-[12px] text-white/50">{v.equityUsd === null ? "Live equity unavailable right now." : `Account equity $${v.equityUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })}. `}{v.loss.windowOpen ? "At 100% the program refuses new risk until the window rolls. Reducing a position is never blocked." : "No window is running; it starts with the next order."}</p>
        </Card></Reveal>
        <Reveal delay={0.08}><Card className="h-full p-7"><div className="text-[13px] text-white/60">Allowed</div><div className="mt-4 text-[44px] font-semibold tabular-nums text-mint-grad"><Count to={v.counters.allowed} /></div><div className="mt-1 text-[12px] text-white/50">orders passed all checks, all time</div></Card></Reveal>
        <Reveal delay={0.16}><Card className="h-full p-7"><div className="text-[13px] text-white/60">Refused</div><div className="mt-4 text-[44px] font-semibold tabular-nums"><Count to={v.counters.refused} /></div><div className="mt-1 text-[12px] text-white/50">stopped before reaching the market, all time</div></Card></Reveal>
      </div>

      <Reveal><Card className="mt-5 p-7">
        <div className="flex items-center justify-between"><h2 className="text-[20px] font-medium">Following</h2><span className="text-[11px] text-white/45">{following.data?.length ?? 0} active</span></div>
        {following.data && following.data.length > 0 ? (
          <ul className="mt-4 divide-y divide-[var(--color-line)]">
            {following.data.map((f) => f.box
              ? <BoxRow key={f.leader} row={f} box={f.box} chainNow={v?.now ?? null} mine={isMine} />
              : (
              <li key={f.leader} className="flex flex-wrap items-center justify-between gap-3 py-3.5 text-[14px]">
                <div><span className="font-medium">{f.name ?? "Unclaimed profile"}</span> <span className="text-[12px] text-white/45">{short(f.leader)}</span></div>
                <div className="text-[12.5px] text-white/60">{f.sizePct}% size · max loss ${f.maxLossUsd.toLocaleString()} · {f.feeBps ? `${f.feeBps / 100}% fee` : "no fee"} · shares your main account</div>
              </li>
            ))}
          </ul>
        ) : <p className="mt-3 text-[13.5px] text-white/55">Not copying anyone. <Link href="/discover" className="font-medium text-[var(--color-mint)] underline underline-offset-4">Find a leader</Link></p>}
      </Card></Reveal>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        {/* feed */}
        <Reveal><Card className="p-7">
          <div className="flex items-center justify-between"><h2 className="text-[20px] font-medium">Order feed</h2><span className="flex items-center gap-2 text-[11px] text-white/45"><span className="h-1.5 w-1.5 rounded-full bg-[var(--color-mint)]" />from guard events</span></div>
          {v.feed.length === 0 ? <p className="mt-6 text-[14px] text-white/50">No guard events yet for this account.</p> : (
          <ul className="mt-5 divide-y divide-[var(--color-line)]">
            {v.feed.map((f, i) => (
              <li key={`${f.ts}-${i}`} className="flex gap-4 py-4">
                <span className={`mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full text-[13px] ${f.ok ? "bg-[var(--color-mint)]/15 text-[var(--color-mint)]" : "bg-[var(--color-danger)]/15 text-[var(--color-danger)]"}`}>{f.ok ? "✓" : "✕"}</span>
                <div className="min-w-0 flex-1"><div className="text-[14.5px]">{f.text}</div>{f.note && <div className={`mt-0.5 text-[12.5px] ${f.ok ? "text-white/50" : "text-[#ff9b9b]"}`}>{f.note}</div>}</div>
                <span className="flex-none text-[11px] tabular-nums text-white/35">{clock(f.ts)}</span>
              </li>
            ))}
          </ul>)}
        </Card></Reveal>

        <div className="flex flex-col gap-5">
          {/* limits */}
          <Reveal delay={0.06}><Card className="p-7">
            <h2 className="text-[20px] font-medium">Limits</h2>
            <dl className="mt-4 divide-y divide-[var(--color-line)] text-[14px]">{v.limits.map(([k, val]) => <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="text-white/55">{k}</dt><dd className="text-right font-medium">{val}</dd></div>)}</dl>
            <p className="mt-3 text-[12px] text-white/45">Tightening is instant. Loosening waits.</p>
          </Card></Reveal>
          {/* pending */}
          <Reveal delay={0.12}><Card className="p-7">
            <div className="flex items-center justify-between"><h2 className="text-[20px] font-medium">Pending loosening</h2><Tag tone="mute">{v.pending ? (v.pending.ready ? "Ready" : "Queued") : "None"}</Tag></div>
            {v.pending ? <>
              <p className="mt-4 text-[14px]">{v.pending.label} <span className="text-white/50">{v.pending.from}</span> → <span className="font-medium">{v.pending.to}</span></p>
              {v.pending.ready ? <p className="mt-3 text-[14px] text-mint-grad">The wait is over: it can be applied now.</p>
                : <div className="mt-3 flex items-baseline gap-3"><span className="text-[34px] font-semibold tabular-nums text-mint-grad">{pendingLeft === null ? "—" : hms(pendingLeft)}</span><span className="text-[12px] text-white/50">until it can be applied</span></div>}
              <p className="mt-2 text-[12px] leading-snug text-white/45">Cancel it any time before then. This is what stops a hijacked key from quietly raising your risk.</p>
            </> : <p className="mt-4 text-[14px] text-white/55">Nothing is waiting. Any loosening you queue shows up here with its countdown.</p>}
          </Card></Reveal>
        </div>
      </div>

      {/* escape hatch */}
      <Reveal className="mt-5"><Card className="grid gap-8 p-7 lg:grid-cols-[1.2fr_1fr] lg:p-9">
        <div>
          <div className="flex items-center gap-3"><h2 className="text-[24px] font-medium">Escape hatch</h2><Tag tone={v.escape ? "mint" : "mute"}>{v.escape ? "On" : "Off"}</Tag></div>
          <p className="mt-3 max-w-[520px] text-[14.5px] leading-relaxed text-white/65">If the venue&rsquo;s admin keys change in a way that puts your funds at risk, a keeper moves your collateral to your pre-registered home wallet in the same transaction, and pauses your guard. It can&rsquo;t send it anywhere else.</p>
          {!v.escape && <p className="mt-4 text-[13px] text-white/50">This account hasn&rsquo;t opted in. Switching it on needs your wallet.</p>}
        </div>
        {v.escape ? <dl className="divide-y divide-[var(--color-line)] self-center text-[14px]">
          {([["Home wallet", short(v.escape.home)], ["Changing it", `${Math.round(v.escape.homeDelaySecs / 3600)} h minimum wait`], ["Queued change", v.escape.pendingHome ? `${short(v.escape.pendingHome)}` : "None"]] as const).map(([k, val]) => <div key={k} className="flex justify-between py-3"><dt className="text-white/55">{k}</dt><dd className="font-medium">{val}</dd></div>)}
        </dl> : <div />}
      </Card></Reveal>
      <p className="mt-8 text-[12px] text-white/35">Live from {API.replace(/^https?:\/\//, "")}, refreshed every few seconds. The buttons above need a connected wallet to sign; none is connected in this build, so nothing is sent.</p>
      </>}

      <Confirm open={modal === "stop"} busy={act.busy} error={act.error} title={v?.state === "paused" ? "Queue resuming?" : "Stop all activity?"} action={v?.state === "paused" ? "Queue resume" : "Stop all"}
        body={v?.state === "paused"
          ? `Resuming is a loosening, so it waits out your loosening delay before it takes effect. You can cancel it until then. Your wallet will ask you to approve.`
          : "Pauses your guard right now: agents and copy links can't open new risk. Positions stay open and can still be reduced. Your wallet will ask you to approve."}
        onClose={() => setModal(null)} onConfirm={() => change(v?.state === "paused" ? "resume" : "pause")} />
      <Confirm open={modal === "revoke"} busy={act.busy} error={act.error} title="Revoke the guard?" action="Revoke"
        body="Pauses the guard, closes the copy engine's registration, then hands your Phoenix account back to your wallet. This takes two approvals in your wallet. Your funds never moved." onClose={() => setModal(null)} onConfirm={() => change("revoke")} />
    </div>
  );
}

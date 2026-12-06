import Link from "next/link";
import { Button, Card, Count, Reveal, Sparkline, Tag } from "@/components/ui";
import Pipeline from "@/components/Pipeline";
import { Phone, Tablet, TintedPhoto } from "@/components/Devices";
import { MARKETS } from "@/lib/demo";

const curves: Record<string, number[]> = {
  BTC: [3, 5, 4, 7, 6, 9, 8, 11], SOL: [4, 3, 6, 5, 8, 7, 10, 9], NVDA: [2, 4, 5, 5, 7, 8, 8, 10],
  XAU: [5, 5, 6, 6, 7, 7, 8, 8], TSLA: [6, 4, 7, 5, 8, 6, 9, 10], ETH: [3, 4, 3, 6, 5, 8, 9, 8],
};

export default function Home() {
  return (
    <>
      {/* HERO */}
      <section className="mx-auto grid min-h-[100svh] max-w-[1240px] items-center gap-10 px-5 pb-10 pt-40 sm:px-8 lg:grid-cols-[1.05fr_1fr] lg:pt-32">
        <div>
          <Reveal><Tag>Solana · Phoenix perps · on-chain guard</Tag></Reveal>
          <Reveal delay={0.08}>
            <h1 className="mt-6 text-[clamp(40px,6.4vw,76px)] font-normal leading-[1.02] tracking-[-0.02em]">
              Limits your agent<br /><span className="text-mint-grad">ca</span>n&rsquo;t break.
            </h1>
          </Reveal>
          <Reveal delay={0.16}>
            <p className="mt-6 max-w-[520px] text-[17px] leading-relaxed text-white/75">
              Firebreak checks every Phoenix order against rules you set, inside the transaction, before it reaches the market. It never holds your funds and can only ever pay out to your own wallet.
            </p>
          </Reveal>
          <Reveal delay={0.24} className="mt-9 flex flex-wrap gap-3">
            <Button href="/discover">Start copying</Button>
            <Button href="/account" variant="ghost">View my account</Button>
          </Reveal>
          <Reveal delay={0.32}>
            <dl className="mt-12 flex gap-10 text-[13px] text-white/60">
              {[["8", "checks per order"], ["0", "funds held by Firebreak"], ["72 h", "wait to loosen a limit"]].map(([a, b]) => (
                <div key={b}><dt className="text-[28px] font-medium text-white">{a}</dt><dd className="mt-1 max-w-[110px] leading-snug">{b}</dd></div>
              ))}
            </dl>
          </Reveal>
        </div>
        <Reveal delay={0.2} y={30}><div className="mx-auto w-full max-w-[600px]"><Pipeline /></div></Reveal>
      </section>

      {/* MARKET TILES */}
      <section className="mx-auto max-w-[1240px] px-5 pb-28 sm:px-8">
        <Reveal>
          <div className="glass grid grid-cols-2 overflow-hidden rounded-2xl sm:grid-cols-3 lg:grid-cols-6">
            {MARKETS.map((m, i) => (
              <div key={m.sym} className="sheen group relative border-b border-r border-[var(--color-line)] p-5 transition-colors duration-500 hover:bg-white/[0.04] [&:nth-child(2n)]:border-r-0 sm:[&:nth-child(2n)]:border-r sm:[&:nth-child(3n)]:border-r-0 lg:[&:nth-child(3n)]:border-r lg:[&:nth-child(6n)]:border-r-0 [&:nth-last-child(-n+2)]:border-b-0 sm:[&:nth-last-child(-n+3)]:border-b-0 lg:border-b-0">
                <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full border border-[var(--color-line)] bg-black/50 transition-transform duration-500 group-hover:scale-110">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={m.logo} alt={`${m.name} logo`} width={30} height={30} className="h-[30px] w-[30px]" />
                </div>
                <div className="h-8"><Sparkline data={curves[m.sym]} w={120} h={32} /></div>
                <div className="mt-3 text-[14px]">{m.name}</div>
                <div className="mt-0.5 text-[11px] text-white/45">{m.kind} perp</div>
                <span className="absolute right-4 top-4 text-[10px] text-white/30">0{i + 1}</span>
              </div>
            ))}
          </div>
        </Reveal>
      </section>

      {/* SHOWCASE */}
      <section id="how" className="mx-auto max-w-[1240px] px-5 pb-32 sm:px-8">
        <Reveal><h2 className="max-w-[640px] text-[clamp(30px,4.2vw,52px)] leading-[1.06] tracking-[-0.015em]">Rules in one place.<br /><span className="text-white/55">Enforced where it counts.</span></h2></Reveal>
        <div className="relative mt-14 grid items-end gap-8 lg:grid-cols-[1fr_300px]">
          <Reveal y={40}><Tablet /></Reveal>
          <Reveal y={60} delay={0.15}><div className="lg:-ml-24 lg:mb-[-40px]"><Phone /></div></Reveal>
        </div>
      </section>

      {/* THREE CARDS */}
      <section className="mx-auto max-w-[1240px] px-5 pb-32 sm:px-8">
        <div className="grid gap-5 md:grid-cols-3">
          {[
            ["Limits you set", "Markets, order size, position cap, price band, leverage and a daily loss budget. Tighten any of them instantly. Loosening waits, so a hijacked agent can't undo your safety.", "Read the checks"],
            ["Copy trading that pays", "Mirror a leader at your own size, capped by a max loss you choose. The leader's fee is paid by the program on every copied order, so earning is part of the design.", "Find a leader"],
            ["An exit you control", "Turn on the escape hatch and a keeper can move your collateral to your own pre-registered wallet if the venue's admin keys change. It can't go anywhere else.", "See how it works"],
          ].map(([t, b, c], i) => (
            <Reveal key={t} delay={i * 0.1}>
              <Card className="flex h-full flex-col p-7">
                <div className="mb-6 flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--color-mint)]/10 text-[var(--color-mint)] ring-1 ring-[var(--color-mint)]/25">
                  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={["M4 5h12M4 10h8M4 15h5", "M3 14l4-5 3 3 6-7", "M10 3l6 3v4c0 4-3 6-6 7-3-1-6-3-6-7V6z"][i]} /></svg>
                </div>
                <h3 className="text-[22px] font-medium">{t}</h3>
                <p className="mt-3 flex-1 text-[14.5px] leading-relaxed text-white/65">{b}</p>
                <Link href={i === 1 ? "/discover" : "/account"} className="mt-6 text-[14px] font-medium text-[var(--color-mint)] transition-transform hover:translate-x-1">{c} →</Link>
              </Card>
            </Reveal>
          ))}
        </div>
      </section>

      {/* PROOF BAND */}
      <section className="mx-auto max-w-[1240px] px-5 pb-28 sm:px-8">
        <Reveal>
          <div className="relative overflow-hidden rounded-3xl border border-[var(--color-line)]">
            <TintedPhoto src="/img/chart.jpg" alt="A trading chart with indicators" className="absolute inset-0" />
            <div className="absolute inset-0 bg-gradient-to-r from-black via-black/70 to-black/10" />
            <div className="relative grid gap-10 p-8 sm:p-14 lg:grid-cols-[1.2fr_1fr]">
              <div>
                <Tag tone="mute">Verify it yourself</Tag>
                <h2 className="mt-5 text-[clamp(28px,3.8vw,46px)] leading-[1.06] tracking-[-0.015em]">Don&rsquo;t trust us.<br />Replay the proofs.</h2>
                <p className="mt-4 max-w-[460px] text-[15px] leading-relaxed text-white/70">Every claim here is a test you can run against a local copy of mainnet, with no keys and no money: an allowed order, each refusal code, weekend mode, revoke, and the escape exit.</p>
                <div className="mt-7 flex gap-3"><Button href="/account" variant="light">See live checks</Button></div>
              </div>
              <dl className="grid grid-cols-2 gap-4 self-end">
                {[[<Count key="a" to={183} />, "automated tests, each check proved to pass and to refuse"], [<Count key="b" to={8} />, "checks on every risk-adding order"], [<Count key="c" to={1} suffix=" tx" />, "to exit to your own wallet"], [<Count key="d" to={24} suffix=" h" />, "minimum wait to change that wallet"]].map(([n, l], i) => (
                  <div key={i} className="glass rounded-xl p-4"><dt className="text-[30px] font-medium tabular-nums text-mint-grad">{n}</dt><dd className="mt-1 text-[12px] leading-snug text-white/60">{l}</dd></div>
                ))}
              </dl>
            </div>
          </div>
        </Reveal>
        <p className="mt-10 text-center text-[12px] text-white/35">Firebreak is hackathon software running on a local mainnet fork. Demo data shown. Photos from Pexels (free licence).</p>
      </section>
    </>
  );
}

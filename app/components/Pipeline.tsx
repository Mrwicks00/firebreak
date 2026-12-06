"use client";
import { useEffect, useState } from "react";
import { CHECKS } from "@/lib/demo";

// An illustration (not live orders): plays an order through the guard's checks. Two scripted runs alternate: one passes all 8, one is refused at the price band.
const RUNS = [
  { label: "Agent: buy 0.02 BTC", stopAt: -1, verdict: "Allowed · event emitted" },
  { label: "Agent: buy SOL 4% off the mark", stopAt: 3, verdict: "Refused 6006 · order reverted" },
] as const;

const W = 580, SK = 22, BW = 300, BH = 50, GAP = 12, X0 = 14, DX = 26, Y0 = 56;

export default function Pipeline() {
  const [run, setRun] = useState(0);
  const [step, setStep] = useState(-1); // -1 = order arriving, 0..7 = checking, 8 = verdict
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setStep(8); return; }
    const t = setTimeout(() => {
      const r = RUNS[run];
      const last = r.stopAt >= 0 ? r.stopAt + 1 : 8;
      if (step < last) setStep(step + 1);
      else { setRun((run + 1) % RUNS.length); setStep(-1); }
    }, step === last(run) ? 2200 : step === -1 ? 700 : 520);
    return () => clearTimeout(t);
  }, [step, run]);

  const r = RUNS[run];
  const refusedIdx = r.stopAt;
  const H = Y0 + CHECKS.length * (BH + GAP) + 70;

  return (
    <div className="relative w-full select-none" role="img" aria-label="An order passing through the guard's eight checks, or refused at one of them">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible">
        <defs>
          <filter id="glow" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="6" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
        </defs>
        {/* incoming order chip */}
        <g style={{ transition: "opacity .4s", opacity: step === -1 ? 1 : 0.55 }}>
          <rect x={X0} y={4} width={BW - 20} height={34} rx={9} fill="rgba(255,255,255,.06)" stroke="rgba(255,255,255,.22)" />
          <text x={X0 + 16} y={27} fill="#fff" fontSize="16" fontWeight="500">{r.label}</text>
        </g>
        {CHECKS.map((c, i) => {
          const x = X0 + i * DX, y = Y0 + i * (BH + GAP);
          const pts = `${x + SK},${y} ${x + BW},${y} ${x + BW - SK},${y + BH} ${x},${y + BH}`;
          const refused = i === refusedIdx && step > i;
          const afterRefusal = refusedIdx >= 0 && i > refusedIdx && step > refusedIdx; // the guard stopped: nothing after the refusal runs
          const current = !afterRefusal && (step === i || hover === i);
          const passed = step > i && !(refusedIdx >= 0 && i >= refusedIdx) || (step >= 8 && refusedIdx < 0);
          const dim = refusedIdx >= 0 && step > refusedIdx && i > refusedIdx;
          const stroke = refused ? "#ff6b6b" : current ? "#22f2c4" : passed ? "rgba(34,242,196,.55)" : "rgba(120,255,214,.22)";
          return (
            <g key={c.n} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} style={{ transition: "opacity .45s", opacity: dim ? 0.3 : 1, cursor: "default" }}>
              <polygon points={pts} fill={refused ? "rgba(255,107,107,.1)" : current ? "rgba(34,242,196,.12)" : "rgba(255,255,255,.02)"} stroke={stroke} strokeWidth={current || refused ? 1.6 : 1}
                filter={current && !refused ? "url(#glow)" : undefined} style={{ transition: "stroke .35s, fill .35s" }} />
              <text x={x + BW / 2 + 2} y={y + BH / 2 + 5} textAnchor="middle" fontSize="18" fill={refused ? "#ff9b9b" : "#fff"} fontWeight={current ? 600 : 400} style={{ transition: "fill .3s" }}>{c.n}. {c.name}</text>
              <text x={x + BW - SK - 6} y={y + 17} textAnchor="end" fontSize="12" fill={refused ? "#ff9b9b" : "rgba(34,242,196,.8)"} style={{ transition: "opacity .3s", opacity: current || refused ? 1 : 0 }}>{c.code}</text>
              {passed && <path d={`M${x + SK + 14},${y + BH / 2} l5,5 l9,-10`} fill="none" stroke="#22f2c4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
            </g>
          );
        })}
        {/* verdict */}
        <g style={{ transition: "opacity .5s, transform .5s", opacity: step >= (refusedIdx >= 0 ? refusedIdx + 1 : 8) ? 1 : 0, transform: `translateY(${step >= (refusedIdx >= 0 ? refusedIdx + 1 : 8) ? 0 : 8}px)` }}>
          <rect x={X0 + 6} y={H - 52} width={BW + 40} height={38} rx={10} fill={refusedIdx >= 0 ? "rgba(255,107,107,.12)" : "rgba(34,242,196,.14)"} stroke={refusedIdx >= 0 ? "#ff6b6b" : "#22f2c4"} />
          <text x={X0 + 26} y={H - 28} fontSize="17" fontWeight="600" fill={refusedIdx >= 0 ? "#ff9b9b" : "#22f2c4"}>{r.verdict}</text>
        </g>
      </svg>
    </div>
  );
}
function last(run: number) { const r = RUNS[run]; return r.stopAt >= 0 ? r.stopAt + 1 : 8; }

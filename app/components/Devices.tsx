"use client";
import Image from "next/image";
import { useState } from "react";
import { motion } from "motion/react";
import { Tag } from "@/components/ui";

/** Photo with a green duotone so any stock image sits inside the palette. */
export function TintedPhoto({ src, alt, className = "relative", priority = false }: { src: string; alt: string; className?: string; priority?: boolean }) {
  return (
    <div className={`overflow-hidden ${className}`}>
      <Image src={src} alt={alt} fill sizes="(max-width: 1024px) 100vw, 900px" priority={priority} className="object-cover [filter:grayscale(1)_contrast(1.15)_brightness(.8)]" />
      <div className="absolute inset-0 mix-blend-color" style={{ background: "linear-gradient(135deg,#0a8f6c,#22f2c4)" }} />
      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-black/50" />
    </div>
  );
}

export function Tablet() {
  return (
    <div className="relative rounded-[34px] border border-white/10 bg-[#0b0b0b] p-[14px] shadow-[0_60px_120px_-30px_rgba(0,0,0,.9),0_0_0_1px_rgba(255,255,255,.04)]">
      <div className="relative aspect-[16/10] overflow-hidden rounded-[22px] bg-black">
        <TintedPhoto src="/img/devices.jpg" alt="Trading charts on a tablet and a monitor" className="absolute inset-0" />
        <div className="absolute inset-0 p-5 sm:p-8">
          <div className="flex items-center justify-between text-[11px] text-white/70">
            <span className="font-semibold text-white">Firebreak</span>
            <span className="glass rounded-md px-2 py-1">Guard active · 8 checks</span>
          </div>
          <motion.div className="glass absolute bottom-5 left-5 right-5 rounded-xl p-4 sm:bottom-8 sm:left-8 sm:right-auto sm:w-[58%]" initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.8, delay: 0.3, ease: [0.22, 1, 0.36, 1] }}>
            <div className="mb-2 flex items-center gap-2"><Tag tone="danger">Refused</Tag><span className="text-[11px] text-white/60">just now</span></div>
            <p className="text-[15px] font-medium leading-snug">Example: blocked, outside your price band</p>
            <p className="mt-1 text-[12px] text-white/60">An agent asks for SOL far from the mark. The order reverted and a refusal event was written on-chain.</p>
          </motion.div>
        </div>
      </div>
    </div>
  );
}

export function Phone() {
  const [loss, setLoss] = useState(50);
  const fill = ((loss - 10) / (500 - 10)) * 100;
  return (
    <div className="relative mx-auto w-[260px] rounded-[40px] border border-white/15 bg-[#080808] p-[9px] shadow-[0_50px_100px_-20px_rgba(0,0,0,.95)]">
      <div className="relative overflow-hidden rounded-[32px] bg-gradient-to-b from-[#06130f] to-black px-4 pb-5 pt-9">
        <div className="absolute left-1/2 top-2.5 h-5 w-20 -translate-x-1/2 rounded-full bg-black ring-1 ring-white/10" />
        <div className="flex items-center justify-between text-[11px]"><span className="font-semibold">Firebreak</span><span className="rounded-md bg-[var(--color-mint)] px-2 py-1 font-semibold text-[var(--color-ink)]">Follow</span></div>
        <h4 className="mt-5 text-[26px] font-medium leading-none text-mint-grad">Its own box</h4>
        <p className="mt-2 text-[11px] leading-snug text-white/65">Each copy gets a separate account with only the money you put in. Worst case: the box.</p>
        <div className="mt-5 text-[34px] font-semibold tabular-nums">${loss}</div>
        <input aria-label="Dollars in the box" type="range" min={10} max={500} step={5} value={loss} onChange={(e) => setLoss(+e.target.value)} className="fb-range mt-3" style={{ ["--fill" as string]: `${fill}%` }} />
        <div className="mt-4 flex flex-wrap gap-1.5">
          {["BTC", "SOL", "Weekend mode on"].map((c) => <span key={c} className="rounded-md bg-white px-2 py-1 text-[10px] font-medium text-[var(--color-ink)]">{c}</span>)}
        </div>
        <div className="glass mt-5 rounded-xl p-3 text-[11px] text-white/70">Takes effect now. Loosening later waits 72 h.</div>
      </div>
    </div>
  );
}

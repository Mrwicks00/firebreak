"use client";
import Link from "next/link";
import { motion, useInView, useMotionValue, useSpring } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export const ease = [0.22, 1, 0.36, 1] as const;

/** Fade-and-rise when scrolled into view, once. Transform/opacity only. */
export function Reveal({ children, delay = 0, y = 22, className = "" }: { children: React.ReactNode; delay?: number; y?: number; className?: string }) {
  return (
    <motion.div className={className} initial={{ opacity: 0, y }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-60px" }} transition={{ duration: 0.7, delay, ease }}>
      {children}
    </motion.div>
  );
}

type BtnProps = { href?: string; onClick?: () => void; children: React.ReactNode; variant?: "mint" | "ghost" | "light"; className?: string; disabled?: boolean };
export function Button({ href, onClick, children, variant = "mint", className = "", disabled }: BtnProps) {
  const base = "inline-flex items-center justify-center gap-2 rounded-lg px-6 py-3.5 text-[14px] font-semibold transition-all duration-300 will-change-transform hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-40 disabled:pointer-events-none";
  const v = {
    mint: "bg-[var(--color-mint)] text-[var(--color-ink)] shadow-[0_8px_30px_-8px_rgba(34,242,196,.6)] hover:shadow-[0_12px_40px_-8px_rgba(34,242,196,.8)]",
    ghost: "border border-white/25 bg-white/[0.03] text-white hover:border-[var(--color-mint)]/60 hover:bg-white/[0.07]",
    light: "bg-white text-[var(--color-ink)] hover:bg-white/90",
  }[variant];
  const cls = `${base} ${v} ${className}`;
  return href ? <Link href={href} className={cls}>{children}</Link> : <button onClick={onClick} disabled={disabled} className={cls}>{children}</button>;
}

/** Card with a cursor-follow sheen. */
export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`glass sheen rounded-2xl ${className}`}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
        e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
      }}
    >
      {children}
    </div>
  );
}

/** Number that counts up when it enters the viewport. */
export function Count({ to, decimals = 0, prefix = "", suffix = "" }: { to: number; decimals?: number; prefix?: string; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const mv = useMotionValue(0);
  const sp = useSpring(mv, { stiffness: 70, damping: 18 });
  const inView = useInView(ref, { once: true });
  useEffect(() => { if (inView) mv.set(to); }, [inView, mv, to]);
  useEffect(() => sp.on("change", (v) => { if (ref.current) ref.current.textContent = `${prefix}${v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`; }), [sp, decimals, prefix, suffix]);
  return <span ref={ref}>{prefix}0{suffix}</span>;
}

export const Tag = ({ children, tone = "mint" }: { children: React.ReactNode; tone?: "mint" | "mute" | "danger" }) => (
  <span className={`inline-flex items-center rounded-md border px-2 py-1 text-[10px] font-semibold uppercase tracking-wider ${tone === "mint" ? "border-[var(--color-mint)]/30 bg-[var(--color-mint)]/10 text-[var(--color-mint)]" : tone === "danger" ? "border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 text-[var(--color-danger)]" : "border-white/15 bg-white/5 text-white/70"}`}>{children}</span>
);

export function Sparkline({ data, w = 220, h = 56, color = "#22f2c4" }: { data: number[]; w?: number; h?: number; color?: string }) {
  const min = Math.min(...data), max = Math.max(...data);
  const pts = data.map((v, i) => [(i / (data.length - 1)) * w, h - 4 - ((v - min) / (max - min || 1)) * (h - 8)] as const);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const id = `sg${data.join("").slice(0, 8)}${w}`;
  return (
    <svg width="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden className="overflow-visible">
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".28" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <motion.path d={`${d} L${w},${h} L0,${h} Z`} fill={`url(#${id})`} initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} transition={{ duration: 1, delay: 0.4 }} />
      <motion.path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" initial={{ pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }} transition={{ duration: 1.3, ease }} />
    </svg>
  );
}

/** Renders overlays on <body> so they sit above the fixed header (the page content has its own stacking context). */
export function Portal({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? createPortal(children, document.body) : null;
}

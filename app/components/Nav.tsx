"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";
import { usePoll, type AccountRef } from "@/lib/api";
import WalletButton from "@/components/WalletButton";

const LINKS = [
  { href: "/", label: "Product" },
  { href: "/discover", label: "Discover" },
  { href: "/agents", label: "Agents" },
  { href: "/account", label: "My account" },
];

export function Logo({ className = "" }: { className?: string }) {
  return (
    <Link href="/" className={`flex items-center gap-2 text-[22px] font-semibold tracking-tight ${className}`} aria-label="Firebreak home">
      <svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden>
        <path d="M13 2c1 4 6 6 6 12a6 6 0 0 1-12 0c0-2 1-3.5 2-4.5.2 1.6 1 2.6 2 3C10.5 8 12 6 13 2Z" fill="#22f2c4" />
        <path d="M3 22h20" stroke="#22f2c4" strokeWidth="2" strokeLinecap="round" />
      </svg>
      Firebreak
    </Link>
  );
}

export default function Nav() {
  const path = usePathname();
  // Account and Discover read live data; the product page is static, with illustrations labelled as such.
  const onLive = path.startsWith("/account") || path.startsWith("/discover") || path.startsWith("/agents");
  const api = usePoll<AccountRef[]>(onLive ? "/api/accounts" : null, 10000);
  const status: "live" | "offline" | "demo" = !onLive ? "demo" : api.data ? "live" : api.error ? "offline" : "demo";
  return (
    <header className="fixed inset-x-0 top-0 z-50">
      <div className="mx-auto flex max-w-[1240px] items-center justify-between px-5 py-5 sm:px-8">
        <Logo />
        <nav className="glass hidden rounded-xl p-1 sm:flex" aria-label="Main">
          {LINKS.map((l) => {
            const active = l.href === "/" ? path === "/" : path.startsWith(l.href);
            return (
              <Link key={l.href} href={l.href} className="relative rounded-lg px-4 py-2 text-[13px] font-medium text-white/80 transition-colors hover:text-white">
                {active && <motion.span layoutId="navpill" className="absolute inset-0 rounded-lg bg-white/10 ring-1 ring-[var(--color-line)]" transition={{ type: "spring", stiffness: 520, damping: 40 }} />}
                <span className="relative">{l.label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="flex items-center gap-3">
          <span className="hidden items-center gap-2 rounded-full border border-[var(--color-line)] px-3 py-1.5 text-[11px] text-white/60 md:flex">
            <span className="relative flex h-2 w-2">{status !== "offline" && <span className="absolute inset-0 rounded-full bg-[var(--color-mint)]" style={{ animation: "pulse-ring 2s ease-out infinite" }} />}<span className={`relative h-2 w-2 rounded-full ${status === "offline" ? "bg-white/30" : "bg-[var(--color-mint)]"}`} /></span>
            {status === "live" ? "Local fork · live" : status === "offline" ? "Local fork · offline" : "Local fork"}
          </span>
          <WalletButton />
          <Link href="/discover" className="rounded-lg bg-[var(--color-mint)] px-4 py-2.5 text-[13px] font-semibold text-[var(--color-ink)] transition-transform duration-300 hover:-translate-y-0.5 active:translate-y-0">
            Start copying
          </Link>
        </div>
      </div>
      {/* mobile nav */}
      <nav className="glass mx-5 mb-2 flex rounded-xl p-1 sm:hidden" aria-label="Main mobile">
        {LINKS.map((l) => {
          const active = l.href === "/" ? path === "/" : path.startsWith(l.href);
          return <Link key={l.href} href={l.href} className={`flex-1 rounded-lg py-2 text-center text-[13px] font-medium ${active ? "bg-white/10 text-white" : "text-white/70"}`}>{l.label}</Link>;
        })}
      </nav>
    </header>
  );
}

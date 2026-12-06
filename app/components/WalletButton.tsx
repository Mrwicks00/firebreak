"use client";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Portal, ease } from "@/components/ui";
import { short } from "@/lib/api";
import { useWallet } from "@/lib/wallet";

const INSTALL = [
  { name: "Phantom", url: "https://phantom.com/download" },
  { name: "Solflare", url: "https://www.solflare.com/download/" },
];

export function WalletModal() {
  const { wallets, connect, connecting, error, modalOpen, openModal } = useWallet();
  useEffect(() => {
    if (!modalOpen) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && openModal(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [modalOpen, openModal]);
  return (
    <Portal><AnimatePresence>
      {modalOpen && (
        <motion.div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-5 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => openModal(false)}>
          <motion.div role="dialog" aria-modal="true" aria-label="Connect a wallet" className="glass w-full max-w-[400px] rounded-2xl bg-[#050b09] p-7" initial={{ opacity: 0, y: 20, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10 }} transition={{ duration: 0.35, ease }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-[22px] font-medium">Connect a wallet</h3>
            <p className="mt-2 text-[13px] leading-relaxed text-white/55">Your wallet signs every change to your account, and you approve each one in the wallet. We never see your keys.</p>
            <div className="mt-6 flex flex-col gap-2.5">
              {wallets.map((w) => (
                <button key={w.name} disabled={connecting} onClick={() => connect(w)} className="glass flex items-center gap-3 rounded-xl px-4 py-3.5 text-left text-[15px] font-medium transition-colors hover:border-[var(--color-mint)]/50 disabled:opacity-50">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={w.icon} alt="" width={28} height={28} className="h-7 w-7 rounded-md" />{w.name}
                  <span className="ml-auto text-[12px] font-normal text-white/40">{connecting ? "Check your wallet…" : "Detected"}</span>
                </button>
              ))}
              {wallets.length === 0 && (
                <div className="rounded-xl border border-white/10 p-4 text-[13.5px] text-white/65">
                  <p>No Solana wallet found in this browser. Install one, then reload this page.</p>
                  <div className="mt-3 flex gap-2">{INSTALL.map((i) => <a key={i.name} href={i.url} target="_blank" rel="noreferrer" className="rounded-lg border border-white/20 px-3 py-1.5 text-[12.5px] text-white hover:border-[var(--color-mint)]/60">{i.name}</a>)}</div>
                </div>
              )}
            </div>
            {error && <p role="alert" className="mt-4 text-[13px] text-[#ff9b9b]">{error}</p>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence></Portal>
  );
}

export default function WalletButton() {
  const { address, walletName, disconnect, openModal } = useWallet();
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);
  if (!address) {
    return <button onClick={() => openModal(true)} className="hidden rounded-lg border border-white/25 bg-white/[0.03] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:border-[var(--color-mint)]/60 hover:bg-white/[0.07] sm:block">Connect wallet</button>;
  }
  return (
    <div className="relative hidden sm:block">
      <button onClick={(e) => { e.stopPropagation(); setMenu(!menu); }} className="flex items-center gap-2 rounded-lg border border-[var(--color-mint)]/35 bg-[var(--color-mint)]/10 px-3.5 py-2.5 text-[13px] font-medium text-white" aria-haspopup="menu" aria-expanded={menu}>
        <span className="h-2 w-2 rounded-full bg-[var(--color-mint)]" />{short(address)}
      </button>
      {menu && (
        <div role="menu" className="glass absolute right-0 top-full mt-2 w-48 rounded-xl bg-[#050b09] p-1.5 text-[13px]">
          <div className="px-3 py-2 text-white/45">{walletName}</div>
          <button role="menuitem" onClick={() => { setMenu(false); disconnect(); }} className="w-full rounded-lg px-3 py-2 text-left text-white/80 hover:bg-white/[0.06]">Disconnect</button>
        </div>
      )}
    </div>
  );
}

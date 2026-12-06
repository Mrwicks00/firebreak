"use client";
// Wallet connection through the Wallet Standard (Phantom, Solflare and any other standard wallet register themselves).
// The app never sees a key: it asks the wallet to sign transaction bytes that the server built, and the wallet asks
// the person first. Nothing here sends anything.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { StandardConnect, StandardDisconnect, type StandardConnectFeature, type StandardDisconnectFeature } from "@wallet-standard/features";
import { SolanaSignTransaction, type SolanaSignTransactionFeature } from "@solana/wallet-standard-features";

const REMEMBER = "firebreak.wallet";

const supported = (w: Wallet) => StandardConnect in w.features && SolanaSignTransaction in w.features;
const solAccount = (accounts: readonly WalletAccount[]) => accounts.find((a) => a.chains.some((c) => c.startsWith("solana:")));
const toBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toB64 = (u: Uint8Array) => { let s = ""; for (const b of u) s += String.fromCharCode(b); return btoa(s); };

export interface WalletCtx {
  /** Wallets installed in this browser that can connect and sign Solana transactions. */
  wallets: readonly Wallet[];
  /** Connected wallet's base58 address, or null. */
  address: string | null;
  walletName: string | null;
  connecting: boolean;
  error: string | null;
  connect(w: Wallet): Promise<void>;
  disconnect(): Promise<void>;
  /** Ask the wallet to sign these base64 transactions (the person approves in the wallet). Returns signed base64, same order. */
  sign(txs: string[]): Promise<string[]>;
  modalOpen: boolean;
  openModal(open?: boolean): void;
}

const Ctx = createContext<WalletCtx | null>(null);
export const useWallet = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("useWallet outside WalletProvider");
  return c;
};

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [current, setCurrent] = useState<{ wallet: Wallet; account: WalletAccount } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const cur = useRef(current);
  cur.current = current;

  // Wallets can register at any time (extensions load after the page), so listen as well as read.
  useEffect(() => {
    const api = getWallets();
    const sync = () => setWallets(api.get().filter(supported));
    sync();
    const off = [api.on("register", sync), api.on("unregister", sync)];
    return () => off.forEach((f) => f());
  }, []);

  const attach = useCallback((wallet: Wallet, account: WalletAccount) => {
    setCurrent({ wallet, account });
    try { localStorage.setItem(REMEMBER, wallet.name); } catch { /* private mode */ }
  }, []);

  const connect = useCallback(async (wallet: Wallet) => {
    setConnecting(true);
    setError(null);
    try {
      const { accounts } = await (wallet.features[StandardConnect] as StandardConnectFeature[typeof StandardConnect]).connect();
      const account = solAccount(accounts) ?? solAccount(wallet.accounts);
      if (!account) throw new Error("That wallet has no Solana account.");
      attach(wallet, account);
      setModalOpen(false);
    } catch (e) {
      // A person closing the wallet's prompt is not an error worth shouting about.
      const msg = e instanceof Error ? e.message : "";
      setError(/reject|denied|cancel|closed/i.test(msg) ? "Connection cancelled." : msg || "Could not connect to the wallet.");
    } finally {
      setConnecting(false);
    }
  }, [attach]);

  // Reconnect quietly to the wallet used last time (no prompt: `silent`).
  useEffect(() => {
    if (current || wallets.length === 0) return;
    let name: string | null = null;
    try { name = localStorage.getItem(REMEMBER); } catch { /* ignore */ }
    const w = name ? wallets.find((x) => x.name === name) : undefined;
    if (!w) return;
    (w.features[StandardConnect] as StandardConnectFeature[typeof StandardConnect]).connect({ silent: true })
      .then(({ accounts }) => { const a = solAccount(accounts); if (a) attach(w, a); })
      .catch(() => {});
  }, [wallets, current, attach]);

  // Follow the wallet if the person switches account inside it.
  useEffect(() => {
    const w = current?.wallet;
    const events = w?.features["standard:events"] as { on: (e: "change", f: (p: { accounts?: readonly WalletAccount[] }) => void) => () => void } | undefined;
    if (!w || !events) return;
    return events.on("change", ({ accounts }) => {
      if (!accounts) return;
      const a = solAccount(accounts);
      if (a) setCurrent({ wallet: w, account: a });
      else setCurrent(null);
    });
  }, [current?.wallet]);

  const disconnect = useCallback(async () => {
    const w = cur.current?.wallet;
    setCurrent(null);
    try { localStorage.removeItem(REMEMBER); } catch { /* ignore */ }
    const f = w?.features[StandardDisconnect] as StandardDisconnectFeature[typeof StandardDisconnect] | undefined;
    try { await f?.disconnect(); } catch { /* the page is already disconnected */ }
  }, []);

  const sign = useCallback(async (txs: string[]) => {
    const c = cur.current;
    if (!c) throw new Error("Connect a wallet first.");
    const feature = c.wallet.features[SolanaSignTransaction] as SolanaSignTransactionFeature[typeof SolanaSignTransaction];
    const chain = (c.account.chains.find((x) => x === "solana:mainnet") ?? c.account.chains.find((x) => x.startsWith("solana:"))) as `solana:${string}`;
    try {
      const out = await feature.signTransaction(...txs.map((t) => ({ account: c.account, transaction: toBytes(t), chain })));
      return out.map((o) => toB64(o.signedTransaction));
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      throw new Error(/reject|denied|cancel|closed/i.test(msg) ? "You declined the request in your wallet." : msg || "The wallet could not sign.");
    }
  }, []);

  const value = useMemo<WalletCtx>(() => ({
    wallets, address: current?.account.address ?? null, walletName: current?.wallet.name ?? null, connecting, error,
    connect, disconnect, sign, modalOpen, openModal: (o = true) => setModalOpen(o),
  }), [wallets, current, connecting, error, connect, disconnect, sign, modalOpen]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

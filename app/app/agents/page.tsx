"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button, Card, Reveal, Tag } from "@/components/ui";
import { clock, hms, postJson, short, usePoll, type AgentRow, type AgentsView, type OrderVerdict, type WalletStatus } from "@/lib/api";
import { useWallet } from "@/lib/wallet";
import { useConnectAgent } from "@/lib/agents";

const KEYS = "firebreak.agentKeys";
const MARKETS = ["SOL", "BTC"];
const EXPIRY: [string, number][] = [["Never", 0], ["1 hour", 1], ["24 hours", 24], ["7 days", 168], ["30 days", 720]];
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const field = "w-full rounded-lg border border-white/15 bg-transparent px-3 py-2.5 text-[14px] text-white placeholder:text-white/30 focus:border-[var(--color-mint)]/60 focus:outline-none";

const STEPS = [
  ["You set the rules", "Which markets, how big an order, how much it can lose in a day, what happens on weekends. Written to the chain, not to a server."],
  ["You allow one key", "The agent gets its own key. You give it a cap per order and, if you like, an expiry. It never touches your wallet or your money."],
  ["Every order goes through the guard", "The agent sends orders to the Firebreak program, not to Phoenix. The program checks each one against your rules first."],
  ["Refusals explain themselves", "A refused order returns an exact error code and an event. The agent reads it, fixes the order, and tries again."],
];

const SNIPPET = `// What an agent sends: a normal Phoenix order, wrapped by the guard.
const ix = guardedMarketOrder(GUARD_PROGRAM_ID, traderAccount, agentKey, marketAccounts, {
  side: Side.Bid,
  priceInTicks,          // required: the guard refuses a market order with no price limit (6006)
  numBaseLots: 25n,
});
// Sign with the agent key only. If the order breaks a rule, the transaction fails with the rule's code:
//   6005 OverNotional  ·  6004 MarketNotAllowed  ·  6008 LossBudgetHit  ·  6009 WeekendRiskBlocked ...`;

function useSavedKeys(): [string[], (k: string) => void] {
  const [keys, setKeys] = useState<string[]>([]);
  useEffect(() => { try { setKeys(JSON.parse(localStorage.getItem(KEYS) ?? "[]")); } catch { /* none saved */ } }, []);
  const add = useCallback((k: string) => setKeys((cur) => { const n = [k, ...cur.filter((x) => x !== k)].slice(0, 12); try { localStorage.setItem(KEYS, JSON.stringify(n)); } catch { /* private mode */ } return n; }), []);
  return [keys, add];
}

export default function Agents() {
  const wallet = useWallet();
  const [saved, remember] = useSavedKeys();
  const mine = usePoll<WalletStatus>(wallet.address ? `/api/wallet/${wallet.address}` : null, 6000);
  const trader = mine.data?.guard ? mine.data.trader : null;
  const view = usePoll<AgentsView>(trader ? `/api/agents/${trader}${saved.length ? `?keys=${saved.join(",")}` : ""}` : null, 5000);
  const v = view.data;

  // connect form
  const [agentKey, setAgentKey] = useState("");
  const [cap, setCap] = useState(100);
  const [expires, setExpires] = useState(24);
  const [markets, setMarkets] = useState<string[]>(["SOL"]);
  const [maxLoss, setMaxLoss] = useState(50);
  const [weekend, setWeekend] = useState(true);
  const connect = useConnectAgent((k) => { remember(k); setAgentKey(""); });
  const keyOk = BASE58.test(agentKey.trim());
  const sameAsWallet = agentKey.trim() === wallet.address;
  const submit = () => {
    if (!wallet.address) return wallet.openModal(true);
    if (!keyOk || sameAsWallet || markets.length === 0) return;
    void connect.run({ agentKey: agentKey.trim(), maxOrderUsd: cap, expiresHours: expires, markets, maxLossUsd: maxLoss, weekendReduced: weekend });
  };

  // remove
  const [removing, setRemoving] = useState<{ key: string | null; error: string | null }>({ key: null, error: null });
  async function remove(key: string) {
    if (!wallet.address) return wallet.openModal(true);
    setRemoving({ key, error: null });
    try {
      const { transactions } = await postJson<{ transactions: { label: string; tx: string }[] }>("/api/tx/build", { action: "agent_remove", wallet: wallet.address, agentKey: key });
      for (const tx of await wallet.sign(transactions.map((t) => t.tx))) await postJson("/api/tx/send", { tx });
      setRemoving({ key: null, error: null });
    } catch (e) { setRemoving({ key: null, error: e instanceof Error ? e.message : "Something went wrong." }); }
  }

  // order check
  const [chk, setChk] = useState({ key: "", market: "SOL", side: "buy" as "buy" | "sell", sizeUsd: 50 });
  const [verdict, setVerdict] = useState<{ busy: boolean; v: OrderVerdict | null; error: string | null }>({ busy: false, v: null, error: null });
  const checkKey = chk.key || v?.agents[0]?.key || "";
  async function check() {
    if (!wallet.address) return wallet.openModal(true);
    setVerdict({ busy: true, v: null, error: null });
    try { setVerdict({ busy: false, v: await postJson<OrderVerdict>("/api/tx/check", { wallet: wallet.address, agentKey: checkKey, market: chk.market, side: chk.side, sizeUsd: chk.sizeUsd }), error: null }); }
    catch (e) { setVerdict({ busy: false, v: null, error: e instanceof Error ? e.message : "Something went wrong." }); }
  }

  const expiryLabel = (r: AgentRow) => {
    if (r.expiresTs === null) return "never expires";
    const s = r.expiresTs - (v?.now ?? 0);
    return s <= 0 ? "expired" : `expires in ${hms(s)}`;
  };

  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-32 pt-44 sm:px-8 sm:pt-40">
      <Reveal>
        <Tag>Agents</Tag>
        <h1 className="mt-5 text-[clamp(40px,6vw,72px)] leading-[1.02] tracking-[-0.02em]">Let an agent trade. <span className="text-mint-grad">Keep the keys.</span></h1>
        <p className="mt-5 max-w-[680px] text-[16px] leading-relaxed text-white/65">An AI agent, a bot or a manager can trade your Phoenix account through Firebreak. It can only place orders that pass your rules. It cannot withdraw, change a limit or allow another key. Only your wallet can do those.</p>
      </Reveal>

      <div className="mt-12 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {STEPS.map(([t, d], i) => (
          <Reveal key={t} delay={i * 0.05}><Card className="h-full p-6"><div className="text-[12px] font-semibold text-[var(--color-mint)]">0{i + 1}</div><h3 className="mt-2 text-[17px] font-medium">{t}</h3><p className="mt-2 text-[13px] leading-relaxed text-white/55">{d}</p></Card></Reveal>
        ))}
      </div>

      <div className="mt-6 grid gap-5 lg:grid-cols-2">
        {/* connect */}
        <Reveal><Card className="h-full p-7">
          <h2 className="text-[20px] font-medium">Allow an agent</h2>
          <p className="mt-1 text-[13px] text-white/50">One signature from your wallet. The agent&rsquo;s key is public; you never share a private key here.</p>
          <label className="mt-5 block text-[12.5px] text-white/60">Agent public key
            <input aria-label="Agent public key" value={agentKey} onChange={(e) => setAgentKey(e.target.value)} placeholder="Paste the agent's Solana address" spellCheck={false} className={`${field} mt-1.5 font-mono text-[13px]`} />
          </label>
          {agentKey && !keyOk && <p className="mt-1.5 text-[12px] text-[#ff9b9b]">That is not a Solana address.</p>}
          {sameAsWallet && <p className="mt-1.5 text-[12px] text-[#ff9b9b]">Use a separate key for the agent, not your own wallet.</p>}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="block text-[12.5px] text-white/60">Largest single order ($)
              <input aria-label="Largest single order in dollars" type="number" min={0} value={cap} onChange={(e) => setCap(Math.max(0, Number(e.target.value) || 0))} className={`${field} mt-1.5`} />
              <span className="mt-1 block text-[11.5px] text-white/40">0 means only your account limits apply.</span>
            </label>
            <label className="block text-[12.5px] text-white/60">Permission lasts
              <select aria-label="Permission lasts" value={expires} onChange={(e) => setExpires(Number(e.target.value))} className={`${field} mt-1.5`}>{EXPIRY.map(([l, h]) => <option key={h} value={h} className="bg-[#050b09]">{l}</option>)}</select>
              <span className="mt-1 block text-[11.5px] text-white/40">Then the key stops working by itself.</span>
            </label>
          </div>
          {mine.data?.guard ? (
            <p className="mt-4 rounded-lg border border-[var(--color-line)] px-3.5 py-3 text-[12.5px] text-white/55">Your account already has a guard, so its limits apply to this agent too. <Link href="/account" className="text-[var(--color-mint)] underline underline-offset-4">See them</Link></p>
          ) : (
            <div className="mt-4 rounded-lg border border-[var(--color-line)] p-4">
              <div className="text-[12.5px] text-white/60">Your account has no guard yet, so this also sets its limits:</div>
              <div className="mt-3 flex flex-wrap gap-2">{MARKETS.map((m) => <button key={m} type="button" aria-pressed={markets.includes(m)} onClick={() => setMarkets((cur) => cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m])} className={`rounded-md border px-3 py-1.5 text-[12.5px] ${markets.includes(m) ? "border-[var(--color-mint)]/60 bg-[var(--color-mint)]/10 text-[var(--color-mint)]" : "border-white/15 text-white/60"}`}>{m}</button>)}</div>
              <div className="mt-3 flex flex-wrap items-center gap-4 text-[12.5px] text-white/60">
                <label className="flex items-center gap-2">Daily loss budget $<input aria-label="Daily loss budget in dollars" type="number" min={1} value={maxLoss} onChange={(e) => setMaxLoss(Math.max(1, Number(e.target.value) || 1))} className="w-24 rounded-lg border border-white/15 bg-transparent px-2 py-1.5 text-white" /></label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={weekend} onChange={(e) => setWeekend(e.target.checked)} />Reduce risk on weekends</label>
              </div>
            </div>
          )}
          <div className="mt-5"><Button onClick={submit} disabled={connect.running || (!!wallet.address && (!keyOk || sameAsWallet || markets.length === 0))}>{!wallet.address ? "Connect wallet" : connect.running ? "Working…" : connect.error ? "Try again" : "Allow this agent"}</Button></div>
          {connect.stages.length > 0 && (
            <ul className="mt-5 space-y-2 text-[13px]">
              {connect.stages.map((s) => (
                <li key={s.id} className="flex items-start gap-2.5">
                  <span className={`mt-1 h-2 w-2 flex-none rounded-full ${s.state === "done" ? "bg-[var(--color-mint)]" : s.state === "error" ? "bg-[var(--color-danger)]" : s.state === "doing" ? "animate-pulse bg-white" : "bg-white/25"}`} />
                  <div><span className={s.state === "todo" ? "text-white/50" : ""}>{s.label}</span>{s.fork && <span className="ml-2 rounded border border-white/15 px-1.5 text-[10px] uppercase tracking-wide text-white/45">test network only</span>}{s.note && <div className="text-[12px] text-[#ff9b9b]">{s.note}</div>}</div>
                </li>
              ))}
            </ul>
          )}
        </Card></Reveal>

        {/* test an order */}
        <Reveal delay={0.06}><Card className="h-full p-7">
          <div className="flex items-center justify-between"><h2 className="text-[20px] font-medium">Test an order</h2><Tag tone="mute">nothing is sent</Tag></div>
          <p className="mt-1 text-[13px] text-white/50">Ask the guard what it would do with an order from an agent, using your real limits and live prices. Try one that is too big.</p>
          {!trader ? <p className="mt-6 text-[13.5px] text-white/55">{wallet.address ? "Allow an agent first: this needs your account's guard." : "Connect your wallet to test against your own limits."}</p> : (
            <>
              <label className="mt-5 block text-[12.5px] text-white/60">Agent key
                <select aria-label="Agent key to test" value={checkKey} onChange={(e) => setChk({ ...chk, key: e.target.value })} className={`${field} mt-1.5 font-mono text-[13px]`}>
                  {(v?.agents ?? []).map((a) => <option key={a.key} value={a.key} className="bg-[#050b09]">{short(a.key)} ({a.role})</option>)}
                  <option value="4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T" className="bg-[#050b09]">a key you never allowed (should be refused)</option>
                </select>
              </label>
              <div className="mt-4 grid grid-cols-3 gap-3">
                <label className="text-[12.5px] text-white/60">Market<select aria-label="Market" value={chk.market} onChange={(e) => setChk({ ...chk, market: e.target.value })} className={`${field} mt-1.5`}>{MARKETS.map((m) => <option key={m} className="bg-[#050b09]">{m}</option>)}</select></label>
                <label className="text-[12.5px] text-white/60">Side<select aria-label="Side" value={chk.side} onChange={(e) => setChk({ ...chk, side: e.target.value as "buy" | "sell" })} className={`${field} mt-1.5`}><option value="buy" className="bg-[#050b09]">Buy</option><option value="sell" className="bg-[#050b09]">Sell</option></select></label>
                <label className="text-[12.5px] text-white/60">Size ($)<input aria-label="Order size in dollars" type="number" min={1} value={chk.sizeUsd} onChange={(e) => setChk({ ...chk, sizeUsd: Math.max(1, Number(e.target.value) || 1) })} className={`${field} mt-1.5`} /></label>
              </div>
              <div className="mt-4 flex flex-wrap gap-2 text-[12px]">
                {[25, 500, 5000].map((n) => <button key={n} type="button" onClick={() => setChk({ ...chk, sizeUsd: n })} className="rounded-md border border-white/15 px-2.5 py-1 text-white/60 hover:border-white/30">${n.toLocaleString()}</button>)}
              </div>
              <div className="mt-5"><Button onClick={check} disabled={verdict.busy || !checkKey}>{verdict.busy ? "Asking the guard…" : "Ask the guard"}</Button></div>
              {verdict.error && <p role="alert" className="mt-4 text-[13px] text-[#ff9b9b]">{verdict.error}</p>}
              {verdict.v && (
                <div role="status" className={`mt-5 rounded-xl border p-4 ${verdict.v.verdict === "allowed" ? "border-[var(--color-mint)]/40 bg-[var(--color-mint)]/10" : verdict.v.verdict === "refused" ? "border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10" : "border-white/20"}`}>
                  <div className="text-[15px] font-medium">{verdict.v.verdict === "allowed" ? "Allowed" : verdict.v.verdict === "refused" ? `Refused · ${verdict.v.name} (${verdict.v.code})` : "Not decided"}</div>
                  <p className="mt-1.5 text-[13px] text-white/70">{verdict.v.explain}</p>
                  {verdict.v.next && <p className="mt-2 text-[12.5px] text-white/55"><span className="font-medium text-white/70">What to change:</span> {verdict.v.next}</p>}
                  <p className="mt-2 text-[11.5px] text-white/40">Tested: {verdict.v.tested}</p>
                </div>
              )}
            </>
          )}
        </Card></Reveal>
      </div>

      {/* allowed agents */}
      <Reveal><Card className="mt-5 p-7">
        <div className="flex items-center justify-between"><h2 className="text-[20px] font-medium">Your agents</h2><span className="text-[11px] text-white/45">{v?.agents.length ?? 0} allowed</span></div>
        {!wallet.address ? <p className="mt-4 text-[13.5px] text-white/55">Connect your wallet to see the agents allowed on your account.</p>
          : !trader ? <p className="mt-4 text-[13.5px] text-white/55">No agents yet. Allow one above and it appears here with everything it does.</p>
          : v && v.agents.length === 0 ? <p className="mt-4 text-[13.5px] text-white/55">No agents are registered on your account. Agents you allow from another browser can be found by pasting their key above, or by their orders in the feed below.</p>
          : (
            <ul className="mt-4 divide-y divide-[var(--color-line)]">
              {v?.agents.map((a) => (
                <li key={a.key} className="py-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3"><span className="font-mono text-[14px]">{short(a.key)}</span><Tag tone={a.status === "active" ? "mint" : "mute"}>{a.status === "active" ? a.role : "Expired"}</Tag></div>
                    <Button variant="ghost" onClick={() => remove(a.key)} disabled={removing.key !== null}>{removing.key === a.key ? "Approve in your wallet…" : "Stop allowing"}</Button>
                  </div>
                  <div className="mt-3 grid gap-3 sm:grid-cols-4">
                    <div className="glass rounded-xl p-4"><div className="text-[12px] text-white/55">Largest order</div><div className="mt-1 text-[15px] font-medium">{a.maxOrderUsd === null ? "Your account limit" : usd(a.maxOrderUsd)}</div></div>
                    <div className="glass rounded-xl p-4"><div className="text-[12px] text-white/55">Permission</div><div className="mt-1 text-[15px] font-medium">{expiryLabel(a)}</div></div>
                    <div className="glass rounded-xl p-4"><div className="text-[12px] text-white/55">Orders</div><div className="mt-1 text-[15px] font-medium"><span className="text-[var(--color-mint)]">{a.allowed} allowed</span> · <span className={a.refused ? "text-[#ff9b9b]" : "text-white/50"}>{a.refused} refused</span></div></div>
                    <div className="glass rounded-xl p-4"><div className="text-[12px] text-white/55">Most common refusal</div><div className="mt-1 text-[15px] font-medium">{a.topRefusal ? `${a.topRefusal.name} ×${a.topRefusal.times}` : "None"}</div></div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        {removing.error && <p role="alert" className="mt-3 text-[13px] text-[#ff9b9b]">{removing.error}</p>}
        {v && v.unknownKeys.length > 0 && <p className="mt-4 rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-4 py-3 text-[13px] text-white/70">Orders came from {v.unknownKeys.length === 1 ? "a key" : "keys"} you have not allowed: <span className="font-mono">{v.unknownKeys.map(short).join(", ")}</span>. The guard refused them (CallerNotAllowed, 6002).</p>}
      </Card></Reveal>

      {/* activity */}
      <Reveal><Card className="mt-5 p-7">
        <div className="flex items-center justify-between"><h2 className="text-[20px] font-medium">What your agents did</h2><span className="flex items-center gap-2 text-[11px] text-white/45"><span className="h-1.5 w-1.5 rounded-full bg-[var(--color-mint)]" />from guard events</span></div>
        {!v || v.activity.length === 0 ? <p className="mt-4 text-[13.5px] text-white/55">Nothing yet. Orders from your agents, allowed and refused, show up here with the reason.</p> : (
          <ul className="mt-4 divide-y divide-[var(--color-line)]">
            {v.activity.map((a, i) => (
              <li key={`${a.ts}-${i}`} className="flex gap-4 py-4">
                <span className={`mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full text-[13px] ${a.ok ? "bg-[var(--color-mint)]/15 text-[var(--color-mint)]" : "bg-[var(--color-danger)]/15 text-[var(--color-danger)]"}`}>{a.ok ? "✓" : "✕"}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-[14.5px]">{a.text} <span className="font-mono text-[12px] text-white/40">{short(a.key)}</span></div>
                  <div className={`mt-0.5 text-[12.5px] ${a.ok ? "text-white/50" : "text-[#ff9b9b]"}`}>{a.why}</div>
                  {a.next && <div className="mt-0.5 text-[12.5px] text-white/50">What to change: {a.next}</div>}
                </div>
                <span className="flex-none text-[11px] tabular-nums text-white/35">{clock(a.ts)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card></Reveal>

      {/* build one */}
      <div className="mt-5 grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <Reveal><Card className="p-7">
          <h2 className="text-[20px] font-medium">Building an agent?</h2>
          <p className="mt-2 text-[13.5px] leading-relaxed text-white/60">Give your agent its own keypair, paste the public key above, and send orders through the guard instead of straight to Phoenix. The repo includes a sample agent that explains every decision, including refusals, in plain language (<code className="rounded bg-white/10 px-1.5 py-0.5 text-[12px]">services/sample-agent</code>).</p>
          <p className="mt-3 text-[13.5px] leading-relaxed text-white/60">One detail worth knowing: a refusal only appears in the feed above if the transaction lands on chain, so send with preflight off (<code className="rounded bg-white/10 px-1.5 py-0.5 text-[12px]">skipPreflight</code>). With preflight on, the refusal comes back to your agent as an error and nothing is recorded; a landed refusal costs a few thousand lamports in fees.</p>
          <pre className="mt-4 overflow-x-auto rounded-xl border border-[var(--color-line)] bg-black/40 p-4 text-[12px] leading-relaxed text-white/75">{SNIPPET}</pre>
        </Card></Reveal>
        <Reveal delay={0.06}><Card className="p-7">
          <h2 className="text-[20px] font-medium">What an agent can and cannot do</h2>
          <ul className="mt-4 space-y-3 text-[13.5px] leading-relaxed">
            {[["✓", "Place and cancel orders that pass every rule"], ["✓", "Reduce a position at any time, even when paused"], ["✕", "Withdraw or move your money"], ["✕", "Raise a limit or add another key"], ["✕", "Trade past its own cap or after it expires"]].map(([m, t]) => (
              <li key={t} className="flex gap-3"><span className={m === "✓" ? "text-[var(--color-mint)]" : "text-[var(--color-danger)]"}>{m}</span><span className="text-white/70">{t}</span></li>
            ))}
          </ul>
          <p className="mt-4 text-[12px] leading-relaxed text-white/45">You can stop an agent from the list above, pause everything from <Link href="/account" className="text-[var(--color-mint)] underline underline-offset-4">My account</Link>, or revoke the guard entirely. Test network only: nothing here is audited or on mainnet.</p>
        </Card></Reveal>
      </div>
    </div>
  );
}

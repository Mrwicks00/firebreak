// Drives the REAL web app in headless Chrome with a MOCK Wallet Standard wallet (own Ed25519 key, generated in the page,
// never saved), through the whole follow flow on the fork. This tests the app's wallet code and UI for real; it does not
// test Phantom or Solflare themselves, which need their browser extensions.
//   LEADER_MATCH="Fork SOL" node e2e-wallet-ui.ts       (needs: fork, account-server on 8787, app on 3000)
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const APP = process.env.APP_URL ?? "http://localhost:3000";
const MATCH = process.env.LEADER_MATCH ?? "Fork SOL";
const SHOT = process.env.SHOT_DIR ?? tmpdir();
const PORT = 9333;

const MOCK = `(() => {
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const b58 = (u) => { let n = 0n; for (const b of u) n = (n << 8n) | BigInt(b); let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of u) { if (b === 0) s = "1" + s; else break; } return s; };
  (async () => {
    const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const account = { address: b58(pub), publicKey: pub, chains: ["solana:mainnet"], features: ["solana:signTransaction"] };
    window.__mock = { address: account.address, signed: 0, prompts: 0 };
    const wallet = {
      version: "1.0.0", name: "Mock Wallet", chains: ["solana:mainnet"], accounts: [],
      icon: "data:image/svg+xml;base64," + btoa("<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28'><rect width='28' height='28' rx='6' fill='#7c5cff'/></svg>"),
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => { wallet.accounts = [account]; return { accounts: [account] }; } },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => { wallet.accounts = []; } },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...inputs) => {
          window.__mock.prompts++;
          const out = [];
          for (const { transaction } of inputs) {
            const tx = new Uint8Array(transaction);
            const n = tx[0]; // signature count (compact-u16, small)
            const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", kp.privateKey, tx.slice(1 + 64 * n)));
            tx.set(sig, 1); // the wallet is the fee payer, so it owns signature slot 0
            window.__mock.signed++;
            out.push({ signedTransaction: tx });
          }
          return out;
        } },
      },
    };
    const register = (api) => api.register(wallet);
    window.addEventListener("wallet-standard:app-ready", (e) => register(e.detail));
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { bubbles: false, cancelable: false, detail: register }));
  })();
})();`;

const chrome = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "fb-chrome-"))}`, "--window-size=1360,1500", "about:blank"], { stdio: "ignore" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ws!: WebSocket;
let failShot: (() => Promise<void>) | undefined;
try {
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/new?${APP}/discover`, { method: "PUT" })).json()) as never; } catch { await sleep(500); }
  }
  if (!target) throw new Error("Chrome did not start");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map<number, (m: any) => void>();
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); pending.get(m.id)?.(m); };
  const cdp = (method: string, params: object = {}) => new Promise<any>((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression: string) => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text + " " + (r.result.exceptionDetails.exception?.description ?? "")); return r.result?.result?.value; };
  const waitFor = async (expr: string, what: string, ms = 30_000) => { for (let t = 0; t < ms; t += 400) { try { if (await ev(`!!(${expr})`)) return; } catch { /* page still loading */ } await sleep(400); } throw new Error(`timed out waiting for: ${what}`); };
  const shot = async (name: string) => { const r = await cdp("Page.captureScreenshot", { format: "png" }); writeFileSync(join(SHOT, name), Buffer.from(r.result.data, "base64")); console.log("   screenshot:", join(SHOT, name)); };
  failShot = () => shot("wallet-FAILED.png");
  const clickText = (sel: string, text: string, within = "document") => ev(`(() => { const el = [...${within}.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.includes(${JSON.stringify(text)}) && !b.disabled); if (!el) return false; el.click(); return true; })()`);

  await cdp("Page.enable");
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });
  await cdp("Page.navigate", { url: `${APP}/discover` });

  console.log("1. discover page loads real leaders");
  await waitFor(`document.body.innerText.includes(${JSON.stringify(MATCH)})`, `leader "${MATCH}" on the page`);
  console.log("   found", MATCH);

  console.log("2. open the follow drawer on that leader");
  const opened = await ev(`(() => { const cards = [...document.querySelectorAll("div")].filter((d) => d.className.includes("flex h-full flex-col") && d.textContent.includes(${JSON.stringify(MATCH)})); const btn = cards[cards.length - 1]?.querySelector("button"); if (!btn) return false; btn.click(); return true; })()`);
  if (!opened) throw new Error("no Follow button for that leader");
  await waitFor(`document.querySelector('[role=dialog]')`, "drawer");
  await clickText("button", "Review");
  await waitFor(`document.body.innerText.includes("Connect a wallet to continue")`, "review step asks for a wallet");

  console.log("3. connect the wallet through the modal");
  await clickText("button", "Connect wallet");
  await waitFor(`document.body.innerText.includes("Mock Wallet")`, "wallet listed in the modal");
  await clickText("button", "Mock Wallet");
  await waitFor(`window.__mock && document.body.innerText.includes(window.__mock.address.slice(0, 4))`, "connected address in the nav");
  const address = await ev(`window.__mock.address`);
  console.log("   connected", address);
  await shot("wallet-1-connected.png");

  console.log("4. follow: the app walks the steps, the wallet signs");
  await waitFor(`[...document.querySelectorAll("button")].some((b) => b.textContent.startsWith("Follow ") && !b.disabled)`, "enabled Follow button");
  await clickText("button", "Follow ", `document.querySelector('[role=dialog]')`);
  await waitFor(`document.body.innerText.includes("See it on My account") || document.querySelector('[role=dialog]')?.innerText.includes("Try again")`, "flow to finish", 180_000);
  const dialog = await ev(`document.querySelector('[role=dialog]').innerText`);
  console.log(dialog.split("\n").filter((l: string) => /✓|✕|local fork|declined|Error|refused|\(\d{4}\)/i.test(l) || /Deposit|Create|Activate|Approve|free test/.test(l)).join("\n").replace(/^/gm, "   "));
  await shot("wallet-2-followed.png");
  const stats = await ev(`window.__mock`);
  console.log(`   wallet prompts: ${stats.prompts}, transactions signed: ${stats.signed}`);
  if (!dialog.includes("See it on My account")) throw new Error("the follow flow did not finish");

  console.log("5. my account opens on the connected wallet's own guard");
  await clickText("a", "See it on My account", `document.querySelector('[role=dialog]')`);
  await waitFor(`location.pathname === "/account" && document.body.innerText.includes("Your guard")`, "account page");
  await waitFor(`document.body.innerText.includes("Showing your connected wallet")`, "own-account banner");
  await waitFor(`document.body.innerText.includes("Started copying")`, "the follow event in the feed", 20_000);
  await waitFor(`document.body.innerText.includes("Following") && document.body.innerText.includes(${JSON.stringify(MATCH)})`, "the followed leader listed under Following", 20_000);
  await shot("wallet-3-account.png");
  console.log("   my account lists", MATCH, "under Following");
  await ev(`document.querySelector('a[href="/discover"]').click()`);
  await waitFor(`[...document.querySelectorAll("span")].some((x) => x.textContent === "Following")`, "Following badge on the leader's card on Discover", 20_000);
  await shot("wallet-3b-discover-following.png");
  console.log("   discover marks the leader as Following");
  await ev(`document.querySelector('a[href="/account"]').click()`);
  await waitFor(`location.pathname === "/account" && document.body.innerText.includes("Showing your connected wallet") && document.body.innerText.includes("Fork SOL")`, "back on my own account");
  const status = async () => (await (await fetch(`http://127.0.0.1:8787/api/wallet/${address}`)).json()) as { engineAllowed: boolean };
  const dlg = `document.querySelector('[role=alertdialog]')`;

  console.log("6. Stop all (pause): the wallet signs, the page flips to Paused");
  await clickText("button", "Stop all");
  await waitFor(dlg, "confirm dialog");
  await clickText("button", "Stop all", dlg);
  await waitFor(`!document.querySelector('[role=alertdialog]') && document.body.innerText.includes("PAUSED")`, "Paused state on the page", 40_000);

  console.log("7. Resume: queues an unpause (it must wait out the loosening delay)");
  await clickText("button", "Resume");
  await waitFor(dlg, "resume dialog");
  await clickText("button", "Queue resume", dlg);
  await waitFor(`!document.querySelector('[role=alertdialog]') && document.body.innerText.includes("Resume trading")`, "queued resume in Pending loosening", 40_000);
  await shot("wallet-4-resume-queued.png");

  console.log("8. Revoke: two approvals, the copy engine is closed out");
  if (!(await status()).engineAllowed) throw new Error("expected the copy engine to be registered before revoking");
  const before = (await ev(`window.__mock.signed`)) as number;
  await clickText("button", "Revoke");
  await waitFor(dlg, "revoke dialog");
  await clickText("button", "Revoke", dlg);
  await waitFor(`!document.querySelector('[role=alertdialog]')`, "revoke to finish", 60_000);
  const after = (await ev(`window.__mock.signed`)) as number;
  if (after - before !== 2) throw new Error(`revoke should sign 2 transactions, signed ${after - before}`);
  if ((await status()).engineAllowed) throw new Error("copy engine registration still open after revoke");
  const trader = ((await (await fetch(`http://127.0.0.1:8787/api/wallet/${address}`)).json()) as { trader: string }).trader;
  await waitFor(`true`, "settle", 1);
  let left = 1;
  for (let i = 0; i < 10 && left; i++) { left = ((await (await fetch(`http://127.0.0.1:8787/api/following/${trader}`)).json()) as unknown[]).length; if (left) await sleep(1500); }
  if (left) throw new Error("the copy link is still active after revoke");
  await waitFor(`document.body.innerText.includes("Not copying anyone")`, "Following card empties on the page", 20_000);
  await shot("wallet-5-revoked.png");
  console.log("   engine registration closed, copy link closed, Following is empty; 2 transactions signed");
  console.log("\nresult: OK: connect, follow, pause, queued resume and revoke all work in the real UI (mock wallet)");
} catch (e) {
  console.error("\nFAILED:", (e as Error).message);
  try { await failShot?.(); } catch { /* best effort */ }
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  chrome.kill();
}

// Drives the REAL agents page in headless Chrome with a MOCK Wallet Standard wallet (own Ed25519 key, generated in the page,
// never saved): allow an agent, ask the guard about orders, remove the agent. This tests the app's wallet code and UI for real; it does not
// test Phantom or Solflare themselves, which need their browser extensions.
//   node e2e-agent-ui.ts       (needs: fork, account-server on 8787, app on 3000)
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const APP = process.env.APP_URL ?? "http://localhost:3000";
import { generateKeyPairSigner } from "@solana/kit";
const AGENT = (await generateKeyPairSigner()).address; // a real-looking agent address; its key is thrown away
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
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/new?${APP}/agents`, { method: "PUT" })).json()) as never; } catch { await sleep(500); }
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
  await cdp("Page.navigate", { url: `${APP}/agents` });
  const setInput = (label: string, value: string) => ev(`(() => { const el = document.querySelector('[aria-label=${JSON.stringify(label)}]'); const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); return true; })()`);
  const text = () => ev(`document.body.innerText`) as Promise<string>;

  console.log("1. the page explains how an agent plugs in");
  await waitFor(`document.body.innerText.includes("Keep the keys")`, "the agents page");
  for (const s of ["You set the rules", "You allow one key", "Every order goes through the guard", "Refusals explain themselves", "Withdraw or move your money"]) if (!(await text()).includes(s)) throw new Error(`missing: ${s}`);
  await shot("agents-1-page.png");

  console.log("2. connect the wallet");
  // The server-rendered page is readable before React hydrates, and an early click is lost: click until the modal opens.
  for (let i = 0; i < 8 && !(await text()).includes("Mock Wallet"); i++) { await clickText("button", "Connect wallet"); await sleep(1_000); }
  await waitFor(`document.body.innerText.includes("Mock Wallet")`, "wallet listed");
  await clickText("button", "Mock Wallet");
  await waitFor(`window.__mock && document.body.innerText.includes(window.__mock.address.slice(0, 4))`, "connected");
  const address = await ev(`window.__mock.address`);
  console.log("   connected", address);

  console.log("3. a bad key is caught before anything is signed");
  await setInput("Agent public key", "not-an-address");
  await waitFor(`document.body.innerText.includes("not a Solana address")`, "validation message");
  const allow = await ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Allow this agent")).disabled`);
  if (!allow) throw new Error("Allow must be disabled for a bad key");

  console.log("4. allow a real agent key: $100 cap, 24 h (the app also sets up the account on the test network)");
  await setInput("Agent public key", AGENT);
  await setInput("Largest single order in dollars", "100");
  await clickText("button", "Allow this agent");
  await waitFor(`document.body.innerText.includes(${JSON.stringify(AGENT.slice(0, 4) + "…" + AGENT.slice(-4))}) && document.body.innerText.includes("1 allowed")`, "the agent in 'Your agents'", 180_000);
  const t4 = await text();
  if (!t4.includes("$100")) throw new Error("the $100 cap must be shown");
  if (!/expires in/.test(t4)) throw new Error("the expiry must be shown");
  console.log(`   wallet prompts: ${(await ev(`window.__mock.prompts`))}, transactions signed: ${(await ev(`window.__mock.signed`))}`);
  await shot("agents-2-allowed.png");

  console.log("5. test an order that is too big, then a small one");
  await setInput("Order size in dollars", "300");
  await clickText("button", "Ask the guard");
  await waitFor(`document.body.innerText.includes("Refused · OverNotional (6005)")`, "refused as over the agent's cap", 60_000);
  if (!(await text()).includes("What to change:")) throw new Error("a refusal must say what to change");
  await shot("agents-3-refused.png");
  await setInput("Order size in dollars", "25");
  await clickText("button", "Ask the guard");
  await waitFor(`document.querySelector('[role=status]')?.innerText.startsWith("Allowed")`, "a small order allowed", 60_000);
  await shot("agents-4-allowed.png");

  console.log("6. a key you never allowed is refused");
  await setInput("Agent key to test", "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T");
  await clickText("button", "Ask the guard");
  await waitFor(`document.body.innerText.includes("CallerNotAllowed (6002)")`, "6002", 60_000);

  console.log("7. stop allowing the agent: one wallet approval");
  const s0 = (await ev(`window.__mock.signed`)) as number;
  await clickText("button", "Stop allowing");
  await waitFor(`document.body.innerText.includes("No agents are registered")`, "agent removed from the list", 60_000);
  if (((await ev(`window.__mock.signed`)) as number) - s0 !== 1) throw new Error("removing should sign exactly 1 transaction");
  await shot("agents-5-removed.png");
  console.log("\nresult: OK: the agents page works end to end with a wallet");
} catch (e) {
  console.error("\nFAILED:", (e as Error).message);
  try { await failShot?.(); } catch { /* best effort */ }
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  chrome.kill();
}

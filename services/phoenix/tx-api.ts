// Wallet transactions for the web app, FORK ONLY. The server builds UNSIGNED transactions; the user's wallet
// signs them in the browser; `send` relays the signed bytes to the fork. No key lives here and nothing is signed
// on anyone's behalf. (On mainnet the browser would send through its own RPC and `faucet`/`activate` would not exist.)
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction,
  pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Instruction,
} from "@solana/kit";
import {
  buildRegisterTraderIx, buildSyncParentToChildIx, buildTransferCollateralChildToParentIx, buildTransferCollateralIx, createPhoenixClient,
  type Authority, type TraderAddress,
} from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, address, airdrop, call, rpc } from "./fork.ts";
import { allMarkets, computeBudget, exchangeKeys, guardCode, marketAccounts, midUsd, pdas, toKit, usdToTicks, type MarketInfo } from "./guardfork.ts";
import { readTrader } from "./adapters.ts";
import { decodeCopyLink, type CopyLinkView } from "../lib/copylink.ts";
import {
  IX, Side, followInstruction, followIsolatedInstruction, guardedMarketOrder, guardedReduceOnly, removeCallerData, initLimitsData, queueTopUpInstruction, registerCallerData, unfollowIsolatedInstruction,
  type Rules, type TxInstruction,
} from "../lib/ix.ts";
import { decodeBase58 } from "../lib/base58.ts";
import { GUARD_ERRORS, guardCodeFromTxError, guardError } from "../lib/errors.ts";
import { nextStepFor } from "../sample-agent/explain.ts";
import { ApiError } from "../leaderboard/api.ts";
import type { BuildRequest, OrderCheck, OrderVerdict, TxPorts, WalletStatus } from "../account/api.ts";

const SYSTEM = "11111111111111111111111111111111";
const USDC = "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A";
const HERE = fileURLToPath(new URL(".", import.meta.url));
const run = promisify(execFile);
const MIN_FOLLOW_LOOSEN_DELAY = 259_200; // the program requires >= 72 h before it accepts a follow (6014)
const MAX_ORDER_USD = 500;

const client = createPhoenixClient({ apiUrl: API_URL, rpcUrl: FORK_RPC, exchangeMetadata: { stream: false } });
const exists = async (a: string) => (await rpc.getAccountInfo(address(a), { encoding: "base64" }).send()).value !== null;
const traderOf = async (wallet: string) => (await client.pda.getTraderAddress({ authority: wallet as Authority, traderPdaIndex: 0, subaccountIndex: 0 })) as string;
const dec = (m: MarketInfo) => 10 ** m.baseLotsDecimals;

async function unsigned(wallet: string, ixs: Instruction[]): Promise<string> {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(wallet), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}

/** The chain clock (the fork's is slot-driven, not the wall clock): Clock sysvar `unix_timestamp`. */
async function chainNow(): Promise<bigint> {
  const r = await rpc.getAccountInfo(address("SysvarC1ock11111111111111111111111111111111"), { encoding: "base64" }).send();
  return Buffer.from(r.value!.data[0], "base64").readBigInt64LE(32);
}

export interface ForkTxOpts { engineKey: string; logAuthority: string }

/** The copy link `["copy", parent, leader]` read from chain (null when absent). */
export async function readLink(parent: string, leader: string): Promise<CopyLinkView | null> {
  const r = await rpc.getAccountInfo(address(pdas.copy(parent, leader)), { encoding: "base64" }).send();
  return r.value ? decodeCopyLink(Buffer.from(r.value.data[0], "base64")) : null;
}

export function forkTxPorts(o: ForkTxOpts): TxPorts {
  /** Rules for a fresh guard, from what the follower picked. Caps are in lots, from live prices. */
  async function rulesFor(symbols: string[], maxLossUsd: number, weekendReduced: boolean): Promise<Rules> {
    const listed = await allMarkets();
    const markets: [bigint, bigint][] = [];
    for (const s of symbols) {
      const m = listed.find((x) => x.symbol === s);
      if (!m) throw new ApiError(400, `unknown market ${s}`);
      const px = await midUsd(s);
      if (!(px > 0)) throw new ApiError(409, `${s} has no price right now, so a size cap cannot be set`);
      markets.push([BigInt(m.assetId), BigInt(Math.max(1, Math.floor((MAX_ORDER_USD / px) * dec(m))))]);
    }
    if (markets.length === 0) throw new ApiError(400, "pick at least one market");
    return {
      markets, maxNotionalUsd: BigInt(MAX_ORDER_USD) * 1_000_000n, maxPositionNotionalUsd: 10n * BigInt(MAX_ORDER_USD) * 1_000_000n,
      priceBandBps: 500, maxLeverageX100: 1_000, dailyLossBudgetQuote: BigInt(Math.round(maxLossUsd * 1e6)), lossWindowSecs: 86_400,
      weekendMode: weekendReduced ? 2 : 1, weekendMaxLeverageX100: 200, cooloffAfterLiqSecs: 86_400,
      loosenDelaySecs: MIN_FOLLOW_LOOSEN_DELAY, eventMaxLeverageX100: 0, eventWindowCapSecs: 0,
    };
  }

  /** Phoenix steps for a box are wallet-signed; the guard never moves money (docs/14). */
  async function phoenixBoxIxs(wallet: string, parent: string, child: string, index: number) {
    const keys = await exchangeKeys();
    const [logAuthorityAddress, globalConfigurationAddress] = await Promise.all([client.pda.getLogAuthorityAddress(), client.pda.getGlobalConfigurationAddress()]);
    return {
      keys,
      register: buildRegisterTraderIx({
        programAddress: client.pda.getProgramAddress(), logAuthorityAddress, globalConfigurationAddress,
        payer: wallet, trader: wallet as Authority, traderAccount: child as TraderAddress, maxPositions: 1n, traderPdaIndex: 0, traderSubaccountIndex: index,
      } as never),
      sync: buildSyncParentToChildIx({ traderWallet: wallet, parentTraderAccount: parent, childTraderAccount: child, globalTraderIndex: keys.globalTraderIndex } as never),
      transfer: (amount: bigint) => buildTransferCollateralIx({
        trader: wallet as Authority, srcTraderAccount: parent, dstTraderAccount: child, perpAssetMap: keys.perpAssetMap,
        globalTraderIndex: keys.globalTraderIndex, activeTraderBuffer: keys.activeTraderBuffer, amount,
      } as never),
      sweep: buildTransferCollateralChildToParentIx({
        trader: wallet as Authority, childTraderAccount: child, parentTraderAccount: parent, perpAssetMap: keys.perpAssetMap,
        globalTraderIndex: keys.globalTraderIndex, activeTraderBuffer: keys.activeTraderBuffer,
      } as never),
    };
  }
  const childOf = async (wallet: string, index: number) => (await client.pda.getTraderAddress({ authority: wallet as Authority, traderPdaIndex: 0, subaccountIndex: index })) as string;

  async function buildBox(req: Extract<BuildRequest, { action: "follow_box" | "box_top_up" | "box_stop" }>, wallet: string, parent: string) {
    if (!(await exists(parent))) throw new ApiError(409, "create and fund your Phoenix account first");
    const free = Number((await readTrader(parent)).state.quoteLotCollateral) / 1e6;

    if (req.action === "follow_box") {
      if (await exists(pdas.copy(parent, req.leaderTrader))) throw new ApiError(409, "you already copy this leader");
      if (free < req.boxUsd) throw new ApiError(409, `your account holds $${free.toFixed(2)}, less than the $${req.boxUsd} you want to put in this copy's box`);
      let index = 0;
      for (let i = 1; i <= 32 && !index; i++) if (!(await exists(await childOf(wallet, i)))) index = i;
      if (!index) throw new ApiError(409, "all 32 box slots are in use; stop a copy first");
      const child = await childOf(wallet, index);
      const mkt = (await allMarkets()).find((x) => x.symbol === req.market);
      if (!mkt) throw new ApiError(400, `unknown market ${req.market}`);
      const px = await midUsd(req.market);
      if (!(px > 0)) throw new ApiError(409, `${req.market} has no price right now, so a size cap cannot be set`);
      const rules: Rules = {
        markets: [[BigInt(mkt.assetId), BigInt(Math.max(1, Math.floor((MAX_ORDER_USD / px) * dec(mkt))))]],
        maxNotionalUsd: BigInt(MAX_ORDER_USD) * 1_000_000n, maxPositionNotionalUsd: 10n * BigInt(MAX_ORDER_USD) * 1_000_000n,
        priceBandBps: 500, maxLeverageX100: 1_000, dailyLossBudgetQuote: BigInt(Math.round(req.boxUsd * 1e6)), lossWindowSecs: 86_400,
        weekendMode: req.weekendReduced ? 2 : 1, weekendMaxLeverageX100: 200, cooloffAfterLiqSecs: 86_400,
        loosenDelaySecs: MIN_FOLLOW_LOOSEN_DELAY, eventMaxLeverageX100: 0, eventWindowCapSecs: 0,
      };
      const ph = await phoenixBoxIxs(wallet, parent, child, index);
      const amount = BigInt(Math.round(req.boxUsd * 1e6));
      const init: TxInstruction = {
        programId: GUARD_PROGRAM_ID,
        accounts: [
          { pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: child, isSigner: false, isWritable: false },
          { pubkey: pdas.limits(child), isSigner: false, isWritable: true }, { pubkey: SYSTEM, isSigner: false, isWritable: false },
        ],
        data: initLimitsData(rules),
      };
      const engine: TxInstruction = {
        programId: GUARD_PROGRAM_ID,
        accounts: [
          { pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: pdas.limits(child), isSigner: false, isWritable: false },
          { pubkey: pdas.caller(child, o.engineKey), isSigner: false, isWritable: true }, { pubkey: SYSTEM, isSigner: false, isWritable: false },
        ],
        data: registerCallerData(o.engineKey, 2 /* copy engine */, 0n, 0n),
      };
      const delegate = await client.ixs.buildDelegateTrader({ traderWallet: wallet, traderPdaIndex: 0, traderSubaccountIndex: index, newPositionAuthority: address(pdas.guard(child)) });
      const mk = await marketAccounts(mkt, o.logAuthority);
      const fol = followIsolatedInstruction(GUARD_PROGRAM_ID, child, parent, wallet, mk, {
        leaderTrader: req.leaderTrader, sizeRatioBps: req.sizeRatioBps, maxLossQuote: amount, leaderOperator: req.leaderOperator || undefined,
      });
      return [
        { label: `Open a box with $${req.boxUsd}`, tx: await unsigned(wallet, [ph.register as never, ph.sync as never, (await ph.transfer(amount)) as never]) },
        { label: "Put the guard on the box", tx: await unsigned(wallet, [delegate as never, toKit(init), toKit(engine)]) },
        { label: "Start copying inside the box", tx: await unsigned(wallet, [computeBudget(1_400_000), toKit(fol)]) },
      ];
    }

    const link = await readLink(parent, req.leaderTrader);
    if (!link?.box) throw new ApiError(404, "no box for that leader on this account");
    const child = link.box.childTrader;
    const index = link.box.childSubaccountIndex;
    const ph = await phoenixBoxIxs(wallet, parent, child, index);

    if (req.action === "box_top_up") {
      if (free < req.amountUsd) throw new ApiError(409, `your account holds $${free.toFixed(2)}, less than the $${req.amountUsd} top-up`);
      const amount = BigInt(Math.round(req.amountUsd * 1e6));
      return [{
        label: `Add $${req.amountUsd} to the box (copying pauses until your loosening delay passes)`,
        tx: await unsigned(wallet, [(await ph.transfer(amount)) as never, toKit(queueTopUpInstruction(GUARD_PROGRAM_ID, wallet, child, parent, req.leaderTrader, amount))]),
      }];
    }

    // box_stop: close the position (owner reduce-only, always allowed), then close the link and sweep the box home.
    const out: { label: string; tx: string }[] = [];
    const t = await readTrader(child);
    for (const e of t.positions.entries) {
      const lots = BigInt(e.value.baseLotPosition);
      if (lots === 0n) continue;
      const mkt = (await allMarkets()).find((x) => x.assetId === Number(e.key));
      if (!mkt) throw new ApiError(409, "the box holds a position in a market that is not listed right now");
      const long = lots > 0n;
      const mid = await midUsd(mkt.symbol);
      const ix = guardedReduceOnly(GUARD_PROGRAM_ID, child, wallet, await marketAccounts(mkt, o.logAuthority), {
        side: long ? Side.Ask : Side.Bid, priceInTicks: usdToTicks(mkt, long ? mid * 0.97 : mid * 1.03), numBaseLots: lots < 0n ? -lots : lots,
        clientOrderId: 1n,
      } as never);
      out.push({ label: `Close the box's ${mkt.symbol} position`, tx: await unsigned(wallet, [computeBudget(1_400_000), toKit(ix)]) });
    }
    out.push({
      label: "Stop copying and bring the box's money back",
      tx: await unsigned(wallet, [toKit(unfollowIsolatedInstruction(GUARD_PROGRAM_ID, wallet, child, parent, req.leaderTrader)), ph.sweep as never]),
    });
    return out;
  }

  const port = {
    async status(wallet: string): Promise<WalletStatus> {
      const trader = await traderOf(wallet);
      const registered = await exists(trader);
      let collateralUsd: number | null = null;
      if (registered) {
        try { collateralUsd = Number((await readTrader(trader)).state.quoteLotCollateral) / 1e6; } catch { /* not activated yet */ }
      }
      return {
        wallet, trader, registered, collateralUsd,
        guard: await exists(pdas.limits(trader)),
        engineAllowed: await exists(pdas.caller(trader, o.engineKey)),
        solLamports: Number((await rpc.getBalance(address(wallet)).send()).value),
      };
    },

    // FORK ONLY: free SOL and fake-USDC for a wallet that has none. Cheatcodes of the local fork; not a real faucet.
    async faucet(wallet: string) {
      await airdrop(wallet, 5);
      await call("surfnet_setTokenAccount", [wallet, USDC, { amount: 4_000_000_000 }]);
    },

    // FORK ONLY: stands in for Phoenix's invite-based activation (mainnet activates through an onboarder).
    async activate(wallet: string) {
      // Phoenix's public metadata host drops connections now and then; the script is safe to run again.
      for (let attempt = 1; ; attempt++) {
        try {
          await run("node", ["activate.ts", `addr:${wallet}`], { cwd: HERE, env: { ...process.env, NODE_OPTIONS: "--dns-result-order=ipv4first" }, timeout: 120_000 });
          return;
        } catch (e) {
          if (attempt >= 4) throw e;
          await new Promise((r) => setTimeout(r, 1_500 * attempt));
        }
      }
    },

    // The fork's RPC answers "Internal error" now and then on the first read of a large Phoenix account; reads are
    // safe to repeat, and an ApiError (a real refusal from our own checks) is never retried.
    async build(req: BuildRequest) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await port.buildOnce_(req);
        } catch (e) {
          if (e instanceof ApiError || attempt >= 4) throw e;
          await new Promise((r) => setTimeout(r, 700 * attempt));
        }
      }
    },

    async buildOnce_(req: BuildRequest) {
      const wallet = req.wallet;
      const trader = await traderOf(wallet);
      if (req.action === "register") {
        if (await exists(trader)) throw new ApiError(409, "this wallet already has a Phoenix account");
        const [logAuthorityAddress, globalConfigurationAddress] = await Promise.all([client.pda.getLogAuthorityAddress(), client.pda.getGlobalConfigurationAddress()]);
        const ix = buildRegisterTraderIx({
          programAddress: client.pda.getProgramAddress(), logAuthorityAddress, globalConfigurationAddress,
          payer: wallet, trader: wallet as Authority, traderAccount: trader as TraderAddress, maxPositions: 128n, traderPdaIndex: 0, traderSubaccountIndex: 0,
        });
        return [{ label: "Create your Phoenix account", tx: await unsigned(wallet, [ix as never]) }];
      }
      if (req.action === "deposit") {
        const usd = Number(req.amountUsd);
        if (!(usd > 0 && usd <= 100_000)) throw new ApiError(400, "amount must be between 0 and 100,000");
        const ix = await client.ixs.buildDepositFunds({ authority: wallet as Authority, amount: BigInt(Math.round(usd * 1e6)) });
        return [{ label: `Deposit $${usd} into your Phoenix account`, tx: await unsigned(wallet, [ix as never]) }];
      }
      if (req.action === "follow") {
        if (!(await exists(trader))) throw new ApiError(409, "create and fund your Phoenix account first");
        const out: { label: string; tx: string }[] = [];
        const setup: Instruction[] = [];
        const hasLimits = await exists(pdas.limits(trader));
        if (!hasLimits) {
          const rules = await rulesFor(req.markets, req.maxLossUsd, req.weekendReduced);
          const init: TxInstruction = {
            programId: GUARD_PROGRAM_ID,
            accounts: [
              { pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: trader, isSigner: false, isWritable: false },
              { pubkey: pdas.limits(trader), isSigner: false, isWritable: true }, { pubkey: SYSTEM, isSigner: false, isWritable: false },
            ],
            data: initLimitsData(rules),
          };
          setup.push(toKit(init));
          setup.push((await client.ixs.buildDelegateTrader({ traderWallet: wallet, traderPdaIndex: 0, traderSubaccountIndex: 0, newPositionAuthority: address(pdas.guard(trader)) })) as never);
        }
        if (!(await exists(pdas.caller(trader, o.engineKey)))) {
          setup.push(toKit({
            programId: GUARD_PROGRAM_ID,
            accounts: [
              { pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: pdas.limits(trader), isSigner: false, isWritable: false },
              { pubkey: pdas.caller(trader, o.engineKey), isSigner: false, isWritable: true }, { pubkey: SYSTEM, isSigner: false, isWritable: false },
            ],
            data: registerCallerData(o.engineKey, 2 /* copy engine */, 0n, 0n),
          }));
        }
        if (setup.length) out.push({ label: "Set up your guard", tx: await unsigned(wallet, setup) });
        const mk = await marketAccounts((await allMarkets()).find((x) => x.symbol === "SOL")!, o.logAuthority);
        const fol = followInstruction(GUARD_PROGRAM_ID, trader, wallet, mk, {
          leaderTrader: req.leaderTrader, sizeRatioBps: req.sizeRatioBps, maxLossQuote: BigInt(Math.round(req.maxLossUsd * 1e6)),
          leaderOperator: req.leaderOperator || undefined,
        });
        out.push({ label: "Start copying", tx: await unsigned(wallet, [computeBudget(1_400_000), toKit(fol)]) });
        return out;
      }
      if (req.action === "agent_connect") {
        if (!(await exists(trader))) throw new ApiError(409, "create and fund your Phoenix account first");
        const callerPda = pdas.caller(trader, req.agentKey);
        if (await exists(callerPda)) throw new ApiError(409, "that key is already allowed; remove it first to change its terms");
        const setup: Instruction[] = [];
        if (!(await exists(pdas.limits(trader)))) {
          const rules = await rulesFor(req.markets, req.maxLossUsd, req.weekendReduced);
          setup.push(toKit({
            programId: GUARD_PROGRAM_ID,
            accounts: [
              { pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: trader, isSigner: false, isWritable: false },
              { pubkey: pdas.limits(trader), isSigner: false, isWritable: true }, { pubkey: SYSTEM, isSigner: false, isWritable: false },
            ],
            data: initLimitsData(rules),
          }));
          setup.push((await client.ixs.buildDelegateTrader({ traderWallet: wallet, traderPdaIndex: 0, traderSubaccountIndex: 0, newPositionAuthority: address(pdas.guard(trader)) })) as never);
        }
        const expires = req.expiresHours > 0 ? (await chainNow()) + BigInt(req.expiresHours) * 3_600n : 0n;
        setup.push(toKit({
          programId: GUARD_PROGRAM_ID,
          accounts: [
            { pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: pdas.limits(trader), isSigner: false, isWritable: false },
            { pubkey: callerPda, isSigner: false, isWritable: true }, { pubkey: SYSTEM, isSigner: false, isWritable: false },
          ],
          data: registerCallerData(req.agentKey, 0 /* agent */, BigInt(Math.round(req.maxOrderUsd * 1e6)), expires),
        }));
        return [{ label: "Put the guard on your account and allow the agent", tx: await unsigned(wallet, setup) }];
      }
      if (req.action === "agent_remove") {
        const callerPda = pdas.caller(trader, req.agentKey);
        if (!(await exists(callerPda))) throw new ApiError(409, "that key is not registered on your account");
        const ix: TxInstruction = {
          programId: GUARD_PROGRAM_ID,
          accounts: [{ pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: pdas.limits(trader), isSigner: false, isWritable: false }, { pubkey: callerPda, isSigner: false, isWritable: true }],
          data: removeCallerData(req.agentKey),
        };
        return [{ label: "Stop allowing this agent", tx: await unsigned(wallet, [toKit(ix)]) }];
      }
      if (req.action === "follow_box" || req.action === "box_top_up" || req.action === "box_stop") return buildBox(req, wallet, trader);
      if (req.action === "pause" || req.action === "resume" || req.action === "revoke") {
        if (!(await exists(pdas.limits(trader)))) throw new ApiError(409, "this wallet has no guard to change");
        const limits = pdas.limits(trader);
        if (req.action === "revoke") {
          // Closes the copy-engine registration this app made, pauses, clears any queued change; then Phoenix hands the
          // account back to the wallet. (A caller account has no trader field, so others cannot be listed; they are inert
          // once the guard is paused and no longer holds the Phoenix authority.)
          const callers = (await exists(pdas.caller(trader, o.engineKey))) ? [pdas.caller(trader, o.engineKey)] : [];
          const revoke: TxInstruction = {
            programId: GUARD_PROGRAM_ID,
            accounts: [{ pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: limits, isSigner: false, isWritable: true }, ...callers.map((c) => ({ pubkey: c, isSigner: false, isWritable: true }))],
            data: Uint8Array.of(IX.REVOKE),
          };
          const back = await client.ixs.buildDelegateTrader({ traderWallet: wallet, traderPdaIndex: 0, traderSubaccountIndex: 0, newPositionAuthority: address(wallet) });
          // Close the copy links too, so nobody is still counted as copied after a revoke (only links that exist on chain).
          const unfollows: TxInstruction[] = [];
          for (const leader of req.action === "revoke" ? req.unfollow : []) {
            const link = pdas.copy(trader, leader);
            if (!(await exists(link))) continue;
            unfollows.push({
              programId: GUARD_PROGRAM_ID,
              accounts: [{ pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: limits, isSigner: false, isWritable: false }, { pubkey: link, isSigner: false, isWritable: true }],
              data: Uint8Array.from([IX.UNFOLLOW, ...decodeBase58(leader)]),
            });
          }
          return [
            { label: "Stop copying, pause the guard and close its callers", tx: await unsigned(wallet, [...unfollows, revoke].map(toKit)) },
            { label: "Take your Phoenix account back", tx: await unsigned(wallet, [back as never]) },
          ];
        }
        const ix: TxInstruction = {
          programId: GUARD_PROGRAM_ID,
          accounts: [{ pubkey: wallet, isSigner: true, isWritable: false }, { pubkey: limits, isSigner: false, isWritable: true }],
          data: Uint8Array.of(req.action === "pause" ? IX.PAUSE : IX.UNPAUSE),
        };
        return [{ label: req.action === "pause" ? "Stop all activity" : "Queue resuming (waits out your loosening delay)", tx: await unsigned(wallet, [toKit(ix)]) }];
      }
      throw new ApiError(400, "unknown action");
    },

    // Would the guard let this agent's market order through right now? Simulated against live state; nothing is sent
    // and no key is needed (the agent key is named as a signer but the simulation does not verify signatures).
    async checkOrder(req: OrderCheck): Promise<OrderVerdict> {
      const trader = await traderOf(req.wallet);
      if (!(await exists(pdas.limits(trader)))) throw new ApiError(409, "this wallet has no guard yet: connect an agent first");
      const m = (await allMarkets()).find((x) => x.symbol === req.market);
      if (!m) throw new ApiError(400, `unknown market ${req.market}`);
      const px = await midUsd(req.market);
      if (!(px > 0)) throw new ApiError(409, `${req.market} has no price right now`);
      const lots = BigInt(Math.max(1, Math.floor((req.sizeUsd / px) * dec(m))));
      const slip = req.side === "buy" ? 1.002 : 0.998; // a price limit 0.2% from the market: the guard refuses a market order without one
      const mk = await marketAccounts(m, o.logAuthority);
      const ix = guardedMarketOrder(GUARD_PROGRAM_ID, trader, req.agentKey, mk, { side: req.side === "buy" ? Side.Bid : Side.Ask, priceInTicks: usdToTicks(m, px * slip), numBaseLots: lots });
      const tx = await unsigned(req.wallet, [computeBudget(1_400_000), toKit(ix)]);
      const tested = `${req.side === "buy" ? "Buy" : "Sell"} about $${req.sizeUsd.toLocaleString("en-US")} of ${req.market} (${Number(lots) / dec(m)} ${req.market} at ${px.toFixed(2)}), sent by key ${req.agentKey.slice(0, 4)}…${req.agentKey.slice(-4)}`;
      const sim = await rpc.simulateTransaction(tx as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" } as never).send();
      const err = (sim.value as { err: unknown }).err;
      if (!err) return { verdict: "allowed", code: null, name: null, explain: "Every check passed: caller, market, size, price band, loss budget, session and leverage.", next: null, tested };
      const code = guardCodeFromTxError(JSON.parse(JSON.stringify(err, (_k, v) => (typeof v === "bigint" ? Number(v) : v))));
      if (code === undefined) return { verdict: "unavailable", code: null, name: null, explain: "The guard did not refuse this, but the venue could not take it right now (for example no liquidity on the test network).", next: null, tested };
      const g = guardError(code);
      return { verdict: "refused", code, name: g?.name ?? String(code), explain: g?.explain ?? "The guard refused it.", next: nextStepFor(code) ?? null, tested };
    },

    async send(txB64: string) {
      let sig: string;
      try {
        sig = (await rpc.sendTransaction(txB64 as never, { encoding: "base64", preflightCommitment: "confirmed" }).send()) as unknown as string;
      } catch (e) {
        const code = guardCode(e);
        const known = GUARD_ERRORS.find((x) => x.code === code);
        const ctx = (e as { context?: { logs?: string[] } }).context;
        console.error("tx refused:", (e as Error).message, ...(ctx?.logs ? ["\n" + ctx.logs.join("\n")] : []));
        throw new ApiError(422, known ? `${known.name} (${known.code}): ${known.explain}` : `the network refused the transaction${code !== null ? ` (code ${code})` : ""}`);
      }
      for (let i = 0; i < 60; i++) {
        const st = (await rpc.getSignatureStatuses([sig as never]).send()).value[0];
        if (st?.err) {
          const code = guardCode({ message: JSON.stringify(st.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) });
          const known = GUARD_ERRORS.find((x) => x.code === code);
          throw new ApiError(422, known ? `${known.name} (${known.code}): ${known.explain}` : "the transaction failed on chain");
        }
        if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return { signature: sig };
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new ApiError(504, "sent, but not confirmed yet");
    },
  };
  return port;
}


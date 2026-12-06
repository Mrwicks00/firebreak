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
import { buildRegisterTraderIx, createPhoenixClient, type Authority, type TraderAddress } from "@ellipsis-labs/rise";
import { API_URL, FORK_RPC, GUARD_PROGRAM_ID, address, airdrop, call, rpc } from "./fork.ts";
import { allMarkets, computeBudget, guardCode, marketAccounts, midUsd, pdas, toKit, type MarketInfo } from "./guardfork.ts";
import { readTrader } from "./adapters.ts";
import { IX, followInstruction, initLimitsData, registerCallerData, type Rules, type TxInstruction } from "../lib/ix.ts";
import { decodeBase58 } from "../lib/base58.ts";
import { GUARD_ERRORS } from "../lib/errors.ts";
import { ApiError } from "../leaderboard/api.ts";
import type { BuildRequest, TxPorts, WalletStatus } from "../account/api.ts";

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

export interface ForkTxOpts { engineKey: string; logAuthority: string }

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

  return {
    async status(wallet): Promise<WalletStatus> {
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
    async faucet(wallet) {
      await airdrop(wallet, 5);
      await call("surfnet_setTokenAccount", [wallet, USDC, { amount: 4_000_000_000 }]);
    },

    // FORK ONLY: stands in for Phoenix's invite-based activation (mainnet activates through an onboarder).
    async activate(wallet) {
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

    async build(req: BuildRequest) {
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

    async send(txB64) {
      let sig: string;
      try {
        sig = (await rpc.sendTransaction(txB64 as never, { encoding: "base64", preflightCommitment: "confirmed" }).send()) as unknown as string;
      } catch (e) {
        const code = guardCode(e);
        const known = GUARD_ERRORS.find((x) => x.code === code);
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
}


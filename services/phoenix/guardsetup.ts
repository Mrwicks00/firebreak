// Idempotent guard setup for a fork trader: limits, caller registrations, delegation of position authority.
import type { KeyPairSigner } from "@solana/kit";
import { address } from "@solana/kit";
import { GUARD_PROGRAM_ID, rpc, send } from "./fork.ts";
import { pdas, toKit } from "./guardfork.ts";
import { initLimitsData, registerCallerData, tightenLimitsData, type Rules, type TxInstruction } from "../lib/ix.ts";

const SYSTEM = "11111111111111111111111111111111";
const exists = async (a: string) => (await rpc.getAccountInfo(address(a), { encoding: "base64" }).send()).value !== null;

export const DEFAULT_RULES: Rules = {
  markets: [[0n, 2_000n], [39n, 100n]], // SOL up to 20 SOL/order, NVDA 0.1 share/order
  maxNotionalUsd: 500_000_000n, maxPositionNotionalUsd: 5_000_000_000n, // $500 / $5,000 in quote lots
  priceBandBps: 500, maxLeverageX100: 1_000, dailyLossBudgetQuote: 200_000_000n, lossWindowSecs: 86_400,
  weekendMode: 1, weekendMaxLeverageX100: 200, cooloffAfterLiqSecs: 0, loosenDelaySecs: 86_400, eventMaxLeverageX100: 0, eventWindowCapSecs: 0,
};

export async function ensureLimits(client: any, owner: KeyPairSigner, trader: string, rules: Rules = DEFAULT_RULES) {
  if (await exists(pdas.limits(trader))) return false;
  const init: TxInstruction = {
    programId: GUARD_PROGRAM_ID,
    accounts: [
      { pubkey: owner.address, isSigner: true, isWritable: true },
      { pubkey: trader, isSigner: false, isWritable: false },
      { pubkey: pdas.limits(trader), isSigner: false, isWritable: true },
      { pubkey: SYSTEM, isSigner: false, isWritable: false },
    ],
    data: initLimitsData(rules),
  };
  console.log("init_limits", await send([toKit(init)], owner));
  const del = await client.ixs.buildDelegateTrader({ traderWallet: owner.address, traderPdaIndex: 0, traderSubaccountIndex: 0, newPositionAuthority: address(pdas.guard(trader)) });
  console.log("delegate_trader -> guard PDA", await send([del as never], owner));
  return true;
}

export async function ensureCaller(owner: KeyPairSigner, trader: string, caller: string, role: number) {
  if (await exists(pdas.caller(trader, caller))) return false;
  const reg: TxInstruction = {
    programId: GUARD_PROGRAM_ID,
    accounts: [
      { pubkey: owner.address, isSigner: true, isWritable: true },
      { pubkey: pdas.limits(trader), isSigner: false, isWritable: false },
      { pubkey: pdas.caller(trader, caller), isSigner: false, isWritable: true },
      { pubkey: SYSTEM, isSigner: false, isWritable: false },
    ],
    data: registerCallerData(caller, role, 0n, 0n),
  };
  console.log(`register_caller (role ${role})`, await send([toKit(reg)], owner));
  return true;
}

/** Owner raises the loosen delay (a tightening, so it applies immediately); following requires >= 72h (6014). */
export async function ensureLoosenDelay(owner: KeyPairSigner, trader: string, rules: Rules, secs: number) {
  const ix: TxInstruction = {
    programId: GUARD_PROGRAM_ID,
    accounts: [
      { pubkey: owner.address, isSigner: true, isWritable: false },
      { pubkey: pdas.limits(trader), isSigner: false, isWritable: true },
    ],
    data: tightenLimitsData({ ...rules, loosenDelaySecs: secs }),
  };
  console.log(`tighten_limits (loosen delay -> ${secs / 3600}h)`, (await send([toKit(ix)], owner)).slice(0, 16) + "…");
}

// FORK ONLY: refresh Phoenix's perp asset map and the SOL/BTC market accounts from mainnet.
// The fork does not update oracle or market accounts on its own, so after a few hundred slots of use guarded orders
// refuse with 6013 MarkPriceStale and a leader's market order finds no liquidity. Safe to run any time.
//   node reset-marks.ts        (needs: fork up, .env with the RPC url sourced)
import { call } from "./fork.ts";
import { allMarkets, exchangeKeys } from "./guardfork.ts";

const k = await exchangeKeys();
const all = await allMarkets();
const accounts = [k.perpAssetMap, ...["SOL", "BTC"].flatMap((s) => { const m = all.find((x) => x.symbol === s)!; return [m.marketPubkey, m.splinePubkey]; })];
for (const a of accounts) {
  try {
    await call("surfnet_resetAccount", [a, { includeOwnedAccounts: false }]);
    console.log("refreshed", a.slice(0, 8));
  } catch (e) {
    console.log("could not refresh", a.slice(0, 8), String((e as Error).message).slice(0, 160));
  }
}
process.exit(0);

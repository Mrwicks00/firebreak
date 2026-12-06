// Demo data for the screens. It is clearly labelled "demo data" in the UI: it mirrors what the guard events and the
// leaderboard API return on the local fork, so the screens can be reviewed without a wallet or any funds.

// Codes and names are the guard's own (docs/03-PROGRAM-SPEC.md), in the order the pipeline runs them.
export const CHECKS = [
  { n: 1, name: "Allowed market", code: "6004" },
  { n: 2, name: "Order size", code: "6001" },
  { n: 3, name: "Notional cap", code: "6005" },
  { n: 4, name: "Price band", code: "6006" },
  { n: 5, name: "Leverage", code: "6007" },
  { n: 6, name: "Loss budget", code: "6008" },
  { n: 7, name: "Weekend session", code: "6009" },
  { n: 8, name: "Cool-off", code: "6010" },
] as const;

export const MARKETS = [
  { sym: "BTC", name: "Bitcoin", kind: "Crypto", logo: "/logos/btc.svg" },
  { sym: "SOL", name: "Solana", kind: "Crypto", logo: "/logos/sol.svg" },
  { sym: "NVDA", name: "Nvidia", kind: "Stocks", logo: "/logos/nvidia.svg" },
  { sym: "XAU", name: "Gold", kind: "Commodity", logo: "/logos/xau.svg" },
  { sym: "TSLA", name: "Tesla", kind: "Stocks", logo: "/logos/tesla.svg" },
  { sym: "ETH", name: "Ether", kind: "Crypto", logo: "/logos/eth.svg" },
] as const;

export const LOGO: Record<string, string> = Object.fromEntries(MARKETS.map((m) => [m.sym, m.logo]));

export interface Leader {
  id: string; name: string; handle: string; kind: "Crypto" | "Stocks"; ret30: number; dd: number; risk: number;
  followers: number; fee: number; curve: number[];
}
export const LEADERS: Leader[] = [
  { id: "l1", name: "Kestrel", handle: "7xKe…f3Qa", kind: "Crypto", ret30: 18.4, dd: 6.1, risk: 3, followers: 412, fee: 0.5, curve: [10, 12, 11, 14, 16, 15, 19, 22, 21, 26, 29, 31] },
  { id: "l2", name: "Halcyon", handle: "9mWb…2LdP", kind: "Stocks", ret30: 11.2, dd: 3.4, risk: 2, followers: 289, fee: 0.4, curve: [10, 11, 11, 12, 13, 13, 14, 16, 15, 17, 18, 19] },
  { id: "l3", name: "Northwind", handle: "4aRt…Zs8c", kind: "Crypto", ret30: 34.9, dd: 18.7, risk: 5, followers: 1043, fee: 1.0, curve: [10, 16, 12, 20, 15, 27, 22, 30, 24, 38, 33, 41] },
  { id: "l4", name: "Brackish", handle: "Dp3Y…q1Vn", kind: "Stocks", ret30: 7.8, dd: 2.2, risk: 1, followers: 156, fee: 0.3, curve: [10, 10.5, 11, 11.2, 11.6, 11.4, 12, 12.4, 12.9, 13.1, 13.6, 14] },
  { id: "l5", name: "Ironbark", handle: "Hv6N…c9Ke", kind: "Crypto", ret30: 22.6, dd: 9.9, risk: 4, followers: 640, fee: 0.75, curve: [10, 13, 12, 15, 14, 18, 17, 21, 20, 24, 23, 27] },
  { id: "l6", name: "Seaglass", handle: "Cq1P…m7Tt", kind: "Stocks", ret30: 14.9, dd: 5.3, risk: 3, followers: 331, fee: 0.5, curve: [10, 12, 11, 13, 14, 13, 15, 17, 16, 18, 19, 20] },
];

export const LIMITS = [
  ["Markets", "BTC · SOL · NVDA"],
  ["Max order", "$2,500"],
  ["Max position", "$10,000"],
  ["Price band", "±1.0%"],
  ["Max leverage", "5.0×"],
  ["Daily loss budget", "$50.00"],
  ["Weekend mode", "Reduced · 2×"],
  ["Cool-off after loss", "24 h"],
] as const;

export const FEED = [
  { t: "14:02:11", ok: true, text: "Agent bought 0.02 BTC at $97,412", note: "all 8 checks passed" },
  { t: "14:01:48", ok: false, text: "Agent tried to buy 40 SOL", note: "Blocked: over your per-order size cap (6001)" },
  { t: "13:58:20", ok: true, text: "Copy of Kestrel: sold 3 SOL", note: "mirrored at 50% size" },
  { t: "13:41:07", ok: false, text: "Agent tried to open NVDA while closed", note: "Blocked: weekend mode limits you to 2× (6007)" },
  { t: "13:30:55", ok: true, text: "Agent reduced BTC position", note: "reduce-only is never blocked" },
  { t: "13:12:09", ok: false, text: "Agent tried a SOL order 4% off the mark", note: "Blocked: outside your ±1% price band (6006)" },
] as const;

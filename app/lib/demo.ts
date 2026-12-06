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

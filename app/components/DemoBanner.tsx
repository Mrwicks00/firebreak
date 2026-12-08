// Shown on every page of the public demo: this is a test network, not real money.
export default function DemoBanner() {
  return (
    <div role="note" className="fixed inset-x-0 bottom-0 z-[60] border-t border-[var(--color-line)] bg-[#0a1411]/95 px-4 py-2 text-center text-[12px] text-white/70 backdrop-blur">
      <span className="font-medium text-[var(--color-mint)]">Test network, not real money.</span> This demo runs on a copy of Solana mainnet with free pretend funds. Nothing here touches real assets.
    </div>
  );
}

import type { Metadata, Viewport } from "next";
import "./globals.css";
import Nav from "@/components/Nav";
import DemoBanner from "@/components/DemoBanner";
import Backdrop from "@/components/Backdrop";
import { WalletProvider } from "@/lib/wallet";
import { WalletModal } from "@/components/WalletButton";

export const metadata: Metadata = {
  title: "Firebreak: limits your agent can't break",
  description: "A Solana program that checks every Phoenix perps order against limits you set. Copy trading, weekend mode and an escape hatch, enforced on-chain.",
};
export const viewport: Viewport = { themeColor: "#000000", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="grain min-h-screen">
        <WalletProvider>
          <Backdrop />
          <DemoBanner />
          <Nav />
          <main className="relative z-10">{children}</main>
          <WalletModal />
        </WalletProvider>
      </body>
    </html>
  );
}

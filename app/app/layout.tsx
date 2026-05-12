import type { Metadata } from "next";
import "./globals.css";
import { WalletProvider } from "./components/WalletProvider";
import { Header } from "./components/Header";
import { Footer } from "./components/Footer";
import { Toaster } from "./components/Toaster";

export const metadata: Metadata = {
  title: "Obscura",
  description:
    "Sealed-rate lending markets on Solana, powered by Arcium MPC.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <WalletProvider>
          <div className="relative min-h-screen overflow-x-hidden">
            <div className="pointer-events-none fixed inset-0 bg-[linear-gradient(180deg,_rgba(5,5,5,0.1),_rgba(5,5,5,0.76)),repeating-linear-gradient(0deg,_rgba(255,255,255,0.03)_0px,_rgba(255,255,255,0.03)_1px,_transparent_1px,_transparent_6px)]" />
            <div className="relative flex min-h-screen flex-col">
              <Header />
              <main className="flex-1">{children}</main>
              <Footer />
            </div>
            <Toaster />
          </div>
        </WalletProvider>
      </body>
    </html>
  );
}

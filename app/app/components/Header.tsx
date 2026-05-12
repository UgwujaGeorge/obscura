"use client";

import Link from "next/link";
import { EyeOff, Plus } from "lucide-react";
import { ConnectWalletButton } from "./ConnectWalletButton";

export function Header() {
  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#050505]/88 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center border border-accent bg-accent/15 text-accent">
            <EyeOff size={17} />
          </div>
          <div>
            <div className="text-base font-extrabold uppercase text-white">Obscura</div>
            <div className="font-mono text-[10px] uppercase text-zinc-500">Sealed-rate credit</div>
          </div>
        </Link>

        <nav className="hidden items-center border border-white/10 font-mono text-[11px] uppercase text-zinc-500 md:flex">
          <Link href="/" className="border-r border-white/10 px-4 py-3 hover:bg-white/5 hover:text-white">
            Browse
          </Link>
          <Link href="/create" className="border-r border-white/10 px-4 py-3 hover:bg-white/5 hover:text-white">
            Borrow
          </Link>
          <a href="#loans" className="border-r border-white/10 px-4 py-3 hover:bg-white/5 hover:text-white">
            Lend
          </a>
          <a
            href="https://rtg.arcium.com/rtg?category=developers"
            target="_blank"
            rel="noreferrer"
            className="px-4 py-3 hover:bg-white/5 hover:text-white"
          >
            RTG
          </a>
        </nav>

        <div className="flex items-center gap-2">
          <Link
            href="/create"
            className="action-secondary hidden px-3 py-2.5 font-mono text-[11px] font-bold sm:inline-flex"
          >
            <Plus size={14} /> Borrow USDC
          </Link>
          <ConnectWalletButton />
        </div>
      </div>
    </header>
  );
}

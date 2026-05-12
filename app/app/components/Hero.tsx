import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowDown, ArrowRight, LockKeyhole, ShieldCheck } from "lucide-react";

export function Hero() {
  return (
    <section className="relative overflow-hidden border-b border-white/10">
      <div className="obscura-grid absolute inset-0 opacity-35" />
      <div className="scanline relative mx-auto grid min-h-[560px] max-w-7xl content-between px-6 py-16 sm:min-h-[620px] sm:py-16">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="protocol-label">
            <span className="h-2 w-2 bg-signal" />
            [live] // arcium + solana
          </div>
          <div className="hidden border border-white/10 px-4 py-2 font-mono text-xs uppercase text-zinc-500 sm:block">
            Reverse auction // lowest rate wins
          </div>
        </div>

        <div className="max-w-6xl">
          <h1 className="text-6xl font-semibold uppercase leading-none text-white sm:text-7xl lg:text-8xl">
            Obscura
            <span className="mt-4 block max-w-3xl font-mono text-sm font-medium uppercase leading-7 text-accent-soft sm:text-base">
              Sealed-rate lending on Solana
            </span>
          </h1>
          <div className="mt-8 grid gap-5 lg:grid-cols-[0.9fr_1.1fr] lg:items-end">
            <p className="max-w-3xl font-mono text-sm uppercase leading-7 text-zinc-400 sm:text-base">
              Borrowers post collateral. Lenders compete in silence. Arcium MPC
              reveals only the lowest APR after the bidding window closes.
            </p>
            <div className="grid grid-cols-3 border border-white/10 bg-black/45 font-mono text-xs uppercase text-zinc-500">
              <Metric label="Private input" value="APR" tone="text-accent-soft" />
              <Metric label="Public escrow" value="USDC" tone="text-skybit" />
              <Metric label="Settlement" value="Fixed term" tone="text-signal" />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-5">
          <div className="flex flex-wrap gap-3">
            <a
              href="#loans"
              className="action-primary px-6 py-4 font-mono text-xs sm:px-8"
            >
              Lend USDC <ArrowRight size={16} />
            </a>
            <Link
              href="/create"
              className="action-secondary px-6 py-4 font-mono text-xs font-bold sm:px-8"
            >
              <LockKeyhole size={15} /> Borrow USDC
            </Link>
          </div>
          <a
            href="#protocol"
            className="inline-flex items-center gap-2 font-mono text-xs uppercase text-zinc-500 hover:text-white"
          >
            Protocol flow <ArrowDown size={14} />
          </a>
        </div>
      </div>

      <div className="relative border-t border-white/10 bg-[#070707]">
        <div className="mx-auto grid max-w-7xl divide-y divide-white/10 px-6 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <Ticker icon={<ShieldCheck size={15} />} label="Encrypted bids" value="x25519 + Rescue" />
          <Ticker label="Winner selection" value="Arcium MPC" />
          <Ticker label="Loser rates" value="Never revealed" />
        </div>
      </div>
    </section>
  );
}

function Metric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: string;
}) {
  return (
    <div className="border-r border-white/10 p-4 last:border-r-0">
      <div>{label}</div>
      <div className={`mt-2 text-sm font-bold ${tone}`}>{value}</div>
    </div>
  );
}

function Ticker({
  icon,
  label,
  value,
}: {
  icon?: ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-4 font-mono text-xs uppercase">
      <span className="flex items-center gap-2 text-zinc-500">
        {icon}
        {label}
      </span>
      <span className="text-white">{value}</span>
    </div>
  );
}

"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { ArrowUpRight, Clock3, Lock, Users } from "lucide-react";
import { CountdownTimer } from "./CountdownTimer";
import type { LoanRequestWithKey } from "../lib/auction";
import {
  basisPointsToApr,
  deriveLoanViewState,
  formatUsdc,
  formatWsol,
  stateBadgeClass,
  truncateAddress,
} from "../lib/format";

export function AuctionCard({ auction }: { auction: LoanRequestWithKey }) {
  const state = deriveLoanViewState(auction.account);

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22 }}
    >
      <Link
        href={`/loan/${auction.publicKey.toBase58()}`}
        className="umbra-panel umbra-card-hover block min-h-full p-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div
            className={`border px-2.5 py-1 font-mono text-[10px] font-bold uppercase ${stateBadgeClass(
              state
            )}`}
          >
            {state}
          </div>
          <ArrowUpRight size={18} className="text-zinc-500" />
        </div>

        <div className="mt-8">
          <div className="font-mono text-xs uppercase text-zinc-600">
            Principal requested
          </div>
          <h3 className="mt-2 text-4xl font-extrabold uppercase leading-none text-white">
            {formatUsdc(auction.account.principalAmount)}
          </h3>
          <p className="mt-4 font-mono text-xs uppercase text-zinc-500">
            Borrower {truncateAddress(auction.account.borrower)}
          </p>
        </div>

        <div className="mt-7 grid grid-cols-2 border border-white/10 font-mono text-xs uppercase">
          <Data icon={<Users size={13} />} label="Offers" value={String(auction.account.offerCount)} />
          <Data
            icon={<Clock3 size={13} />}
            label={state === "Active" ? "Closes" : "Rate"}
            value={
              state === "Active" ? (
                <CountdownTimer endTs={auction.account.biddingEndTs.toNumber()} />
              ) : auction.account.hasValidLender ? (
                basisPointsToApr(auction.account.winningRateBps)
              ) : (
                "Sealed"
              )
            }
          />
          <Data label="Collateral" value={formatWsol(auction.account.collateralAmount)} />
          <Data label="Term" value={`${auction.account.termDays}d`} />
        </div>

        <div className="mt-6 flex items-center justify-between border-t border-white/10 pt-4 font-mono text-xs uppercase text-zinc-500">
          <span className="inline-flex items-center gap-2">
            <Lock size={13} className="text-accent" />
            Lender identities masked
          </span>
          <span className="text-white">Open</span>
        </div>
      </Link>
    </motion.div>
  );
}

function Data({
  icon,
  label,
  value,
}: {
  icon?: ReactNode;
  label: string;
  value: ReactNode;
}) {
  return (
    <div className="border-b border-r border-white/10 p-3 even:border-r-0 [&:nth-last-child(-n+2)]:border-b-0">
      <div className="flex items-center gap-2 text-zinc-600">
        {icon}
        {label}
      </div>
      <div className="mt-2 font-bold text-white">{value}</div>
    </div>
  );
}

"use client";

import Link from "next/link";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { AuctionCard } from "./components/AuctionCard";
import { Hero } from "./components/Hero";
import { HowItWorks } from "./components/HowItWorks";
import { AuctionCardSkeleton } from "./components/Skeleton";
import { useLoanRequests } from "./lib/auction";
import { deriveLoanViewState } from "./lib/format";

export default function HomePage() {
  const { loanRequests, loading, error } = useLoanRequests();
  const activeLoanRequests =
    loanRequests?.filter((entry) => {
      const state = deriveLoanViewState(entry.account);
      return (
        state === "Active" ||
        state === "BiddingClosed" ||
        state === "LenderSelectionPending" ||
        state === "ReadyToActivate" ||
        state === "LoanActive" ||
        state === "Overdue"
      );
    }) ?? [];

  return (
    <div>
      <Hero />

      <section className="mx-auto max-w-7xl px-6 py-14">
        <HowItWorks />
      </section>

      <section id="loans" className="mx-auto max-w-7xl px-6 pb-24">
        <div className="mb-6 border-y border-white/10 py-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="font-mono text-xs font-bold uppercase text-accent">
                Marketplace // sealed-rate book
              </p>
              <h2 className="mt-2 text-4xl font-extrabold uppercase text-white sm:text-6xl">
                Live credit requests
              </h2>
            </div>

            <Link
              href="/create"
              className="action-secondary px-5 py-3 font-mono text-xs font-bold"
            >
              <LockKeyhole size={14} />
              Open Request
              <ArrowRight size={14} />
            </Link>
          </div>
        </div>

        <div className="mb-6 grid border border-white/10 font-mono text-xs uppercase text-zinc-500 sm:grid-cols-4">
          <div>
            <div className="border-b border-white/10 p-3 sm:border-b-0 sm:border-r">
              Active markets
              <span className="ml-2 font-bold text-white">
                {activeLoanRequests.length}
              </span>
            </div>
          </div>
          <div className="border-b border-white/10 p-3 sm:border-b-0 sm:border-r">
            Bidding mode <span className="ml-2 font-bold text-accent-soft">Blind</span>
          </div>
          <div className="border-b border-white/10 p-3 sm:border-b-0 sm:border-r">
            Winner rule <span className="ml-2 font-bold text-signal">Lowest APR</span>
          </div>
          <div className="p-3">
            Losers <span className="ml-2 font-bold text-skybit">Sealed forever</span>
          </div>
        </div>

        {loading ? (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }).map((_, index) => (
              <AuctionCardSkeleton key={index} />
            ))}
          </div>
        ) : null}

        {!loading && error ? (
          <div className="umbra-panel p-6 font-mono text-sm uppercase text-[#ff526f]">
            {error}
          </div>
        ) : null}

        {!loading && !error && activeLoanRequests.length === 0 ? (
          <div className="umbra-panel grid min-h-72 place-items-center p-8 text-center">
            <p className="text-4xl font-extrabold uppercase text-white">
              No active requests
            </p>
            <p className="mt-3 max-w-xl font-mono text-xs uppercase leading-6 text-zinc-500">
              Borrowers can lock collateral and request USDC. Lenders compete on
              rate without revealing their offers.
            </p>
          </div>
        ) : null}

        {!loading && !error && activeLoanRequests.length > 0 ? (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {activeLoanRequests.map((loanRequest) => (
              <AuctionCard
                key={loanRequest.publicKey.toBase58()}
                auction={loanRequest}
              />
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}

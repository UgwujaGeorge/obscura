"use client";

import { Program } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import { useEffect, useRef, useState } from "react";
import { lenderOfferPda } from "./pdas";
import { useObscuraProgram, useReadOnlyProgram } from "./program";
import type { Obscura } from "../../idl/obscura";

export type LoanRequestAccount = Awaited<
  ReturnType<Program<Obscura>["account"]["loanRequest"]["fetch"]>
>;

export type LenderOfferAccount = Awaited<
  ReturnType<Program<Obscura>["account"]["lenderOffer"]["fetch"]>
>;

export type LoanRequestWithKey = {
  publicKey: PublicKey;
  account: LoanRequestAccount;
};

export type LenderOfferWithKey = {
  publicKey: PublicKey;
  account: LenderOfferAccount;
};

export function useLoanRequests() {
  const program = useReadOnlyProgram();
  const [loanRequests, setLoanRequests] = useState<LoanRequestWithKey[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    setLoading(true);
    setError(null);

    (async () => {
      try {
        const accounts = await program.account.loanRequest.all();
        accounts.sort(
          (a, b) => b.account.biddingEndTs.toNumber() - a.account.biddingEndTs.toNumber()
        );

        if (!cancelled) {
          setLoanRequests(
            accounts.map((entry) => ({
              publicKey: entry.publicKey,
              account: entry.account,
            }))
          );
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [program]);

  return { loanRequests, loading, error };
}

export function useLoanRequest(address: PublicKey | null) {
  const { connection } = useConnection();
  const program = useObscuraProgram();
  const [loanRequest, setLoanRequest] = useState<LoanRequestAccount | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const subId = useRef<number | null>(null);

  useEffect(() => {
    if (!address) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const account = await program.account.loanRequest.fetch(address);
        if (!cancelled) {
          setLoanRequest(account);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    subId.current = connection.onAccountChange(
      address,
      (info) => {
        try {
          const decoded = program.coder.accounts.decode<LoanRequestAccount>(
            "loanRequest",
            info.data
          );
          setLoanRequest(decoded);
        } catch {
          // Ignore transient decode failures while the account updates.
        }
      },
      "confirmed"
    );

    return () => {
      cancelled = true;
      if (subId.current !== null) {
        connection.removeAccountChangeListener(subId.current);
        subId.current = null;
      }
    };
  }, [address?.toBase58(), connection, program]); // eslint-disable-line react-hooks/exhaustive-deps

  return { loanRequest, loading, error };
}

export function useLenderOffers(loanRequest: PublicKey | null) {
  const program = useReadOnlyProgram();
  const [offers, setOffers] = useState<LenderOfferWithKey[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!loanRequest) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const accounts = await program.account.lenderOffer.all([
          {
            memcmp: {
              offset: 8,
              bytes: loanRequest.toBase58(),
            },
          },
        ]);

        accounts.sort((a, b) => a.account.lenderIndex - b.account.lenderIndex);

        if (!cancelled) {
          setOffers(
            accounts.map((entry) => ({
              publicKey: entry.publicKey,
              account: entry.account,
            }))
          );
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loanRequest?.toBase58(), program, refreshKey]);

  return {
    offers,
    loading,
    error,
    refresh: () => setRefreshKey((current) => current + 1),
  };
}

export function useMyLenderOffer(
  loanRequest: PublicKey | null,
  wallet: PublicKey | null
) {
  const program = useReadOnlyProgram();
  const [offer, setOffer] = useState<LenderOfferAccount | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!loanRequest || !wallet) {
      setOffer(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    (async () => {
      try {
        const account = await program.account.lenderOffer.fetchNullable(
          lenderOfferPda(loanRequest, wallet)
        );
        if (!cancelled) {
          setOffer(account);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setOffer(null);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loanRequest?.toBase58(), wallet?.toBase58(), program, refreshKey]);

  return {
    offer,
    loading,
    refresh: () => setRefreshKey((current) => current + 1),
  };
}

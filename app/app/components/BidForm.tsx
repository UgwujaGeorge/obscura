"use client";

import { useEffect, useState } from "react";
import { AnchorProvider } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Loader2, Lock, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { USDC_MINT } from "../lib/constants";
import { encryptRateOffer, getMXEPublicKeyWithRetry } from "../lib/encryption";
import { aprPercentToBps, formatUsdc } from "../lib/format";
import { lenderOfferPda, principalEscrowPda } from "../lib/pdas";
import { useObscuraProgram } from "../lib/program";

export function BidForm({
  loanRequestKey,
  principalAmount,
  onSubmitted,
}: {
  loanRequestKey: PublicKey;
  principalAmount: bigint;
  onSubmitted: () => void;
}) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const program = useObscuraProgram();

  const [rateAprPercent, setRateAprPercent] = useState("10.00");
  const [busy, setBusy] = useState(false);
  const [sealed, setSealed] = useState(false);
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [balanceRaw, setBalanceRaw] = useState<bigint>(0n);

  useEffect(() => {
    const publicKey = wallet.publicKey;
    if (!publicKey) {
      setBalanceRaw(0n);
      return;
    }

    let cancelled = false;

    (async () => {
      try {
        const ata = getAssociatedTokenAddressSync(USDC_MINT, publicKey);
        const balance = await connection.getTokenAccountBalance(ata);
        if (!cancelled) {
          setBalanceRaw(BigInt(balance.value.amount));
        }
      } catch {
        if (!cancelled) {
          setBalanceRaw(0n);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [connection, wallet.publicKey, faucetBusy]);

  const rateValue = Number(rateAprPercent);
  const rateError =
    rateAprPercent.length > 0 && !(rateValue >= 0 && rateValue <= 100)
      ? "Rate must be between 0.00% and 100.00% APR."
      : null;

  const hasEnoughUsdc = balanceRaw >= principalAmount;
  const isValid =
    !!wallet.publicKey &&
    !Number.isNaN(rateValue) &&
    rateValue >= 0 &&
    rateValue <= 100 &&
    hasEnoughUsdc;

  async function requestFaucet() {
    if (!wallet.publicKey) return;

    setFaucetBusy(true);
    const toastId = toast.loading("Minting test USDC...");

    try {
      const response = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipient: wallet.publicKey.toBase58() }),
      });

      const payload = (await response.json()) as {
        error?: string;
        signature?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error || "Faucet request failed");
      }

      toast.success("Test USDC minted.", {
        id: toastId,
        description: payload.signature,
      });
      setFaucetBusy(false);
    } catch (error) {
      toast.error("Faucet failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
      setFaucetBusy(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !wallet.publicKey ||
      !wallet.signTransaction ||
      !wallet.signAllTransactions ||
      !isValid
    ) {
      return;
    }

    setBusy(true);
    setSealed(true);
    const toastId = toast.loading("Encrypting rate...");

    try {
      const provider = new AnchorProvider(
        connection,
        {
          publicKey: wallet.publicKey,
          signTransaction: wallet.signTransaction,
          signAllTransactions: wallet.signAllTransactions,
        } as never,
        { commitment: "confirmed" }
      );
      const mxePublicKey = await getMXEPublicKeyWithRetry(
        provider,
        program.programId
      );
      const encrypted = encryptRateOffer(
        aprPercentToBps(rateAprPercent),
        mxePublicKey
      );
      const principalEscrow = principalEscrowPda(loanRequestKey);

      toast.loading("Locking principal...", { id: toastId });
      await program.methods
        .submitRateOffer(
          encrypted.encryptedRateBps,
          encrypted.encryptedActive,
          encrypted.encryptedPubkey,
          encrypted.nonce
        )
        .accountsPartial({
          lender: wallet.publicKey,
          loanRequest: loanRequestKey,
          lenderOffer: lenderOfferPda(loanRequestKey, wallet.publicKey),
          usdcMint: USDC_MINT,
          lenderUsdcAta: getAssociatedTokenAddressSync(
            USDC_MINT,
            wallet.publicKey
          ),
          principalEscrow,
          principalEscrowAta: getAssociatedTokenAddressSync(
            USDC_MINT,
            principalEscrow,
            true
          ),
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("Sealed offer submitted.", { id: toastId });
      setRateAprPercent("10.00");
      onSubmitted();
    } catch (error) {
      toast.error("Offer submission failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
      setTimeout(() => setSealed(false), 600);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className="font-mono text-xs font-bold uppercase text-zinc-500">
          Your interest rate (% APR)
        </label>
        <div className="mt-2 flex h-12 items-center border border-white/10 bg-black/35 px-4 font-mono text-sm text-white">
          {sealed ? "••••••••" : null}
          {!sealed ? (
            <input
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={rateAprPercent}
              onChange={(event) => setRateAprPercent(event.target.value)}
              className="w-full bg-transparent outline-none"
              placeholder="7.50"
            />
          ) : null}
        </div>
        {rateError ? <p className="mt-2 text-xs text-red-300">{rateError}</p> : null}
      </div>

      <p className="border border-white/10 bg-white/[0.03] px-4 py-3 font-mono text-xs uppercase leading-6 text-zinc-500">
        Your rate is encrypted client-side. If you win, your USDC funds the loan
        and you receive principal plus interest at repayment. If you lose, your
        USDC is refunded in full.
      </p>

      <div className="border border-white/10 bg-white/[0.03] px-4 py-3 font-mono text-xs uppercase text-zinc-400">
        <div className="flex items-center justify-between gap-3">
          <span>USDC balance</span>
          <span className="font-mono text-white">{formatUsdc(balanceRaw)}</span>
        </div>
        <div className="mt-2 flex items-center justify-between gap-3">
          <span>Principal required</span>
          <span className="font-mono text-white">{formatUsdc(principalAmount)}</span>
        </div>
      </div>

      {!hasEnoughUsdc ? (
        <button
          type="button"
          onClick={() => void requestFaucet()}
          disabled={faucetBusy || !wallet.publicKey}
          className="action-secondary w-full px-5 py-3 font-mono text-xs font-bold disabled:cursor-not-allowed disabled:opacity-50"
        >
          {faucetBusy ? <Loader2 size={16} className="animate-spin" /> : null}
          Get test USDC
        </button>
      ) : null}

      <button
        type="submit"
        disabled={!isValid || busy}
        className="action-primary w-full px-5 py-4 font-mono text-xs disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? (
          <>
            <Loader2 size={16} className="animate-spin" />
            Sealing Offer...
          </>
        ) : (
          <>
            <Lock size={14} />
            Submit Sealed Offer
            <Sparkles size={14} />
          </>
        )}
      </button>
    </form>
  );
}

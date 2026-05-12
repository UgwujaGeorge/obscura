"use client";

import { useEffect, useState } from "react";
import { AnchorProvider, BN } from "@coral-xyz/anchor";
import { useRouter } from "next/navigation";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { SystemProgram, Transaction } from "@solana/web3.js";
import { EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { USDC_MINT, WSOL_MINT } from "../lib/constants";
import { encryptRateOffer, getMXEPublicKeyWithRetry } from "../lib/encryption";
import { formatUsdc, formatWsol, parseUsdcInput, parseWsolInput } from "../lib/format";
import {
  collateralEscrowPda,
  loanRequestPda,
  principalEscrowPda,
} from "../lib/pdas";
import { useObscuraProgram } from "../lib/program";

const TERM_OPTIONS = [7, 14, 30, 90];

export default function CreateLoanRequestPage() {
  const { connection } = useConnection();
  const wallet = useWallet();
  const router = useRouter();
  const program = useObscuraProgram();

  const [loanId, setLoanId] = useState(String(Date.now()));
  const [collateralAmount, setCollateralAmount] = useState("2");
  const [principalAmount, setPrincipalAmount] = useState("200");
  const [termDays, setTermDays] = useState(7);
  const [biddingWindowMinutes, setBiddingWindowMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [wsolBalanceRaw, setWsolBalanceRaw] = useState<bigint>(0n);
  const [solBalanceRaw, setSolBalanceRaw] = useState<bigint>(0n);

  useEffect(() => {
    const publicKey = wallet.publicKey;
    if (!publicKey) {
      setWsolBalanceRaw(0n);
      setSolBalanceRaw(0n);
      return;
    }

    let cancelled = false;

    (async () => {
      try {
        const wsolAta = getAssociatedTokenAddressSync(WSOL_MINT, publicKey);
        const [wsolBalance, solBalance] = await Promise.all([
          connection
            .getTokenAccountBalance(wsolAta)
            .then((result) => BigInt(result.value.amount))
            .catch(() => 0n),
          connection.getBalance(publicKey).then((value) => BigInt(value)),
        ]);

        if (!cancelled) {
          setWsolBalanceRaw(wsolBalance);
          setSolBalanceRaw(solBalance);
        }
      } catch {
        if (!cancelled) {
          setWsolBalanceRaw(0n);
          setSolBalanceRaw(0n);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [connection, wallet.publicKey, busy]);

  const collateralRaw = parseWsolInput(collateralAmount);
  const principalRaw = parseUsdcInput(principalAmount);
  const now = Math.floor(Date.now() / 1000);
  const biddingEndTs = now + biddingWindowMinutes * 60;

  const collateralError =
    collateralAmount.length > 0 && collateralRaw <= 0n
      ? "Collateral must be greater than zero."
      : null;
  const principalError =
    principalAmount.length > 0 && principalRaw <= 0n
      ? "Principal must be greater than zero."
      : null;

  const canSubmit =
    !!wallet.publicKey &&
    !!wallet.signTransaction &&
    !!wallet.signAllTransactions &&
    collateralRaw > 0n &&
    principalRaw > 0n;

  async function ensureWrappedSol(targetAmount: bigint) {
    if (!wallet.publicKey || !wallet.signTransaction || !wallet.signAllTransactions) {
      throw new Error("Wallet is not ready");
    }

    const provider = new AnchorProvider(
      connection,
      {
        publicKey: wallet.publicKey,
        signTransaction: wallet.signTransaction,
        signAllTransactions: wallet.signAllTransactions,
      } as never,
      { commitment: "confirmed" }
    );

    const borrowerWsolAta = getAssociatedTokenAddressSync(WSOL_MINT, wallet.publicKey);
    const existingAta = await connection.getAccountInfo(borrowerWsolAta);
    const currentBalance = existingAta
      ? BigInt((await connection.getTokenAccountBalance(borrowerWsolAta)).value.amount)
      : 0n;

    if (currentBalance >= targetAmount) {
      return borrowerWsolAta;
    }

    const shortfall = targetAmount - currentBalance;
    const tx = new Transaction();

    if (!existingAta) {
      tx.add(
        createAssociatedTokenAccountInstruction(
          wallet.publicKey,
          borrowerWsolAta,
          wallet.publicKey,
          WSOL_MINT
        )
      );
    }

    tx.add(
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: borrowerWsolAta,
        lamports: Number(shortfall),
      }),
      createSyncNativeInstruction(borrowerWsolAta)
    );

    await provider.sendAndConfirm(tx, [], { commitment: "confirmed" });
    return borrowerWsolAta;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!wallet.publicKey || !canSubmit) return;

    setBusy(true);
    const toastId = toast.loading("Preparing collateral...");

    try {
      const borrowerWsolAta = await ensureWrappedSol(collateralRaw);
      const provider = new AnchorProvider(
        connection,
        {
          publicKey: wallet.publicKey,
          signTransaction: wallet.signTransaction!,
          signAllTransactions: wallet.signAllTransactions!,
        } as never,
        { commitment: "confirmed" }
      );
      const mxePublicKey = await getMXEPublicKeyWithRetry(provider, program.programId);
      const sentinel = encryptRateOffer(0n, mxePublicKey, false);
      const loanKey = loanRequestPda(wallet.publicKey, BigInt(loanId));
      const collateralEscrow = collateralEscrowPda(loanKey);
      const principalEscrow = principalEscrowPda(loanKey);

      toast.loading("Creating loan request...", { id: toastId });
      await program.methods
        .createLoanRequest(
          new BN(loanId),
          new BN(collateralRaw.toString()),
          new BN(principalRaw.toString()),
          termDays,
          new BN(biddingEndTs),
          sentinel.encryptedRateBps,
          sentinel.encryptedActive,
          sentinel.encryptedPubkey,
          sentinel.nonce
        )
        .accountsPartial({
          borrower: wallet.publicKey,
          usdcMint: USDC_MINT,
          wsolMint: WSOL_MINT,
          borrowerWsolAta,
          loanRequest: loanKey,
          collateralEscrow,
          collateralEscrowAta: getAssociatedTokenAddressSync(
            WSOL_MINT,
            collateralEscrow,
            true
          ),
          principalEscrow,
          principalEscrowAta: getAssociatedTokenAddressSync(
            USDC_MINT,
            principalEscrow,
            true
          ),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("Loan request created.", { id: toastId });
      router.push(`/loan/${loanKey.toBase58()}`);
    } catch (error) {
      toast.error("Loan request failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-7xl px-6 py-12 sm:py-16">
      <div className="mb-8 border-y border-white/10 py-6">
        <p className="font-mono text-xs font-bold uppercase text-accent">
          Borrow terminal // lock collateral
        </p>
        <h1 className="mt-3 max-w-5xl text-5xl font-extrabold uppercase leading-none text-white sm:text-7xl">
          Open a sealed rate request
        </h1>
        <p className="mt-5 max-w-3xl font-mono text-xs uppercase leading-6 text-zinc-500">
          Request fixed-term USDC against wSOL collateral. Lenders compete on
          rate in private, and only the winning rate is revealed.
        </p>
      </div>

      <div className="grid gap-8 lg:grid-cols-[1.05fr_0.95fr]">
        <form onSubmit={handleSubmit} className="umbra-panel p-5 sm:p-7">
          <div className="space-y-5">
            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <label className="font-mono text-xs font-bold uppercase text-zinc-500">
                  Collateral amount (wSOL)
                </label>
                <input
                  value={collateralAmount}
                  onChange={(event) => setCollateralAmount(event.target.value)}
                  className="obscura-input mt-2 font-mono text-sm"
                  placeholder="2.0"
                />
                {collateralError ? (
                  <p className="mt-2 text-xs text-red-300">{collateralError}</p>
                ) : null}
              </div>

              <div>
                <label className="font-mono text-xs font-bold uppercase text-zinc-500">
                  Principal amount (USDC)
                </label>
                <input
                  value={principalAmount}
                  onChange={(event) => setPrincipalAmount(event.target.value)}
                  className="obscura-input mt-2 font-mono text-sm"
                  placeholder="200"
                />
                {principalError ? (
                  <p className="mt-2 text-xs text-red-300">{principalError}</p>
                ) : null}
              </div>
            </div>

            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <label className="font-mono text-xs font-bold uppercase text-zinc-500">
                  Loan term (days)
                </label>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={termDays}
                  onChange={(event) => setTermDays(Number(event.target.value))}
                  className="obscura-input mt-2 font-mono text-sm"
                />
                <div className="mt-3 flex flex-wrap gap-2">
                  {TERM_OPTIONS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setTermDays(value)}
                      className={`border px-3 py-1 font-mono text-xs font-bold uppercase ${
                        termDays === value
                          ? "border-accent bg-accent/20 text-accent-soft"
                          : "border-white/10 bg-white/5 text-zinc-400"
                      }`}
                    >
                      {value}d
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="font-mono text-xs font-bold uppercase text-zinc-500">
                  Bidding window (minutes)
                </label>
                <input
                  type="number"
                  min={1}
                  max={10080}
                  value={biddingWindowMinutes}
                  onChange={(event) =>
                    setBiddingWindowMinutes(Number(event.target.value))
                  }
                  className="obscura-input mt-2 font-mono text-sm"
                />
              </div>
            </div>

            <div className="border border-white/10 bg-white/[0.03] px-4 py-3 font-mono text-xs uppercase text-zinc-400">
              <div className="flex items-center justify-between gap-3">
                <span>wSOL balance</span>
                <span className="font-mono text-white">
                  {formatWsol(wsolBalanceRaw)}
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3">
                <span>SOL balance</span>
                <span className="font-mono text-white">{formatWsol(solBalanceRaw)}</span>
              </div>
            </div>

            <button
              type="submit"
              disabled={!canSubmit || busy}
              className="action-primary w-full px-5 py-4 font-mono text-xs disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Creating...
                </>
              ) : (
                <>
                  <EyeOff size={15} />
                  Create Loan Request & Lock Collateral
                </>
              )}
            </button>
          </div>
        </form>

        <div className="umbra-panel scanline p-5 sm:p-7">
          <div className="font-mono text-xs font-bold uppercase text-zinc-500">
            Live request preview
          </div>
          <h2 className="mt-3 text-4xl font-extrabold uppercase leading-none text-white">
            Fixed-term request
          </h2>

          <div className="mt-6 grid border border-white/10 font-mono text-xs uppercase">
            <PreviewRow label="Collateral" value={formatWsol(collateralRaw)} />
            <PreviewRow label="Principal" value={formatUsdc(principalRaw)} />
            <PreviewRow label="Term" value={`${termDays} days`} />
            <PreviewRow
              label="Bidding ends"
              value={new Date(biddingEndTs * 1000).toLocaleString()}
            />
          </div>

          <div className="mt-6 border border-dashed border-accent/50 bg-accent/5 p-5">
            <div className="font-mono text-xs font-bold uppercase text-accent-soft">
              Lenders will bid here
            </div>
            <p className="mt-3 font-mono text-xs uppercase leading-6 text-zinc-500">
              Each lender locks {formatUsdc(principalRaw)} and submits an
              encrypted rate. Only the lowest winning rate is ever revealed.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function PreviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-b border-white/10 p-4 last:border-b-0">
      <div className="text-zinc-600">{label}</div>
      <div className="mt-2 font-bold text-white">{value}</div>
    </div>
  );
}

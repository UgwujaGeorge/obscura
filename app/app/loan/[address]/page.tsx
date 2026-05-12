"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AnchorProvider, BN } from "@coral-xyz/anchor";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock3,
  Loader2,
  Lock,
  RefreshCcw,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { BidForm } from "../../components/BidForm";
import { CountdownTimer } from "../../components/CountdownTimer";
import { Skeleton } from "../../components/Skeleton";
import {
  type LenderOfferWithKey,
  useLenderOffers,
  useLoanRequest,
  useMyLenderOffer,
} from "../../lib/auction";
import { arciumQueueAccounts } from "../../lib/arcium";
import { USDC_MINT, WSOL_MINT } from "../../lib/constants";
import {
  basisPointsToApr,
  deriveLoanViewState,
  formatUsdc,
  formatWsol,
  stateBadgeClass,
  truncateAddress,
} from "../../lib/format";
import {
  collateralEscrowPda,
  lenderOfferPda,
  principalEscrowPda,
} from "../../lib/pdas";
import { useObscuraProgram } from "../../lib/program";

export default function LoanDetailPage({
  params,
}: {
  params: { address: string };
}) {
  let loanKey: PublicKey | null = null;

  try {
    loanKey = new PublicKey(params.address);
  } catch {
    loanKey = null;
  }

  if (!loanKey) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-24 text-center">
        <AlertTriangle className="mx-auto text-red-400" size={28} />
        <h1 className="mt-4 text-2xl font-semibold text-white">
          Invalid loan request address
        </h1>
      </div>
    );
  }

  return <LoanDetail loanKey={loanKey} />;
}

function LoanDetail({ loanKey }: { loanKey: PublicKey }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const program = useObscuraProgram();
  const { loanRequest, loading, error } = useLoanRequest(loanKey);
  const { offers, refresh: refreshOffers } = useLenderOffers(loanKey);
  const { offer: myOffer, refresh: refreshMyOffer } = useMyLenderOffer(
    loanKey,
    wallet.publicKey ?? null
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const viewState = loanRequest ? deriveLoanViewState(loanRequest) : null;
  const winnerOffer = useMemo(() => {
    if (!loanRequest || !offers) return null;
    return (
      offers.find((entry) => entry.account.lenderIndex === loanRequest.winnerIndex) ??
      null
    );
  }, [loanRequest, offers]);

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-6 py-12">
        <Skeleton className="h-4 w-28" />
        <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_1.05fr]">
          <Skeleton className="h-[360px]" />
          <div className="space-y-6">
            <Skeleton className="h-56" />
            <Skeleton className="h-72" />
          </div>
        </div>
      </div>
    );
  }

  if (!loanRequest || error || !viewState) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-24 text-center">
        <AlertTriangle className="mx-auto text-red-400" size={28} />
        <h1 className="mt-4 text-2xl font-semibold text-white">
          Loan request unavailable
        </h1>
        <p className="mt-2 text-zinc-400">
          {error || "This loan request could not be loaded."}
        </p>
      </div>
    );
  }

  const loadedLoanRequest = loanRequest;
  const isBorrower =
    !!wallet.publicKey && wallet.publicKey.equals(loadedLoanRequest.borrower);
  const isWinner =
    !!wallet.publicKey &&
    !!winnerOffer &&
    wallet.publicKey.equals(winnerOffer.account.lender);
  const canRefundAsLoser =
    !!wallet.publicKey &&
    !!myOffer &&
    !myOffer.refunded &&
    matchesAny(viewState, [
      "LoanActive",
      "Overdue",
      "Repaid",
      "Defaulted",
      "NoValidLender",
      "EmergencyClosed",
    ]) &&
    (!loadedLoanRequest.hasValidLender ||
      myOffer.lenderIndex !== loadedLoanRequest.winnerIndex);

  function buildProvider() {
    if (
      !wallet.publicKey ||
      !wallet.signTransaction ||
      !wallet.signAllTransactions
    ) {
      throw new Error("Connect a wallet to continue");
    }

    return new AnchorProvider(
      connection,
      {
        publicKey: wallet.publicKey,
        signTransaction: wallet.signTransaction,
        signAllTransactions: wallet.signAllTransactions,
      } as never,
      { commitment: "confirmed" }
    );
  }

  async function ensureUserAta(owner: PublicKey, mint: PublicKey) {
    const ata = getAssociatedTokenAddressSync(mint, owner);
    const existing = await connection.getAccountInfo(ata);
    if (existing) return ata;

    const provider = buildProvider();
    const tx = new Transaction().add(
      createAssociatedTokenAccountInstruction(
        wallet.publicKey!,
        ata,
        owner,
        mint
      )
    );
    await provider.sendAndConfirm(tx, [], { commitment: "confirmed" });
    return ata;
  }

  async function queueMatch() {
    if (!wallet.publicKey || !offers?.length) return;

    setBusyAction("queue");
    const toastId = toast.loading("Queueing match on Arcium MPC...");

    try {
      const computationOffset = new BN(Date.now().toString());
      await program.methods
        .queueFindLowestRate(computationOffset)
        .accountsPartial({
          payer: wallet.publicKey,
          loanRequest: loanKey,
          ...arciumQueueAccounts(program.programId, computationOffset),
          systemProgram: SystemProgram.programId,
        })
        .remainingAccounts(
          offers.map((record) => ({
            pubkey: record.publicKey,
            isSigner: false,
            isWritable: false,
          }))
        )
        .rpc({ commitment: "confirmed" });

      toast.success("Match queued.", { id: toastId });
      refreshOffers();
    } catch (error) {
      toast.error("Failed to queue match.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function activateLoan() {
    if (!wallet.publicKey || !winnerOffer) return;

    setBusyAction("activate");
    const toastId = toast.loading("Activating loan...");

    try {
      const borrowerUsdcAta = await ensureUserAta(
        loadedLoanRequest.borrower,
        USDC_MINT
      );
      const principalEscrow = principalEscrowPda(loanKey);

      await program.methods
        .activateLoan()
        .accountsPartial({
          caller: wallet.publicKey,
          loanRequest: loanKey,
          winnerOffer: lenderOfferPda(loanKey, winnerOffer.account.lender),
          winner: winnerOffer.account.lender,
          borrower: loadedLoanRequest.borrower,
          usdcMint: USDC_MINT,
          principalEscrow,
          principalEscrowAta: getAssociatedTokenAddressSync(
            USDC_MINT,
            principalEscrow,
            true
          ),
          borrowerUsdcAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("Loan activated.", { id: toastId });
      refreshOffers();
      refreshMyOffer();
    } catch (error) {
      toast.error("Activation failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function repayLoan() {
    if (!wallet.publicKey || !winnerOffer) return;

    setBusyAction("repay");
    const toastId = toast.loading("Repaying loan...");

    try {
      const borrowerUsdcAta = await ensureUserAta(
        loadedLoanRequest.borrower,
        USDC_MINT
      );
      const borrowerWsolAta = await ensureUserAta(
        loadedLoanRequest.borrower,
        WSOL_MINT
      );
      const collateralEscrow = collateralEscrowPda(loanKey);

      await program.methods
        .repayLoan()
        .accountsPartial({
          borrower: loadedLoanRequest.borrower,
          loanRequest: loanKey,
          winnerOffer: lenderOfferPda(loanKey, winnerOffer.account.lender),
          winnerLender: winnerOffer.account.lender,
          usdcMint: USDC_MINT,
          wsolMint: WSOL_MINT,
          borrowerUsdcAta,
          winnerLenderUsdcAta: getAssociatedTokenAddressSync(
            USDC_MINT,
            winnerOffer.account.lender
          ),
          borrowerWsolAta,
          collateralEscrow,
          collateralEscrowAta: getAssociatedTokenAddressSync(
            WSOL_MINT,
            collateralEscrow,
            true
          ),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("Loan repaid.", { id: toastId });
      refreshOffers();
      refreshMyOffer();
    } catch (error) {
      toast.error("Repayment failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function claimCollateral() {
    if (!wallet.publicKey || !winnerOffer) return;

    setBusyAction("claim");
    const toastId = toast.loading("Claiming collateral...");

    try {
      const collateralEscrow = collateralEscrowPda(loanKey);
      const winnerLenderWsolAta = await ensureUserAta(winnerOffer.account.lender, WSOL_MINT);

      await program.methods
        .claimDefaultCollateral()
        .accountsPartial({
          caller: wallet.publicKey,
          winnerLender: winnerOffer.account.lender,
          loanRequest: loanKey,
          winnerOffer: lenderOfferPda(loanKey, winnerOffer.account.lender),
          wsolMint: WSOL_MINT,
          collateralEscrow,
          collateralEscrowAta: getAssociatedTokenAddressSync(
            WSOL_MINT,
            collateralEscrow,
            true
          ),
          winnerLenderWsolAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("Collateral claimed.", { id: toastId });
      refreshOffers();
      refreshMyOffer();
    } catch (error) {
      toast.error("Claim failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function refundLosingLender(offer: LenderOfferWithKey) {
    if (!wallet.publicKey) return;

    setBusyAction(`refund-${offer.account.lenderIndex}`);
    const toastId = toast.loading("Refunding locked USDC...");

    try {
      const principalEscrow = principalEscrowPda(loanKey);
      await program.methods
        .refundLosingLender()
        .accountsPartial({
          caller: wallet.publicKey,
          loanRequest: loanKey,
          loserOffer: lenderOfferPda(loanKey, offer.account.lender),
          loserLender: offer.account.lender,
          usdcMint: USDC_MINT,
          principalEscrow,
          principalEscrowAta: getAssociatedTokenAddressSync(
            USDC_MINT,
            principalEscrow,
            true
          ),
          loserLenderUsdcAta: getAssociatedTokenAddressSync(
            USDC_MINT,
            offer.account.lender
          ),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("USDC refunded.", { id: toastId });
      refreshOffers();
      refreshMyOffer();
    } catch (error) {
      toast.error("Refund failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function cancelLoanRequest() {
    if (!wallet.publicKey) return;

    setBusyAction("cancel");
    const toastId = toast.loading("Cancelling loan request...");

    try {
      const collateralEscrow = collateralEscrowPda(loanKey);
      const borrowerWsolAta = await ensureUserAta(
        loadedLoanRequest.borrower,
        WSOL_MINT
      );

      await program.methods
        .cancelLoanRequest()
        .accountsPartial({
          borrower: loadedLoanRequest.borrower,
          loanRequest: loanKey,
          wsolMint: WSOL_MINT,
          borrowerWsolAta,
          collateralEscrow,
          collateralEscrowAta: getAssociatedTokenAddressSync(
            WSOL_MINT,
            collateralEscrow,
            true
          ),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("Loan request cancelled.", { id: toastId });
    } catch (error) {
      toast.error("Cancellation failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function emergencyRefundLender() {
    if (!wallet.publicKey || !myOffer) return;

    setBusyAction("emergency-refund");
    const toastId = toast.loading("Emergency refunding lender...");

    try {
      const principalEscrow = principalEscrowPda(loanKey);
      await program.methods
        .emergencyRefundLender()
        .accountsPartial({
          caller: wallet.publicKey,
          loanRequest: loanKey,
          lenderOffer: lenderOfferPda(loanKey, myOffer.lender),
          lender: myOffer.lender,
          usdcMint: USDC_MINT,
          principalEscrow,
          principalEscrowAta: getAssociatedTokenAddressSync(
            USDC_MINT,
            principalEscrow,
            true
          ),
          lenderUsdcAta: getAssociatedTokenAddressSync(USDC_MINT, myOffer.lender),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("Emergency refund complete.", { id: toastId });
      refreshOffers();
      refreshMyOffer();
    } catch (error) {
      toast.error("Emergency refund failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function emergencyReclaimCollateral() {
    if (!wallet.publicKey) return;

    setBusyAction("emergency-reclaim");
    const toastId = toast.loading("Reclaiming collateral...");

    try {
      const collateralEscrow = collateralEscrowPda(loanKey);
      const borrowerWsolAta = await ensureUserAta(
        loadedLoanRequest.borrower,
        WSOL_MINT
      );
      await program.methods
        .emergencyReclaimCollateral()
        .accountsPartial({
          borrower: loadedLoanRequest.borrower,
          loanRequest: loanKey,
          wsolMint: WSOL_MINT,
          borrowerWsolAta,
          collateralEscrow,
          collateralEscrowAta: getAssociatedTokenAddressSync(
            WSOL_MINT,
            collateralEscrow,
            true
          ),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc({ commitment: "confirmed" });

      toast.success("Collateral reclaimed.", { id: toastId });
    } catch (error) {
      toast.error("Emergency reclaim failed.", {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="mx-auto max-w-7xl px-6 py-12 sm:py-16">
      <Link
        href="/"
        className="inline-flex items-center gap-2 font-mono text-xs uppercase text-zinc-500 hover:text-white"
      >
        <ArrowLeft size={14} />
        Back to loan requests
      </Link>

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_1.05fr]">
        <div className="space-y-5">
          <div className="umbra-panel scanline p-5 sm:p-7">
            <div className="font-mono text-xs font-bold uppercase text-accent">
              Loan request // public terms
            </div>
            <h1 className="mt-5 text-5xl font-extrabold uppercase leading-none text-white sm:text-7xl">
              {formatUsdc(loadedLoanRequest.principalAmount)}
            </h1>
            <div className="mt-6 grid border border-white/10 font-mono text-xs uppercase sm:grid-cols-2">
              <Detail label="Collateral" value={formatWsol(loadedLoanRequest.collateralAmount)} />
              <Detail label="Term" value={`${loadedLoanRequest.termDays} days`} />
              <Detail
                label="Borrower"
                value={truncateAddress(loadedLoanRequest.borrower)}
                mono
              />
              <Detail label="PDA" value={truncateAddress(loanKey)} mono />
            </div>
          </div>

          <div className="border border-accent/35 bg-accent/5 p-5">
            <div className="font-mono text-xs font-bold uppercase text-accent-soft">
              Privacy envelope
            </div>
            <p className="mt-3 font-mono text-xs uppercase leading-6 text-zinc-400">
              Lenders are competing on rate in silence. The lowest rate wins,
              and only that winning rate is revealed at activation. All losing
              lenders remain anonymous on the page and their offers stay
              encrypted forever, even after the loan is repaid or defaults.
            </p>
          </div>
        </div>

        <div className="space-y-6">
          <StatusCard
            loanRequest={loadedLoanRequest}
            viewState={viewState}
            winnerOffer={winnerOffer}
            queueMatch={queueMatch}
            activateLoan={activateLoan}
            repayLoan={repayLoan}
            claimCollateral={claimCollateral}
            cancelLoanRequest={cancelLoanRequest}
            emergencyRefundLender={emergencyRefundLender}
            emergencyReclaimCollateral={emergencyReclaimCollateral}
            busyAction={busyAction}
            isBorrower={isBorrower}
            isWinner={isWinner}
            hasMyOffer={!!myOffer}
          />

          {viewState === "Active" && !isBorrower && !myOffer ? (
            <div className="umbra-panel p-5 sm:p-6">
              <div className="mb-5">
                <div className="font-mono text-xs font-bold uppercase text-accent">
                  Submit offer // encrypted APR
                </div>
                <h2 className="mt-2 text-3xl font-extrabold uppercase text-white">
                  Submit a sealed rate
                </h2>
              </div>
              <BidForm
                loanRequestKey={loanKey}
                principalAmount={BigInt(loadedLoanRequest.principalAmount.toString())}
                onSubmitted={() => {
                  refreshOffers();
                  refreshMyOffer();
                }}
              />
            </div>
          ) : null}

          {viewState === "Active" && myOffer ? (
            <div className="umbra-panel p-5 sm:p-6">
              <div className="font-mono text-xs font-bold uppercase text-accent">
                You&apos;ve offered
              </div>
              <div className="mt-3 text-4xl font-extrabold uppercase text-white">
                Encrypted
              </div>
              <div className="mt-5 grid border border-white/10 font-mono text-xs uppercase sm:grid-cols-2">
                <Detail
                  label="USDC locked"
                  value={formatUsdc(myOffer.principalLocked)}
                />
                <Detail label="Position" value={`#${myOffer.lenderIndex}`} mono />
              </div>
              <p className="mt-4 font-mono text-xs uppercase leading-6 text-zinc-500">
                Your rate will only be revealed if you win the auction.
              </p>
            </div>
          ) : null}

          {isBorrower ? (
            <div className="umbra-panel p-5 sm:p-6">
              <div className="font-mono text-xs font-bold uppercase text-accent">
                Borrower terminal
              </div>
              <h2 className="mt-2 text-3xl font-extrabold uppercase text-white">
                You created this loan request
              </h2>
              <p className="mt-3 font-mono text-xs uppercase leading-6 text-zinc-500">
                Repayment is computed at activation using simple interest:
                principal + interest = total repayment.
              </p>
              {(viewState === "LoanActive" || viewState === "Overdue") ? (
                <div className="mt-4 border border-white/10 bg-white/[0.03] px-4 py-3 font-mono text-xs uppercase text-zinc-400">
                  <div className="flex items-center justify-between gap-3">
                    <span>Principal</span>
                    <span className="font-mono text-white">
                      {formatUsdc(loadedLoanRequest.principalAmount)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <span>Interest</span>
                    <span className="font-mono text-white">
                      {formatUsdc(loadedLoanRequest.interestAmount)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <span>Total repayment</span>
                    <span className="font-mono text-white">
                      {formatUsdc(loadedLoanRequest.totalRepayment)}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <LendersCard
            offers={offers ?? []}
            currentWallet={wallet.publicKey ?? null}
            loanRequest={loanRequest}
            viewState={viewState}
            busyAction={busyAction}
            onRefund={refundLosingLender}
          />
        </div>
      </div>
    </div>
  );
}

function StatusCard({
  loanRequest,
  viewState,
  winnerOffer,
  queueMatch,
  activateLoan,
  repayLoan,
  claimCollateral,
  cancelLoanRequest,
  emergencyRefundLender,
  emergencyReclaimCollateral,
  busyAction,
  isBorrower,
  isWinner,
  hasMyOffer,
}: {
  loanRequest: NonNullable<ReturnType<typeof useLoanRequest>["loanRequest"]>;
  viewState: NonNullable<ReturnType<typeof deriveLoanViewState>>;
  winnerOffer: LenderOfferWithKey | null;
  queueMatch: () => Promise<void>;
  activateLoan: () => Promise<void>;
  repayLoan: () => Promise<void>;
  claimCollateral: () => Promise<void>;
  cancelLoanRequest: () => Promise<void>;
  emergencyRefundLender: () => Promise<void>;
  emergencyReclaimCollateral: () => Promise<void>;
  busyAction: string | null;
  isBorrower: boolean;
  isWinner: boolean;
  hasMyOffer: boolean;
}) {
  const statusText = (() => {
    if (viewState === "Active") {
      return (
        <div className="flex items-center gap-2 text-sm text-zinc-300">
          <Clock3 size={14} />
          Bidding ends in{" "}
          <CountdownTimer
            endTs={loanRequest.biddingEndTs.toNumber()}
            className="font-medium text-white"
          />
        </div>
      );
    }

    if (viewState === "BiddingClosed") {
      return (
        <p className="text-sm leading-6 text-zinc-300">
          Bidding ended. Match the lowest lender rate with Arcium MPC.
        </p>
      );
    }

    if (viewState === "LenderSelectionPending") {
      return (
        <p className="text-sm leading-6 text-zinc-300">
          Matching lender via Arcium MPC...
        </p>
      );
    }

    if (viewState === "ReadyToActivate") {
      return (
        <p className="text-sm leading-6 text-zinc-300">
          Match complete. Winning rate:{" "}
          <span className="font-semibold text-white">
            {basisPointsToApr(loanRequest.winningRateBps)}
          </span>
          . Activate to disburse funds.
        </p>
      );
    }

    if (matchesAny(viewState, ["LoanActive", "Overdue"]) && winnerOffer) {
      return (
        <p className="text-sm leading-6 text-zinc-300">
          Rate:{" "}
          <span className="font-semibold text-white">
            {basisPointsToApr(loanRequest.winningRateBps)}
          </span>
          {" • "}Lender:{" "}
          <span className="font-mono text-white">
            {truncateAddress(winnerOffer.account.lender)}
          </span>
          {" • "}Due:{" "}
          <span className="text-white">
            {new Date(loanRequest.dueTs.toNumber() * 1000).toLocaleString()}
          </span>
        </p>
      );
    }

    if (matchesAny(viewState, ["Repaid", "Defaulted"])) {
      return (
        <p className="text-sm leading-6 text-zinc-300">
          Rate:{" "}
          <span className="font-semibold text-white">
            {basisPointsToApr(loanRequest.winningRateBps)}
          </span>
          {" • "}Loan settlement is complete.
        </p>
      );
    }

    if (viewState === "NoValidLender") {
      return (
        <p className="text-sm leading-6 text-zinc-300">
          No lender matched. Borrower can reclaim collateral and lenders can
          refund principal.
        </p>
      );
    }

    if (viewState === "Cancelled") {
      return (
        <p className="text-sm leading-6 text-zinc-300">
          Loan request was cancelled by the borrower.
        </p>
      );
    }

    return (
      <p className="text-sm leading-6 text-zinc-300">
        Emergency path available for collateral and lender funds.
      </p>
    );
  })();

  return (
    <div className="umbra-panel p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div
            className={`inline-flex border px-3 py-1 font-mono text-[10px] font-bold uppercase ${stateBadgeClass(
              viewState
            )}`}
          >
            {viewState}
          </div>
          <div className="mt-4">{statusText}</div>
        </div>

        {viewState === "LenderSelectionPending" ? (
          <Loader2 size={20} className="animate-spin text-accent" />
        ) : null}
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        {viewState === "BiddingClosed" ? (
          <ActionButton onClick={queueMatch} busy={busyAction === "queue"}>
            <RefreshCcw size={14} />
            Match Lender
          </ActionButton>
        ) : null}

        {viewState === "ReadyToActivate" ? (
          <ActionButton onClick={activateLoan} busy={busyAction === "activate"}>
            <CheckCircle2 size={14} />
            Activate Loan
          </ActionButton>
        ) : null}

        {(viewState === "LoanActive" || viewState === "Overdue") && isBorrower ? (
          <ActionButton onClick={repayLoan} busy={busyAction === "repay"}>
            <Wallet size={14} />
            Repay {formatUsdc(loanRequest.totalRepayment)}
          </ActionButton>
        ) : null}

        {viewState === "Overdue" && isWinner ? (
          <ActionButton onClick={claimCollateral} busy={busyAction === "claim"}>
            <ShieldAlert size={14} />
            Claim Collateral
          </ActionButton>
        ) : null}

        {viewState === "Active" && isBorrower && loanRequest.offerCount === 0 ? (
          <ActionButton
            onClick={cancelLoanRequest}
            busy={busyAction === "cancel"}
            muted
          >
            <Lock size={14} />
            Cancel Loan Request
          </ActionButton>
        ) : null}

        {matchesAny(viewState, ["NoValidLender", "EmergencyClosed"]) && hasMyOffer ? (
          <ActionButton
            onClick={emergencyRefundLender}
            busy={busyAction === "emergency-refund"}
            muted
          >
            <RefreshCcw size={14} />
            Emergency Refund
          </ActionButton>
        ) : null}

        {matchesAny(viewState, ["NoValidLender", "EmergencyClosed"]) && isBorrower ? (
          <ActionButton
            onClick={emergencyReclaimCollateral}
            busy={busyAction === "emergency-reclaim"}
            muted
          >
            <ShieldAlert size={14} />
            Reclaim Collateral
          </ActionButton>
        ) : null}
      </div>
    </div>
  );
}

function LendersCard({
  offers,
  currentWallet,
  loanRequest,
  viewState,
  busyAction,
  onRefund,
}: {
  offers: LenderOfferWithKey[];
  currentWallet: PublicKey | null;
  loanRequest: NonNullable<ReturnType<typeof useLoanRequest>["loanRequest"]>;
  viewState: NonNullable<ReturnType<typeof deriveLoanViewState>>;
  busyAction: string | null;
  onRefund: (offer: LenderOfferWithKey) => Promise<void>;
}) {
  return (
    <div className="umbra-panel p-5 sm:p-6">
      <div className="flex items-center justify-between">
        <div>
          <div className="font-mono text-xs font-bold uppercase text-accent">
            Lender slots
          </div>
          <h2 className="mt-2 text-3xl font-extrabold uppercase text-white">
            Lenders ({offers.length})
          </h2>
        </div>
        <div className="inline-flex items-center gap-2 border border-accent/40 bg-accent/10 px-3 py-1 font-mono text-xs font-bold uppercase text-accent-soft">
          <Lock size={12} />
          Sealed
        </div>
      </div>

      <div className="mt-5 space-y-3">
        {offers.length === 0 ? (
          <div className="border border-white/10 bg-white/[0.03] p-4 font-mono text-xs uppercase text-zinc-500">
            No lender offers yet.
          </div>
        ) : null}

        {offers.map((offer) => {
          const isCurrentUser =
            !!currentWallet && currentWallet.equals(offer.account.lender);
          const isWinner =
            loanRequest.hasValidLender &&
            offer.account.lenderIndex === loanRequest.winnerIndex;
          const canRefund =
            isCurrentUser &&
            !offer.account.refunded &&
            !isWinner &&
            matchesAny(viewState, [
              "LoanActive",
              "Overdue",
              "Repaid",
              "Defaulted",
              "NoValidLender",
              "EmergencyClosed",
            ]);

          return (
            <div
              key={offer.publicKey.toBase58()}
              className={`border bg-white/[0.03] p-4 ${
                isCurrentUser
                  ? "border-skybit ring-2 ring-skybit/20"
                  : "border-white/10"
              } ${loanRequest.hasValidLender && !isWinner ? "opacity-90" : ""}`}
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-mono text-xl font-bold text-white">
                    #{offer.account.lenderIndex}
                  </div>
                  <div className="font-mono text-xs uppercase text-zinc-600">Sealed rate</div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-sm text-white">
                    {formatUsdc(offer.account.principalLocked)}
                  </div>
                  <div className="font-mono text-xs uppercase text-zinc-600">USDC locked</div>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                {isCurrentUser ? (
                  <span className="border border-skybit/50 bg-skybit/10 px-2.5 py-1 font-mono text-xs font-bold uppercase text-skybit">
                    You
                  </span>
                ) : null}
                {matchesAny(viewState, [
                  "LoanActive",
                  "Overdue",
                  "Repaid",
                  "Defaulted",
                ]) && isWinner ? (
                  <span className="border border-signal/50 bg-signal/10 px-2.5 py-1 font-mono text-xs font-bold uppercase text-signal">
                    Won - funding at {basisPointsToApr(loanRequest.winningRateBps)}
                  </span>
                ) : null}
                {matchesAny(viewState, [
                  "LoanActive",
                  "Overdue",
                  "Repaid",
                  "Defaulted",
                ]) && !isWinner ? (
                  <span className="border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-xs font-bold uppercase text-zinc-500">
                    Sealed forever
                  </span>
                ) : null}
                {offer.account.refunded ? (
                  <span className="border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-xs font-bold uppercase text-zinc-500">
                    Refunded
                  </span>
                ) : null}
              </div>

              {canRefund ? (
                <button
                  onClick={() => void onRefund(offer)}
                  disabled={busyAction === `refund-${offer.account.lenderIndex}`}
                  className="action-secondary mt-4 px-3 py-2 font-mono text-xs font-bold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busyAction === `refund-${offer.account.lenderIndex}` ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : null}
                  Refund
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ActionButton({
  children,
  onClick,
  busy,
  muted,
}: {
  children: React.ReactNode;
  onClick: () => Promise<void>;
  busy: boolean;
  muted?: boolean;
}) {
  return (
    <button
      onClick={() => void onClick()}
      disabled={busy}
      className={`inline-flex items-center gap-2 px-4 py-3 font-mono text-xs font-bold uppercase ${
        muted
          ? "border border-white/10 bg-white/5 text-white hover:bg-white/10"
          : "border border-accent bg-accent text-black hover:bg-accent-hover"
      } disabled:cursor-not-allowed disabled:opacity-50`}
    >
      {busy ? <Loader2 size={14} className="animate-spin" /> : null}
      {children}
    </button>
  );
}

function Detail({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="border-b border-r border-white/10 p-4 even:border-r-0 [&:nth-last-child(-n+2)]:border-b-0">
      <div className="text-zinc-600">{label}</div>
      <div className={`mt-2 font-bold text-white ${mono ? "font-mono" : ""}`}>
        {value}
      </div>
    </div>
  );
}

function matchesAny<T extends string>(value: T, values: T[]) {
  return values.includes(value);
}

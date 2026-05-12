import BigNumber from "bignumber.js";
import { PublicKey } from "@solana/web3.js";
import type { LoanRequestAccount } from "./auction";
import { USDC_DECIMALS, WSOL_DECIMALS } from "./constants";

function normalizeNumeric(value: BigNumber.Value | { toString(): string }) {
  if (typeof value === "object" && value !== null && "toString" in value) {
    return value.toString();
  }
  return value;
}

export function truncateAddress(addr: PublicKey | string, size = 4): string {
  const value = typeof addr === "string" ? addr : addr.toBase58();
  return `${value.slice(0, size)}...${value.slice(-size)}`;
}

function formatTokenAmount(
  raw: BigNumber.Value | { toString(): string },
  decimals: number,
  symbol: string,
  places: number
): string {
  return `${new BigNumber(normalizeNumeric(raw))
    .shiftedBy(-decimals)
    .toFormat(places)} ${symbol}`;
}

export function formatUsdc(
  raw: BigNumber.Value | { toString(): string },
  places = 3
): string {
  return formatTokenAmount(raw, USDC_DECIMALS, "USDC", places);
}

export function formatWsol(
  raw: BigNumber.Value | { toString(): string },
  places = 3
): string {
  return formatTokenAmount(raw, WSOL_DECIMALS, "wSOL", places);
}

export function parseUsdcInput(value: string): bigint {
  return BigInt(new BigNumber(value || 0).shiftedBy(USDC_DECIMALS).integerValue().toFixed(0));
}

export function parseWsolInput(value: string): bigint {
  return BigInt(new BigNumber(value || 0).shiftedBy(WSOL_DECIMALS).integerValue().toFixed(0));
}

export function basisPointsToApr(value: number): string {
  return `${new BigNumber(value).div(100).toFormat(2)}% APR`;
}

export function aprPercentToBps(value: string): bigint {
  return BigInt(new BigNumber(value || 0).times(100).integerValue().toFixed(0));
}

export function formatRemaining(seconds: number): string {
  if (seconds <= 0) return "Ended";

  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const secs = Math.floor(seconds % 60);

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

export type LoanViewState =
  | "Active"
  | "BiddingClosed"
  | "LenderSelectionPending"
  | "ReadyToActivate"
  | "LoanActive"
  | "Overdue"
  | "Repaid"
  | "Defaulted"
  | "NoValidLender"
  | "Cancelled"
  | "EmergencyClosed";

export function deriveLoanViewState(
  loan: LoanRequestAccount,
  nowSeconds = Math.floor(Date.now() / 1000)
): LoanViewState {
  const raw = loan.state as Record<string, unknown>;

  if ("cancelled" in raw) return "Cancelled";
  if ("emergencyClosed" in raw) return "EmergencyClosed";
  if ("noValidLender" in raw) return "NoValidLender";
  if ("defaulted" in raw) return "Defaulted";
  if ("repaid" in raw) return "Repaid";
  if ("loanActive" in raw) {
    return nowSeconds > loan.dueTs.toNumber() ? "Overdue" : "LoanActive";
  }
  if ("lenderSelectionPending" in raw) {
    if (loan.selectionCompleted && loan.hasValidLender) {
      return "ReadyToActivate";
    }
    return "LenderSelectionPending";
  }
  if ("biddingClosed" in raw) return "BiddingClosed";
  if ("active" in raw && nowSeconds >= loan.biddingEndTs.toNumber()) {
    return "BiddingClosed";
  }
  return "Active";
}

export function stateBadgeClass(state: LoanViewState): string {
  switch (state) {
    case "Active":
      return "border-skybit/60 bg-skybit/10 text-skybit";
    case "BiddingClosed":
      return "border-[#f6c85f]/60 bg-[#f6c85f]/10 text-[#f6c85f]";
    case "LenderSelectionPending":
      return "border-accent/70 bg-accent/15 text-accent-soft";
    case "ReadyToActivate":
      return "border-[#d7c3ff]/60 bg-[#d7c3ff]/10 text-[#d7c3ff]";
    case "LoanActive":
      return "border-signal/60 bg-signal/10 text-signal";
    case "Overdue":
      return "border-[#ff526f]/60 bg-[#ff526f]/10 text-[#ff526f]";
    case "Repaid":
      return "border-signal/60 bg-signal/10 text-signal";
    case "Defaulted":
      return "border-[#ff526f]/60 bg-[#ff526f]/10 text-[#ff526f]";
    case "NoValidLender":
      return "border-white/20 bg-white/5 text-zinc-300";
    case "Cancelled":
      return "border-white/20 bg-white/5 text-zinc-300";
    case "EmergencyClosed":
      return "border-[#f6c85f]/60 bg-[#f6c85f]/10 text-[#f6c85f]";
  }
}

import { PublicKey } from "@solana/web3.js";
import {
  COLLATERAL_ESCROW_SEED,
  LENDER_OFFER_SEED,
  LOAN_REQUEST_SEED,
  PRINCIPAL_ESCROW_SEED,
  PROGRAM_ID,
} from "./constants";

export function loanRequestPda(borrower: PublicKey, loanId: bigint): PublicKey {
  const loanIdBytes = Buffer.alloc(8);
  loanIdBytes.writeBigUInt64LE(loanId);
  return PublicKey.findProgramAddressSync(
    [LOAN_REQUEST_SEED, borrower.toBuffer(), loanIdBytes],
    PROGRAM_ID
  )[0];
}

export function lenderOfferPda(
  loanRequest: PublicKey,
  lender: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [LENDER_OFFER_SEED, loanRequest.toBuffer(), lender.toBuffer()],
    PROGRAM_ID
  )[0];
}

export function collateralEscrowPda(loanRequest: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [COLLATERAL_ESCROW_SEED, loanRequest.toBuffer()],
    PROGRAM_ID
  )[0];
}

export function principalEscrowPda(loanRequest: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [PRINCIPAL_ESCROW_SEED, loanRequest.toBuffer()],
    PROGRAM_ID
  )[0];
}

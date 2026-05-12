import { PublicKey } from "@solana/web3.js";

export const PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_PROGRAM_ID ||
    "Br1qwDFsEVTwXeyyiQ92GXqCdPp6PShfZcZBYZuYqyoE"
);

export const RPC_URL =
  process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com";

export const USDC_MINT = new PublicKey(
  process.env.NEXT_PUBLIC_USDC_MINT ||
    "76iQ1hNmVTZ9bbzR3kBUaWSZY6FqxXoZ11CmDpT2Dyx"
);

export const WSOL_MINT = new PublicKey(
  process.env.NEXT_PUBLIC_WSOL_MINT ||
    "So11111111111111111111111111111111111111112"
);

export const ARCIUM_CLUSTER_OFFSET = Number(
  process.env.NEXT_PUBLIC_ARCIUM_CLUSTER_OFFSET ?? 456
);

export const LOAN_REQUEST_SEED = Buffer.from("loan_request");
export const LENDER_OFFER_SEED = Buffer.from("lender_offer");
export const COLLATERAL_ESCROW_SEED = Buffer.from("collateral_escrow");
export const PRINCIPAL_ESCROW_SEED = Buffer.from("principal_escrow");

export const MAX_LENDERS = 8;
export const USDC_DECIMALS = 6;
export const WSOL_DECIMALS = 9;

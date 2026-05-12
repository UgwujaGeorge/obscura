import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";

const DEFAULT_RPC_URL = "https://api.devnet.solana.com";
const DEFAULT_WALLET_PATH = path.join(
  os.homedir(),
  ".config",
  "solana",
  "id.json"
);
const MINT_METADATA_PATH = path.join(__dirname, "..", "mock_usdc_mint.json");
const USDC_DECIMALS = 6;

function readKeypair(filePath: string): Keypair {
  const raw = fs.readFileSync(filePath, "utf8");
  const secret = JSON.parse(raw) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function parseMintAddress(): PublicKey {
  const envMint = process.env.MOCK_USDC_MINT;
  if (envMint) {
    return new PublicKey(envMint);
  }

  const raw = fs.readFileSync(MINT_METADATA_PATH, "utf8");
  const parsed = JSON.parse(raw) as { mint?: string };
  if (!parsed.mint) {
    throw new Error("mock_usdc_mint.json does not contain a mint field");
  }

  return new PublicKey(parsed.mint);
}

function parseUsdcAmountToRawUnits(amount: string): number {
  if (!/^\d+(\.\d+)?$/.test(amount)) {
    throw new Error(`Invalid USDC amount: ${amount}`);
  }

  const [whole, fractional = ""] = amount.split(".");
  const normalizedFractional = fractional.padEnd(USDC_DECIMALS, "0");
  if (normalizedFractional.length > USDC_DECIMALS) {
    throw new Error("USDC amount supports at most 6 decimal places");
  }

  const wholeUnits = Number(whole) * 10 ** USDC_DECIMALS;
  const fractionalUnits = Number(normalizedFractional || "0");
  const rawUnits = wholeUnits + fractionalUnits;

  if (!Number.isSafeInteger(rawUnits)) {
    throw new Error("USDC amount is too large to mint safely");
  }

  return rawUnits;
}

async function main(): Promise<void> {
  const recipientArg = process.argv[2];
  const amountArg = process.argv[3];

  if (!recipientArg || !amountArg) {
    throw new Error("Usage: npx ts-node scripts/faucet_usdc.ts <RECIPIENT_PUBKEY> <AMOUNT_USDC>");
  }

  const rpcUrl = process.env.RPC_URL || DEFAULT_RPC_URL;
  const walletPath = process.env.WALLET_PATH || DEFAULT_WALLET_PATH;

  const payer = readKeypair(walletPath);
  const recipient = new PublicKey(recipientArg);
  const mint = parseMintAddress();
  const amount = parseUsdcAmountToRawUnits(amountArg);

  const connection = new Connection(rpcUrl, "confirmed");
  const recipientAta = await getOrCreateAssociatedTokenAccount(
    connection,
    payer,
    mint,
    recipient
  );
  const signature = await mintTo(
    connection,
    payer,
    mint,
    recipientAta.address,
    payer,
    amount
  );

  console.log(`Minted ${amountArg} mock USDC to ${recipient.toBase58()}`);
  console.log(`Recipient ATA: ${recipientAta.address.toBase58()}`);
  console.log(`Transaction signature: ${signature}`);
}

main().catch((error) => {
  console.error("Failed to mint mock USDC:", error);
  process.exit(1);
});

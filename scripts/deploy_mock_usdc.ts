import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Connection, Keypair } from "@solana/web3.js";
import { createMint } from "@solana/spl-token";

const DEFAULT_RPC_URL = "https://api.devnet.solana.com";
const DEFAULT_WALLET_PATH = path.join(
  os.homedir(),
  ".config",
  "solana",
  "id.json"
);
const OUTPUT_PATH = path.join(__dirname, "..", "mock_usdc_mint.json");
const USDC_DECIMALS = 6;

function readKeypair(filePath: string): Keypair {
  const raw = fs.readFileSync(filePath, "utf8");
  const secret = JSON.parse(raw) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

async function main(): Promise<void> {
  const rpcUrl = process.env.RPC_URL || DEFAULT_RPC_URL;
  const walletPath = process.env.WALLET_PATH || DEFAULT_WALLET_PATH;

  const payer = readKeypair(walletPath);
  const connection = new Connection(rpcUrl, "confirmed");
  const mint = await createMint(
    connection,
    payer,
    payer.publicKey,
    null,
    USDC_DECIMALS
  );

  const payload = {
    mint: mint.toBase58(),
    decimals: USDC_DECIMALS,
    mintAuthority: payer.publicKey.toBase58(),
    rpcUrl,
    createdAt: new Date().toISOString(),
  };

  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(payload, null, 2)}\n`);

  console.log(`Mock USDC mint created: ${payload.mint}`);
  console.log(`Mint metadata written to: ${OUTPUT_PATH}`);
}

main().catch((error) => {
  console.error("Failed to deploy mock USDC mint:", error);
  process.exit(1);
});

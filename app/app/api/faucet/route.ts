import bs58 from "bs58";
import { NextRequest, NextResponse } from "next/server";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";

const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const FAUCET_USDC_AMOUNT = 1_000_000_000;
const requests = new Map<string, number>();

export async function GET() {
  return NextResponse.json({
    ok: true,
    message: "POST recipient wallet address to mint 1000 mock USDC.",
  });
}

export async function POST(request: NextRequest) {
  try {
    const rpcUrl =
      process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com";
    const mintAddress = process.env.NEXT_PUBLIC_USDC_MINT;
    const privkey = process.env.MOCK_USDC_AUTHORITY_PRIVKEY;

    if (!mintAddress || !privkey) {
      return NextResponse.json(
        {
          error:
            "Faucet is not configured. Set NEXT_PUBLIC_USDC_MINT and MOCK_USDC_AUTHORITY_PRIVKEY.",
        },
        { status: 500 }
      );
    }

    const body = (await request.json()) as { recipient?: string };
    if (!body.recipient) {
      return NextResponse.json(
        { error: "recipient is required" },
        { status: 400 }
      );
    }

    const recipient = new PublicKey(body.recipient);
    const now = Date.now();
    const lastRequest = requests.get(recipient.toBase58()) ?? 0;
    if (now - lastRequest < RATE_LIMIT_WINDOW_MS) {
      return NextResponse.json(
        { error: "Faucet is limited to 1 request per wallet per hour." },
        { status: 429 }
      );
    }

    const authority = Keypair.fromSecretKey(bs58.decode(privkey));
    const mint = new PublicKey(mintAddress);
    const connection = new Connection(rpcUrl, "confirmed");

    const ata = await getOrCreateAssociatedTokenAccount(
      connection,
      authority,
      mint,
      recipient
    );
    const signature = await mintTo(
      connection,
      authority,
      mint,
      ata.address,
      authority,
      FAUCET_USDC_AMOUNT
    );

    requests.set(recipient.toBase58(), now);

    return NextResponse.json({
      ok: true,
      signature,
      recipient: recipient.toBase58(),
      ata: ata.address.toBase58(),
      amount: "1000",
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}

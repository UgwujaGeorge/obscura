import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  createMint,
  createSyncNativeInstruction,
  getAccount as getTokenAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { randomBytes } from "crypto";
import {
  RescueCipher,
  awaitComputationFinalization,
  deserializeLE,
  getArciumAccountBaseSeed,
  getArciumEnv,
  getArciumProgram,
  getArciumProgramId,
  getClockAccAddress,
  getClusterAccAddress,
  getCompDefAccAddress,
  getCompDefAccOffset,
  getComputationAccAddress,
  getExecutingPoolAccAddress,
  getFeePoolAccAddress,
  getLookupTableAddress,
  getMXEAccAddress,
  getMXEPublicKey,
  getMempoolAccAddress,
  uploadCircuit,
  x25519,
} from "@arcium-hq/client";
import { expect } from "chai";
import * as fs from "fs";
import * as os from "os";
import { Obscura } from "../target/types/obscura";

const LOAN_REQUEST_SEED = Buffer.from("loan_request");
const LENDER_OFFER_SEED = Buffer.from("lender_offer");
const COLLATERAL_ESCROW_SEED = Buffer.from("collateral_escrow");
const PRINCIPAL_ESCROW_SEED = Buffer.from("principal_escrow");

const COLLATERAL_AMOUNT = 2_000_000_000n;
const PRINCIPAL_AMOUNT = 200_000_000n;
const TERM_DAYS = 7;
const LENDER_STARTING_USDC = 1_000_000_000n;
const WINNING_RATE_BPS = 800n;
const EXPECTED_INTEREST = 306_849n;
const EXPECTED_TOTAL_REPAYMENT = 200_306_849n;

describe("obscura", () => {
  anchor.setProvider(anchor.AnchorProvider.env());
  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const program = anchor.workspace.Obscura as Program<Obscura>;
  const arciumProgram = getArciumProgram(provider);
  const arciumEnv = getArciumEnv();
  const clusterAccount = getClusterAccAddress(arciumEnv.arciumClusterOffset);

  const owner = readKpJson(`${os.homedir()}/.config/solana/id.json`);
  const borrower = Keypair.generate();
  const lender0 = Keypair.generate();
  const lender1 = Keypair.generate();
  const lender2 = Keypair.generate();

  const loanRequestPda = (borrowerKey: PublicKey, loanId: bigint) =>
    PublicKey.findProgramAddressSync(
      [LOAN_REQUEST_SEED, borrowerKey.toBuffer(), toLeU64(loanId)],
      program.programId
    )[0];
  const lenderOfferPda = (loanRequest: PublicKey, lender: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [LENDER_OFFER_SEED, loanRequest.toBuffer(), lender.toBuffer()],
      program.programId
    )[0];
  const collateralEscrowPda = (loanRequest: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [COLLATERAL_ESCROW_SEED, loanRequest.toBuffer()],
      program.programId
    )[0];
  const principalEscrowPda = (loanRequest: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [PRINCIPAL_ESCROW_SEED, loanRequest.toBuffer()],
      program.programId
    )[0];

  const loanId = 1n;
  const loanRequest = loanRequestPda(borrower.publicKey, loanId);
  const collateralEscrow = collateralEscrowPda(loanRequest);
  const principalEscrow = principalEscrowPda(loanRequest);

  let mxePublicKey: Uint8Array;
  let usdcMint: PublicKey;
  let borrowerWsolAta: PublicKey;
  let borrowerUsdcAta: PublicKey;
  let principalEscrowAta: PublicKey;
  let collateralEscrowAta: PublicKey;

  before("setup: wallets, mints, wrapped SOL, comp def", async function () {
    this.timeout(300_000);

    for (const kp of [borrower, lender0, lender1, lender2]) {
      const sig = await provider.connection.requestAirdrop(
        kp.publicKey,
        100 * LAMPORTS_PER_SOL
      );
      await provider.connection.confirmTransaction(sig, "confirmed");
    }

    mxePublicKey = await getMXEPublicKeyWithRetry(provider, program.programId);

    usdcMint = await createMint(
      provider.connection,
      borrower,
      borrower.publicKey,
      null,
      6
    );

    for (const lender of [lender0, lender1, lender2]) {
      const lenderUsdcAta = await getOrCreateAssociatedTokenAccount(
        provider.connection,
        borrower,
        usdcMint,
        lender.publicKey
      );
      await mintTo(
        provider.connection,
        borrower,
        usdcMint,
        lenderUsdcAta.address,
        borrower,
        Number(LENDER_STARTING_USDC)
      );
    }

    const borrowerWsolAccount = await getOrCreateAssociatedTokenAccount(
      provider.connection,
      borrower,
      NATIVE_MINT,
      borrower.publicKey
    );
    borrowerWsolAta = borrowerWsolAccount.address;

    const wrapTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: borrower.publicKey,
        toPubkey: borrowerWsolAta,
        lamports: 5 * LAMPORTS_PER_SOL,
      }),
      createSyncNativeInstruction(borrowerWsolAta)
    );
    await provider.sendAndConfirm(wrapTx, [borrower], {
      commitment: "confirmed",
    });

    borrowerUsdcAta = getAssociatedTokenAddressSync(
      usdcMint,
      borrower.publicKey
    );
    principalEscrowAta = getAssociatedTokenAddressSync(
      usdcMint,
      principalEscrow,
      true
    );
    collateralEscrowAta = getAssociatedTokenAddressSync(
      NATIVE_MINT,
      collateralEscrow,
      true
    );

    await initFindLowestRateCompDef();
  });

  it("runs the private lending flow through selection, activation, refund, default-gating, and repayment", async function () {
    this.timeout(600_000);

    const now = await getValidatorTime(provider.connection);
    const biddingEndTs = new anchor.BN(now + 90);
    const sentinelPayload = encryptRateOffer(0n, mxePublicKey, false);

    await program.methods
      .createLoanRequest(
        new anchor.BN(loanId.toString()),
        new anchor.BN(COLLATERAL_AMOUNT.toString()),
        new anchor.BN(PRINCIPAL_AMOUNT.toString()),
        TERM_DAYS,
        biddingEndTs,
        sentinelPayload.encryptedRateBps,
        sentinelPayload.encryptedActive,
        sentinelPayload.encryptedPubkey,
        sentinelPayload.nonce
      )
      .accountsPartial({
        borrower: borrower.publicKey,
        usdcMint,
        wsolMint: NATIVE_MINT,
        borrowerWsolAta,
        loanRequest,
        collateralEscrow,
        collateralEscrowAta,
        principalEscrow,
        principalEscrowAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([borrower])
      .rpc({ skipPreflight: false, commitment: "confirmed" });

    const lenderOfferScenario = [
      { lender: lender0, rateBps: 1200n },
      { lender: lender1, rateBps: 800n },
      { lender: lender2, rateBps: 1500n },
    ];

    for (const { lender, rateBps } of lenderOfferScenario) {
      const payload = encryptRateOffer(rateBps, mxePublicKey);
      const lenderUsdcAta = getAssociatedTokenAddressSync(
        usdcMint,
        lender.publicKey
      );

      await program.methods
        .submitRateOffer(
          payload.encryptedRateBps,
          payload.encryptedActive,
          payload.encryptedPubkey,
          payload.nonce
        )
        .accountsPartial({
          lender: lender.publicKey,
          loanRequest,
          lenderOffer: lenderOfferPda(loanRequest, lender.publicKey),
          usdcMint,
          lenderUsdcAta,
          principalEscrow,
          principalEscrowAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .signers([lender])
        .rpc({ skipPreflight: false, commitment: "confirmed" });
    }

    await waitUntilTimestamp(provider.connection, biddingEndTs.toNumber() + 1);

    const borrowerUsdcBeforeMatch = await getTokenBalanceOrZero(borrowerUsdcAta);
    const lender0UsdcBeforeRefund = await getTokenBalance(
      getAssociatedTokenAddressSync(usdcMint, lender0.publicKey)
    );
    const lender1UsdcBeforeRepay = await getTokenBalance(
      getAssociatedTokenAddressSync(usdcMint, lender1.publicKey)
    );
    const lender2UsdcBeforeRefund = await getTokenBalance(
      getAssociatedTokenAddressSync(usdcMint, lender2.publicKey)
    );
    const principalEscrowBeforeMatch = await getTokenBalance(principalEscrowAta);

    expect(principalEscrowBeforeMatch.toString()).to.equal("600000000");
    expect(lender0UsdcBeforeRefund.toString()).to.equal("800000000");
    expect(lender1UsdcBeforeRepay.toString()).to.equal("800000000");
    expect(lender2UsdcBeforeRefund.toString()).to.equal("800000000");
    expect(borrowerUsdcBeforeMatch.toString()).to.equal("0");

    const computationOffset = new anchor.BN(Date.now().toString());
    await program.methods
      .queueFindLowestRate(computationOffset)
      .accountsPartial({
        payer: borrower.publicKey,
        loanRequest,
        mxeAccount: getMXEAccAddress(program.programId),
        mempoolAccount: getMempoolAccAddress(arciumEnv.arciumClusterOffset),
        executingPool: getExecutingPoolAccAddress(
          arciumEnv.arciumClusterOffset
        ),
        computationAccount: getComputationAccAddress(
          arciumEnv.arciumClusterOffset,
          computationOffset
        ),
        compDefAccount: getCompDefAccAddress(
          program.programId,
          Buffer.from(getCompDefAccOffset("find_lowest_rate")).readUInt32LE()
        ),
        clusterAccount,
        poolAccount: getFeePoolAccAddress(),
        clockAccount: getClockAccAddress(),
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts(
        lenderOfferScenario.map(({ lender }) => ({
          pubkey: lenderOfferPda(loanRequest, lender.publicKey),
          isSigner: false,
          isWritable: false,
        }))
      )
      .signers([borrower])
      .rpc({ skipPreflight: false, commitment: "confirmed" });

    await awaitComputationFinalization(
      provider,
      computationOffset,
      program.programId,
      "confirmed"
    );

    let loanRequestAcc = await waitForSelectionCompletion(program, loanRequest);
    expect(loanRequestAcc.hasValidLender).to.equal(true);
    expect(loanRequestAcc.winnerIndex).to.equal(1);
    expect(loanRequestAcc.winningRateBps).to.equal(800);
    expect(loanRequestAcc.selectionCompleted).to.equal(true);
    expect(JSON.stringify(loanRequestAcc.state)).to.equal(
      JSON.stringify({ lenderSelectionPending: {} })
    );

    await program.methods
      .activateLoan()
      .accountsPartial({
        caller: borrower.publicKey,
        loanRequest,
        winnerOffer: lenderOfferPda(loanRequest, lender1.publicKey),
        winner: lender1.publicKey,
        borrower: borrower.publicKey,
        usdcMint,
        principalEscrow,
        principalEscrowAta,
        borrowerUsdcAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([borrower])
      .rpc({ skipPreflight: false, commitment: "confirmed" });

    loanRequestAcc = await program.account.loanRequest.fetch(loanRequest);
    const borrowerUsdcAfterActivation = await getTokenBalance(borrowerUsdcAta);
    expect(borrowerUsdcAfterActivation.toString()).to.equal("200000000");
    expect(loanRequestAcc.activationTs.toNumber()).to.be.gt(0);
    expect(loanRequestAcc.dueTs.toNumber()).to.equal(
      loanRequestAcc.activationTs.toNumber() + TERM_DAYS * 86_400
    );
    expect(loanRequestAcc.interestAmount.toString()).to.equal(
      EXPECTED_INTEREST.toString()
    );
    expect(loanRequestAcc.totalRepayment.toString()).to.equal(
      EXPECTED_TOTAL_REPAYMENT.toString()
    );
    expect(JSON.stringify(loanRequestAcc.state)).to.equal(
      JSON.stringify({ loanActive: {} })
    );

    await program.methods
      .refundLosingLender()
      .accountsPartial({
        caller: lender0.publicKey,
        loanRequest,
        loserOffer: lenderOfferPda(loanRequest, lender0.publicKey),
        loserLender: lender0.publicKey,
        usdcMint,
        principalEscrow,
        principalEscrowAta,
        loserLenderUsdcAta: getAssociatedTokenAddressSync(
          usdcMint,
          lender0.publicKey
        ),
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([lender0])
      .rpc({ skipPreflight: false, commitment: "confirmed" });

    await program.methods
      .refundLosingLender()
      .accountsPartial({
        caller: lender2.publicKey,
        loanRequest,
        loserOffer: lenderOfferPda(loanRequest, lender2.publicKey),
        loserLender: lender2.publicKey,
        usdcMint,
        principalEscrow,
        principalEscrowAta,
        loserLenderUsdcAta: getAssociatedTokenAddressSync(
          usdcMint,
          lender2.publicKey
        ),
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([lender2])
      .rpc({ skipPreflight: false, commitment: "confirmed" });

    const lender0UsdcAfterRefund = await getTokenBalance(
      getAssociatedTokenAddressSync(usdcMint, lender0.publicKey)
    );
    const lender2UsdcAfterRefund = await getTokenBalance(
      getAssociatedTokenAddressSync(usdcMint, lender2.publicKey)
    );
    expect(lender0UsdcAfterRefund.toString()).to.equal("1000000000");
    expect(lender2UsdcAfterRefund.toString()).to.equal("1000000000");

    let claimBeforeDueFailed = false;
    try {
      await program.methods
        .claimDefaultCollateral()
        .accountsPartial({
          caller: lender1.publicKey,
          loanRequest,
          winnerOffer: lenderOfferPda(loanRequest, lender1.publicKey),
          winnerLender: lender1.publicKey,
          wsolMint: NATIVE_MINT,
          collateralEscrow,
          collateralEscrowAta,
          winnerLenderWsolAta: getAssociatedTokenAddressSync(
            NATIVE_MINT,
            lender1.publicKey
          ),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .signers([lender1])
        .rpc({ skipPreflight: false, commitment: "confirmed" });
      expect.fail("claim_default_collateral should fail before due_ts");
    } catch (error) {
      claimBeforeDueFailed = true;
      expect(String(error)).to.include("Loan has not yet matured");
    }
    expect(claimBeforeDueFailed).to.equal(true);

    await mintTo(
      provider.connection,
      borrower,
      usdcMint,
      borrowerUsdcAta,
      borrower,
      Number(EXPECTED_INTEREST)
    );

    await withBlockhashRetry("repayLoan", async () => {
      await program.methods
        .repayLoan()
        .accountsPartial({
          borrower: borrower.publicKey,
          loanRequest,
          winnerOffer: lenderOfferPda(loanRequest, lender1.publicKey),
          winnerLender: lender1.publicKey,
          usdcMint,
          wsolMint: NATIVE_MINT,
          borrowerUsdcAta,
          winnerLenderUsdcAta: getAssociatedTokenAddressSync(
            usdcMint,
            lender1.publicKey
          ),
          borrowerWsolAta,
          collateralEscrow,
          collateralEscrowAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .signers([borrower])
        .rpc({ skipPreflight: false, commitment: "confirmed" });
    });

    loanRequestAcc = await program.account.loanRequest.fetch(loanRequest);
    const lender1UsdcAfterRepay = await getTokenBalance(
      getAssociatedTokenAddressSync(usdcMint, lender1.publicKey)
    );
    const borrowerWsolAfterRepay = await getTokenBalance(borrowerWsolAta);
    expect(lender1UsdcAfterRepay.toString()).to.equal(
      (LENDER_STARTING_USDC - PRINCIPAL_AMOUNT + EXPECTED_TOTAL_REPAYMENT).toString()
    );
    expect(borrowerWsolAfterRepay.toString()).to.equal("5000000000");
    expect(JSON.stringify(loanRequestAcc.state)).to.equal(
      JSON.stringify({ repaid: {} })
    );
  });

  async function initFindLowestRateCompDef(): Promise<void> {
    const baseSeed = getArciumAccountBaseSeed("ComputationDefinitionAccount");
    const offset = getCompDefAccOffset("find_lowest_rate");
    const compDefPda = PublicKey.findProgramAddressSync(
      [baseSeed, program.programId.toBuffer(), offset],
      getArciumProgramId()
    )[0];

    const existing = await provider.connection.getAccountInfo(compDefPda);
    if (existing !== null) {
      return;
    }

    const mxeAccount = getMXEAccAddress(program.programId);
    const mxeAcc = await arciumProgram.account.mxeAccount.fetch(mxeAccount);
    const lutAddress = getLookupTableAddress(
      program.programId,
      mxeAcc.lutOffsetSlot
    );

    await withBlockhashRetry("initFindLowestRateCompDef", async () => {
      await program.methods
        .initFindLowestRateCompDef()
        .accounts({
          compDefAccount: compDefPda,
          payer: owner.publicKey,
          mxeAccount,
          addressLookupTable: lutAddress,
        })
        .signers([owner])
        .rpc({ commitment: "confirmed" });
    });

    const rawCircuit = fs.readFileSync("build/find_lowest_rate.arcis");
    await withBlockhashRetry("uploadCircuit(find_lowest_rate)", async () => {
      await uploadCircuit(
        provider,
        "find_lowest_rate",
        program.programId,
        rawCircuit,
        true,
        500,
        {
          skipPreflight: true,
          preflightCommitment: "confirmed",
          commitment: "confirmed",
        }
      );
    });
  }

  async function getTokenBalance(address: PublicKey): Promise<bigint> {
    const account = await getTokenAccount(provider.connection, address);
    return account.amount;
  }

  async function getTokenBalanceOrZero(address: PublicKey): Promise<bigint> {
    try {
      return await getTokenBalance(address);
    } catch {
      return 0n;
    }
  }
});

function encryptRateOffer(
  rateBps: bigint,
  mxePubkey: Uint8Array,
  active: boolean = true
): {
  encryptedRateBps: number[];
  encryptedActive: number[];
  encryptedPubkey: number[];
  nonce: anchor.BN;
} {
  const lenderPriv = x25519.utils.randomSecretKey();
  const lenderPub = x25519.getPublicKey(lenderPriv);
  const sharedSecret = x25519.getSharedSecret(lenderPriv, mxePubkey);
  const cipher = new RescueCipher(sharedSecret);
  const nonceBytes = randomBytes(16);
  const ciphertext = cipher.encrypt([rateBps, active ? 1n : 0n], nonceBytes);

  return {
    encryptedRateBps: Array.from(ciphertext[0]),
    encryptedActive: Array.from(ciphertext[1]),
    encryptedPubkey: Array.from(lenderPub),
    nonce: new anchor.BN(deserializeLE(nonceBytes).toString()),
  };
}

async function waitForSelectionCompletion(
  program: Program<Obscura>,
  loanRequest: PublicKey,
  timeoutMs: number = 30_000,
  pollIntervalMs: number = 1_000
) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const loanRequestAcc = await program.account.loanRequest.fetch(loanRequest);
    if (loanRequestAcc.selectionCompleted) {
      return loanRequestAcc;
    }
    await sleep(pollIntervalMs);
  }

  throw new Error(`Loan selection did not complete within ${timeoutMs}ms`);
}

async function waitUntilTimestamp(
  connection: anchor.web3.Connection,
  targetTimestamp: number
): Promise<void> {
  while (true) {
    const now = await getValidatorTime(connection);
    if (now >= targetTimestamp) {
      return;
    }
    await sleep(2_000);
  }
}

async function getValidatorTime(
  connection: anchor.web3.Connection
): Promise<number> {
  const slot = await connection.getSlot("confirmed");
  const blockTime = await connection.getBlockTime(slot);
  if (blockTime === null) {
    throw new Error("Failed to read validator clock");
  }
  return blockTime;
}

async function withBlockhashRetry<T>(
  label: string,
  fn: () => Promise<T>,
  maxRetries: number = 5,
  retryDelayMs: number = 500
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("Blockhash not found") || attempt === maxRetries) {
        throw error;
      }
      await sleep(retryDelayMs);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`${label} failed after ${maxRetries} attempts`);
}

async function getMXEPublicKeyWithRetry(
  provider: anchor.AnchorProvider,
  programId: PublicKey,
  maxRetries: number = 20,
  retryDelayMs: number = 500
): Promise<Uint8Array> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const mxePublicKey = await getMXEPublicKey(provider, programId);
      if (mxePublicKey) {
        return mxePublicKey;
      }
    } catch (error) {
      console.log(`Attempt ${attempt} failed to fetch MXE public key:`, error);
    }

    if (attempt < maxRetries) {
      await sleep(retryDelayMs);
    }
  }

  throw new Error(
    `Failed to fetch MXE public key after ${maxRetries} attempts`
  );
}

function readKpJson(filePath: string): anchor.web3.Keypair {
  const file = fs.readFileSync(filePath);
  return anchor.web3.Keypair.fromSecretKey(
    new Uint8Array(JSON.parse(file.toString()))
  );
}

function toLeU64(value: bigint): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(value);
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

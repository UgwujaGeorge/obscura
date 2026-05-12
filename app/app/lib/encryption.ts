"use client";

import { AnchorProvider } from "@coral-xyz/anchor";
import {
  RescueCipher,
  deserializeLE,
  getMXEPublicKey,
  x25519,
} from "@arcium-hq/client";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";

export type EncryptedRateOffer = {
  encryptedRateBps: number[];
  encryptedActive: number[];
  encryptedPubkey: number[];
  nonce: BN;
};

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  if (typeof window !== "undefined" && window.crypto) {
    window.crypto.getRandomValues(out);
  } else {
    for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

export async function getMXEPublicKeyWithRetry(
  provider: AnchorProvider,
  programId: PublicKey,
  maxRetries = 10,
  retryDelayMs = 500
): Promise<Uint8Array> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const key = await getMXEPublicKey(provider, programId);
      if (key) return key;
    } catch (err) {
      lastErr = err;
    }
    if (attempt < maxRetries) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }

  throw new Error(
    `Failed to fetch MXE public key after ${maxRetries} attempts: ${lastErr}`
  );
}

export function encryptRateOffer(
  rateBps: bigint,
  mxePublicKey: Uint8Array,
  active: boolean = true
): EncryptedRateOffer {
  const lenderPriv = x25519.utils.randomSecretKey();
  const lenderPub = x25519.getPublicKey(lenderPriv);
  const sharedSecret = x25519.getSharedSecret(lenderPriv, mxePublicKey);
  const cipher = new RescueCipher(sharedSecret);
  const nonce = randomBytes(16);
  const ciphertext = cipher.encrypt([rateBps, active ? 1n : 0n], nonce);

  return {
    encryptedRateBps: Array.from(ciphertext[0]),
    encryptedActive: Array.from(ciphertext[1]),
    encryptedPubkey: Array.from(lenderPub),
    nonce: new BN(deserializeLE(nonce).toString()),
  };
}

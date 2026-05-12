"use client";

import { AnchorProvider, Program } from "@coral-xyz/anchor";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { useMemo } from "react";
import idl from "../../idl/obscura.json";
import type { Obscura } from "../../idl/obscura";

function createReadOnlyProvider(connection: AnchorProvider["connection"]) {
  const dummyWallet = {
    publicKey: undefined as never,
    signTransaction: async () => {
      throw new Error("Read-only provider cannot sign transactions");
    },
    signAllTransactions: async () => {
      throw new Error("Read-only provider cannot sign transactions");
    },
  };

  return new AnchorProvider(connection, dummyWallet as never, {
    commitment: "confirmed",
  });
}

export function useObscuraProgram(): Program<Obscura> {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();

  return useMemo(() => {
    const provider = wallet
      ? new AnchorProvider(connection, wallet, { commitment: "confirmed" })
      : createReadOnlyProvider(connection);
    return new Program<Obscura>(idl as never, provider);
  }, [connection, wallet]);
}

export function useReadOnlyProgram(): Program<Obscura> {
  const { connection } = useConnection();

  return useMemo(() => {
    const provider = createReadOnlyProvider(connection);
    return new Program<Obscura>(idl as never, provider);
  }, [connection]);
}

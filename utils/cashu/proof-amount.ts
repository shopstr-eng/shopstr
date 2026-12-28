import type { Proof } from "@cashu/cashu-ts";

export function cashuAmountToNumber(amount: unknown): number {
  let value: number;

  if (
    typeof amount === "object" &&
    amount !== null &&
    "toNumber" in amount &&
    typeof amount.toNumber === "function"
  ) {
    value = amount.toNumber();
  } else if (typeof amount === "number" || typeof amount === "string") {
    value = Number(amount);
  } else {
    throw new Error("Invalid Cashu proof amount");
  }

  if (!Number.isFinite(value)) {
    throw new Error("Invalid Cashu proof amount");
  }

  return value;
}

export function proofAmountToNumber(proof: { amount: unknown }): number {
  return cashuAmountToNumber(proof.amount);
}

export function sumProofAmounts(proofs: Array<{ amount: unknown }>): number {
  return proofs.reduce((sum, proof) => sum + proofAmountToNumber(proof), 0);
}

export interface MintBalanceSummary {
  mintUrl: string;
  balance: number;
  isActive: boolean;
  isUnavailable: boolean;
}

export interface WalletMintBalancesSummary {
  totalBalance: number;
  activeMintBalance: number;
  perMintBalances: MintBalanceSummary[];
  unmappedBalance: number;
}

/**
 * Aggregates proof balances per configured Cashu mint using each mint's
 * loaded keyset IDs, isolating unavailable mints and surfacing unmapped proofs.
 */
export function summarizeMintBalances({
  mints,
  proofs,
  mintKeysetIds,
  failedMints = {},
}: {
  mints: readonly string[];
  proofs: ReadonlyArray<Pick<Proof, "id"> & { amount: unknown }>;
  mintKeysetIds: Record<string, readonly string[]>;
  failedMints?: Record<string, boolean>;
}): WalletMintBalancesSummary {
  const uniqueMints = Array.from(new Set(mints.filter(Boolean)));
  const activeMint = uniqueMints[0] ?? "";
  const keysetToMint = new Map<string, string>();

  for (const mintUrl of uniqueMints) {
    for (const keysetId of mintKeysetIds[mintUrl] ?? []) {
      if (!keysetToMint.has(keysetId)) {
        keysetToMint.set(keysetId, mintUrl);
      }
    }
  }

  const balanceByMint = new Map<string, number>();
  for (const mintUrl of uniqueMints) {
    balanceByMint.set(mintUrl, 0);
  }

  let totalBalance = 0;
  let unmappedBalance = 0;

  for (const proof of proofs) {
    const amount = proofAmountToNumber(proof);
    totalBalance += amount;
    const matchedMint = keysetToMint.get(proof.id);
    if (matchedMint !== undefined) {
      balanceByMint.set(
        matchedMint,
        (balanceByMint.get(matchedMint) ?? 0) + amount
      );
    } else {
      unmappedBalance += amount;
    }
  }

  const perMintBalances: MintBalanceSummary[] = uniqueMints.map((mintUrl) => ({
    mintUrl,
    balance: balanceByMint.get(mintUrl) ?? 0,
    isActive: mintUrl === activeMint,
    isUnavailable: Boolean(failedMints[mintUrl]),
  }));

  return {
    totalBalance,
    activeMintBalance: activeMint ? (balanceByMint.get(activeMint) ?? 0) : 0,
    perMintBalances,
    unmappedBalance,
  };
}

import type { Proof, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { withMintRetry, type MintRetryOptions } from "./mint-retry-service";
import {
  getPendingMintQuotes,
  updatePendingMintQuote,
  type MintQuoteOutputs,
} from "./pending-mint-operations";
import { deriveWalletSeed, getSeedId } from "./wallet-seed";

const RESTORE_RETRY: MintRetryOptions = {
  maxAttempts: 3,
  perAttemptTimeoutMs: 15000,
  totalTimeoutMs: 45000,
};

export function isAlreadyIssuedError(error: unknown): boolean {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  const message = (
    cause instanceof Error ? cause.message : String(cause)
  ).toLowerCase();
  return message.includes("issued") || message.includes("already");
}

/**
 * Prepare the outputs for a quote and save which counters they use before
 * anything is sent, so they can be made again after a reload.
 */
async function prepareOutputs(
  wallet: CashuWallet,
  quoteId: string,
  amount: number,
  seedId: string,
  reuse?: MintQuoteOutputs
) {
  let outputs = reuse;
  const preview = await wallet.prepareMint(
    "bolt11",
    amount,
    { quote: quoteId },
    {
      keysetId: reuse?.keysetId,
      onCountersReserved: ({ keysetId, start, count }) => {
        outputs = { seedId, keysetId, start, count };
      },
    },
    { type: "deterministic", counter: reuse?.start ?? 0 }
  );
  if (!outputs) throw new Error("No counters were reserved for the mint quote");
  updatePendingMintQuote(quoteId, { outputs });
  return { preview, outputs };
}

/** Ask the mint for signatures it already gave for these outputs (NUT-09). */
async function restoreOutputs(
  wallet: CashuWallet,
  { keysetId, start, count }: MintQuoteOutputs
): Promise<Proof[]> {
  const { proofs } = await withMintRetry(
    () => wallet.restore(start, count, { keysetId }),
    RESTORE_RETRY
  );
  if (proofs.length === 0) return [];
  const states = await withMintRetry(
    () => wallet.checkProofsStates(proofs),
    RESTORE_RETRY
  );
  return proofs.filter((_, i) => states[i]?.state === "UNSPENT");
}

/**
 * Claim the proofs of a paid mint quote. With a wallet key the outputs come
 * from the wallet seed, so every retry asks for the same proofs, and proofs
 * the mint signed but we never received can be restored.
 */
export async function claimMintQuote(
  wallet: CashuWallet,
  quoteId: string,
  amount: number,
  cashuPrivkey: string | undefined,
  retry: MintRetryOptions
): Promise<Proof[]> {
  const saved = getPendingMintQuotes().find(
    (quote) => quote.quoteId === quoteId
  )?.outputs;

  if (!cashuPrivkey) {
    // The saved outputs may be signed already, so wait for the key.
    if (saved) throw new Error("Cashu wallet key is not available yet");
    return withMintRetry(() => wallet.mintProofsBolt11(amount, quoteId), retry);
  }

  const seedId = getSeedId(deriveWalletSeed(cashuPrivkey));
  const getQuoteState = async () =>
    (
      await withMintRetry(
        () => wallet.checkMintQuoteBolt11(quoteId),
        RESTORE_RETRY
      )
    ).state;

  const ours = saved?.seedId === seedId ? saved : undefined;
  const reuse =
    ours && wallet.getKeyset(ours.keysetId).isActive ? ours : undefined;
  if (saved && !reuse && (await getQuoteState()) === "ISSUED") {
    // Another account on this browser made these outputs. Keep the record, so
    // the proofs can be restored when that wallet is back.
    if (!ours)
      throw new Error("Mint quote belongs to another Cashu wallet key");
    // The mint has a new keyset, so restore before the record is replaced.
    const proofs = await restoreOutputs(wallet, ours);
    if (proofs.length > 0) return proofs;
    throw new Error("Mint quote already issued");
  }

  const claim = async (from?: MintQuoteOutputs) => {
    const { preview, outputs } = await prepareOutputs(
      wallet,
      quoteId,
      amount,
      seedId,
      from
    );
    try {
      return await withMintRetry(() => wallet.completeMint(preview), retry);
    } catch (error) {
      if (!isAlreadyIssuedError(error)) throw error;
      return { error, outputs };
    }
  };

  const first = await claim(reuse);
  if (Array.isArray(first)) return first;
  if (!wallet.getMintInfo().isSupported(9).supported) throw first.error;

  if ((await getQuoteState()) === "ISSUED") {
    // The mint signed our outputs, but its reply was lost.
    const proofs = await restoreOutputs(wallet, first.outputs);
    if (proofs.length > 0) return proofs;
    throw first.error;
  }

  // The quote is still open, so it was the counters that were used before, on
  // another device or before storage was cleared. Move past them and try again.
  const { keysetId, start, count } = first.outputs;
  const { lastCounterWithSignature } = await withMintRetry(
    () => wallet.batchRestore(300, 100, start, keysetId),
    { ...RESTORE_RETRY, perAttemptTimeoutMs: 30000, totalTimeoutMs: 90000 }
  );
  await wallet.counters.advanceToAtLeast(
    keysetId,
    Math.max(start + count, (lastCounterWithSignature ?? 0) + 1)
  );
  const second = await claim();
  if (Array.isArray(second)) return second;
  throw second.error;
}

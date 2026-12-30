import type { Proof, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { withMintRetry, type MintRetryOptions } from "./mint-retry-service";
import {
  getPendingMintQuotes,
  updatePendingMintQuote,
  type MintQuoteOutputs,
} from "./pending-mint-operations";
import { sumProofAmounts } from "./proof-amount";
import {
  CounterStorageError,
  deriveWalletSeed,
  getSeedId,
} from "./wallet-seed";

const READ_RETRY: MintRetryOptions = {
  maxAttempts: 3,
  perAttemptTimeoutMs: 15000,
  totalTimeoutMs: 45000,
};
const MAX_ROUNDS = 4;
const PENDING_WAIT_MS = 2000;
const SCAN_SIZE = 100;
const SCAN_EMPTY_BATCHES = 3;

/** The mint issued the quote and its proofs are out of reach or spent. */
export class MintQuoteIssuedError extends Error {
  constructor(cause?: unknown) {
    super("Mint quote already issued", { cause });
    this.name = "MintQuoteIssuedError";
  }
}

const getSavedOutputs = (quoteId: string): MintQuoteOutputs[] =>
  getPendingMintQuotes().find((quote) => quote.quoteId === quoteId)?.outputs ??
  [];

/** `wallet.getKeyset` throws for inactive keysets, their keys aren't loaded. */
function isActiveKeyset(wallet: CashuWallet, keysetId: string): boolean {
  return wallet.keyChain
    .getKeysets()
    .some((keyset) => keyset.id === keysetId && keyset.isActive);
}

/** Ask the mint for signatures it already gave for these outputs (NUT-09). */
const restore = (
  wallet: CashuWallet,
  { keysetId, start, count }: Omit<MintQuoteOutputs, "seedId">
) =>
  withMintRetry(() => wallet.restore(start, count, { keysetId }), READ_RETRY);

/**
 * Get back the proofs of an issued quote. The amount has to match, because a
 * counter that was used twice can belong to the proofs of something else.
 */
async function restoreIssuedQuote(
  wallet: CashuWallet,
  amount: number,
  saved: MintQuoteOutputs[],
  seedId: string | undefined
): Promise<Proof[]> {
  // Newest first. A failed request stops the search: going on could pick up
  // proofs that another device made with older counters.
  for (const outputs of [...saved].reverse()) {
    if (outputs.seedId !== seedId) continue;
    const { proofs } = await restore(wallet, outputs);
    if (sumProofAmounts(proofs) !== amount) continue;
    const states = await withMintRetry(
      () => wallet.checkProofsStates(proofs),
      READ_RETRY
    );
    const unspent = proofs.filter((_, i) => states[i]?.state === "UNSPENT");
    if (unspent.length > 0) return unspent;
    if (states.every(({ state }) => state === "SPENT")) {
      throw new MintQuoteIssuedError();
    }
    throw new Error("The proofs of the mint quote are being spent");
  }
  // Keep trying on later visits, the outputs may belong to a wallet key that
  // isn't loaded.
  throw new Error("Could not restore the proofs of the mint quote yet");
}

/** Move past every counter from `start` on that the mint has signed before. */
async function skipUsedCounters(
  wallet: CashuWallet,
  { keysetId, start, count }: MintQuoteOutputs
): Promise<void> {
  await wallet.counters.advanceToAtLeast(keysetId, start + count);
  let empty = 0;
  for (let from = start + count; empty < SCAN_EMPTY_BATCHES;) {
    const { lastCounterWithSignature: last } = await restore(wallet, {
      keysetId,
      start: from,
      count: SCAN_SIZE,
    });
    from += SCAN_SIZE;
    if (last === undefined) {
      empty++;
      continue;
    }
    empty = 0;
    // Saved after every batch, so a long scan can continue where it stopped.
    await wallet.counters.advanceToAtLeast(keysetId, last + 1);
  }
}

/**
 * Claim the proofs of a paid mint quote.
 *
 * With a wallet key the outputs come from the wallet seed and are saved before
 * they are sent. Every retry then asks for the same proofs, and proofs the mint
 * signed but we never received can be restored. What happened to the quote is
 * always read from the mint, never guessed from an error message.
 *
 * Throws MintQuoteIssuedError when there is nothing left to claim. After any
 * other error the quote should be kept and tried again.
 */
export async function claimMintQuote(
  wallet: CashuWallet,
  quoteId: string,
  amount: number,
  cashuPrivkey: string | undefined,
  retry: MintRetryOptions
): Promise<Proof[]> {
  const isIssued = async () => {
    const quote = await withMintRetry(
      () => wallet.checkMintQuoteBolt11(quoteId),
      READ_RETRY
    );
    return quote.state === "ISSUED";
  };
  const seedId = cashuPrivkey
    ? getSeedId(deriveWalletSeed(cashuPrivkey))
    : undefined;
  let saved = getSavedOutputs(quoteId);
  const restoreSaved = () => restoreIssuedQuote(wallet, amount, saved, seedId);

  const claimWithRandomSecrets = async () => {
    try {
      return await withMintRetry(
        () =>
          wallet.mintProofsBolt11(amount, quoteId, undefined, {
            type: "random",
          }),
        retry
      );
    } catch (error) {
      if (!(await isIssued())) throw error;
      if (saved.length > 0) return restoreSaved();
      throw new MintQuoteIssuedError(error);
    }
  };

  if (await isIssued()) {
    if (saved.length > 0) return restoreSaved();
    throw new MintQuoteIssuedError();
  }

  // A seed only helps if the mint can restore. Without that, counters another
  // device used couldn't be found either, so keep using random secrets.
  if (!seedId || !wallet.getMintInfo().isSupported(9).supported) {
    return claimWithRandomSecrets();
  }

  const last = saved.filter((outputs) => outputs.seedId === seedId).at(-1);
  let outputs =
    last && isActiveKeyset(wallet, last.keysetId) ? last : undefined;
  let lastError: unknown;

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const reused: MintQuoteOutputs | undefined = outputs;
    let preview;
    try {
      preview = await wallet.prepareMint(
        "bolt11",
        amount,
        { quote: quoteId },
        {
          keysetId: reused?.keysetId,
          onCountersReserved: (used) => {
            outputs = {
              seedId,
              keysetId: used.keysetId,
              start: used.start,
              count: used.count,
            };
          },
        },
        { type: "deterministic", counter: reused?.start ?? 0 }
      );
    } catch (error) {
      if (error instanceof CounterStorageError) return claimWithRandomSecrets();
      throw error;
    }
    if (!outputs) throw new Error("No counters were reserved for the quote");
    if (outputs !== reused) {
      // Add to the list and never replace it: an older request may still be
      // the one the mint signs.
      saved = [...saved, outputs];
      updatePendingMintQuote(quoteId, { outputs: saved });
    }

    try {
      return await withMintRetry(() => wallet.completeMint(preview), retry);
    } catch (error) {
      lastError = error;
    }

    if (await isIssued()) return restoreSaved();

    const { lastCounterWithSignature } = await restore(wallet, outputs);
    if (lastCounterWithSignature !== undefined) {
      // Still not issued, so these signatures are for something else: another
      // device used the counters, or they were used before storage was cleared.
      await skipUsedCounters(wallet, outputs);
      outputs = undefined;
    } else if (/pending/i.test(String(lastError)) && round < MAX_ROUNDS) {
      // An earlier request is still being signed. Ask again for the same.
      await new Promise((resolve) => setTimeout(resolve, PENDING_WAIT_MS));
    } else {
      break;
    }
  }
  throw lastError;
}

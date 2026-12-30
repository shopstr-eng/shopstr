import { useContext, useEffect } from "react";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  Proof,
} from "@cashu/cashu-ts";
import {
  PendingMintQuote,
  recoverPendingMintQuotes,
  getPendingMintQuotes,
} from "@/utils/cashu/pending-mint-operations";
import { publishProofEvent } from "@/utils/nostr/nostr-helper-functions";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { Transaction, TRANSACTION_TYPES } from "@/utils/types/types";

const RECOVERY_POLL_INTERVAL_MS = 60_000;

/**
 * Mounted once near the root of the app. On signer/nostr availability,
 * window focus/visibility, and a periodic interval, walks any durable pending
 * mint quotes (left behind by a tab close, network blip, or abandoned
 * checkout) and finishes the claim, publishing the recovered proofs back to
 * the user's nostr wallet event.
 *
 * Idempotent: `recoverPendingMintQuotes` shares a single in-flight pass so
 * concurrent triggers never claim a quote twice.
 */
export function MintRecoveryBoot(): null {
  const { signer, isAuthStateResolved, isLoggedIn } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);

  useEffect(() => {
    if (!isAuthStateResolved || !isLoggedIn) return;
    if (!signer || !nostr) return;
    if (typeof window === "undefined") return;

    const runRecovery = async () => {
      // Cheap pre-check before doing any wallet construction work.
      const pending = getPendingMintQuotes().filter(
        (q) => q.status === "awaiting_payment" || q.status === "paid_unclaimed"
      );
      if (pending.length === 0) {
        return;
      }

      try {
        const result = await recoverPendingMintQuotes({
          buildWallet: async (mintUrl: string) => {
            const wallet = new CashuWallet(new CashuMint(mintUrl));
            await wallet.loadMint();
            return wallet;
          },
          onProofsClaimed: async (quote: PendingMintQuote, proofs: Proof[]) => {
            // Once wallet.mintProofsBolt11 has returned bearer proofs, they
            // must always be persisted even if this effect has already cleaned
            // up (React StrictMode remount, dependency update, or unmount).
            const tokens = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
            const existingSecrets = new Set(
              tokens
                .map((token) => token.secret)
                .filter(
                  (secret): secret is string => typeof secret === "string"
                )
            );
            const newProofs = proofs.filter(
              (proof) =>
                typeof proof.secret !== "string" ||
                !existingSecrets.has(proof.secret)
            );
            if (newProofs.length === 0) {
              return;
            }

            const history = storage.getJson<Transaction[]>(
              STORAGE_KEYS.HISTORY,
              []
            );
            storage.setJson(STORAGE_KEYS.TOKENS, [...tokens, ...newProofs]);
            storage.setJson(STORAGE_KEYS.HISTORY, [
              {
                type: TRANSACTION_TYPES.MINT,
                amount: quote.amount,
                date: Math.floor(Date.now() / 1000),
              },
              ...history,
            ]);

            try {
              await publishProofEvent(
                nostr,
                signer,
                quote.mintUrl,
                newProofs,
                "in",
                quote.amount.toString()
              );
            } catch (publishError) {
              console.warn(
                "[mint-recovery] proof event publish failed; tokens are safe in localStorage:",
                publishError
              );
            }
          },
        });

        if (result.recovered > 0 || result.abandoned > 0) {
          console.warn(
            `[mint-recovery] processed ${result.total} pending quote(s):`,
            result
          );
        }
      } catch (err) {
        console.warn("[mint-recovery] boot pass failed:", err);
      }
    };

    void runRecovery();

    const handleFocus = () => {
      void runRecovery();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void runRecovery();
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    const intervalId = setInterval(() => {
      void runRecovery();
    }, RECOVERY_POLL_INTERVAL_MS);

    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearInterval(intervalId);
    };
  }, [signer, nostr, isAuthStateResolved, isLoggedIn]);

  return null;
}

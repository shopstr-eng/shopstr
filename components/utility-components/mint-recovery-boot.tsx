import { useContext, useEffect, useRef } from "react";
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

/**
 * Mounted once near the root of the app. On first signer/nostr availability,
 * walks any durable pending mint quotes (left behind by a tab close, network
 * blip, or mint outage during the claim step) and finishes the claim,
 * publishing the recovered proofs back to the user's nostr wallet event.
 *
 * Idempotent: a single in-flight guard prevents concurrent recovery passes,
 * and the recovery driver itself is safe to invoke when there is nothing
 * pending.
 */
export function MintRecoveryBoot(): null {
  const { signer, pubkey, isAuthStateResolved, isLoggedIn } =
    useContext(SignerContext);
  const { nostr } = useContext(NostrContext);
  const lastRecoveredPubkeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isAuthStateResolved || !isLoggedIn || !pubkey) {
      lastRecoveredPubkeyRef.current = null;
      return;
    }
    if (lastRecoveredPubkeyRef.current === pubkey) return;
    if (!signer || !nostr) return;
    if (typeof window === "undefined") return;

    // Cheap pre-check scoped strictly to quotes bound to this account.
    const pending = getPendingMintQuotes({ ownerPubkey: pubkey });
    if (pending.length === 0) {
      lastRecoveredPubkeyRef.current = pubkey;
      return;
    }

    lastRecoveredPubkeyRef.current = pubkey;

    (async () => {
      try {
        const result = await recoverPendingMintQuotes({
          ownerPubkey: pubkey,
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

            // Read-back verify the wallet write before allowing the caller to
            // remove the pending quote record (storage.setJson swallows errors).
            const targetSecrets = new Set(
              newProofs
                .map((proof) => proof.secret)
                .filter(
                  (secret): secret is string => typeof secret === "string"
                )
            );
            const persistedTokens = storage.getJson<Proof[]>(
              STORAGE_KEYS.TOKENS,
              []
            );
            const secretCounts = new Map<string, number>();
            for (const token of persistedTokens) {
              if (targetSecrets.has(token.secret)) {
                secretCounts.set(
                  token.secret,
                  (secretCounts.get(token.secret) ?? 0) + 1
                );
              }
            }
            const writeVerified = [...targetSecrets].every(
              (secret) => (secretCounts.get(secret) ?? 0) >= 1
            );
            if (!writeVerified) {
              throw new Error(
                "Wallet storage write could not be verified; keeping pending mint quote."
              );
            }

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
    })();
  }, [signer, nostr, pubkey, isAuthStateResolved, isLoggedIn]);

  return null;
}

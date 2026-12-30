import { useContext, useEffect, useRef, useState } from "react";
import type { Proof } from "@cashu/cashu-ts";
import {
  PendingMintQuote,
  recoverPendingMintQuotes,
  getPendingMintQuotes,
  markMintQuoteClaimed,
  onMintRecoveryRequest,
} from "@/utils/cashu/pending-mint-operations";
import { publishProofEvent } from "@/utils/nostr/nostr-helper-functions";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { createCashuWallet } from "@/utils/cashu/wallet-seed";
import { CashuWalletContext } from "@/utils/context/context";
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
  const { signer, isAuthStateResolved, isLoggedIn } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);
  const { isLoading: isWalletLoading, cashuPrivkey } =
    useContext(CashuWalletContext);
  const ranOnceRef = useRef(false);
  const [requests, setRequests] = useState(0);

  useEffect(
    () =>
      onMintRecoveryRequest(() => {
        ranOnceRef.current = false;
        setRequests((count) => count + 1);
      }),
    []
  );

  useEffect(() => {
    if (ranOnceRef.current) return;
    if (!isAuthStateResolved || !isLoggedIn) return;
    if (!signer || !nostr) return;
    if (typeof window === "undefined") return;

    // The wallet key arrives with the wallet, and the claim needs it. A quote
    // that is paid while the wallet loads is claimed here as well.
    if (isWalletLoading) return;

    // Cheap pre-check before doing any wallet construction work.
    const pending = getPendingMintQuotes();
    if (pending.length === 0) {
      ranOnceRef.current = true;
      return;
    }

    ranOnceRef.current = true;

    (async () => {
      try {
        const result = await recoverPendingMintQuotes({
          buildWallet: async (mintUrl: string) => {
            const wallet = createCashuWallet(mintUrl, cashuPrivkey);
            await wallet.loadMint();
            return wallet;
          },
          cashuPrivkey,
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
            markMintQuoteClaimed(quote.quoteId);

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
  }, [
    signer,
    nostr,
    isAuthStateResolved,
    isLoggedIn,
    isWalletLoading,
    cashuPrivkey,
    requests,
  ]);

  return null;
}

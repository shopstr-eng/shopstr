import { useContext, useEffect, useRef, useState } from "react";
import type { Proof } from "@cashu/cashu-ts";
import {
  PendingMintQuote,
  recoverPendingMintQuotes,
  getPendingMintQuotes,
  isPendingMintQuoteVisibleTo,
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

const MAX_BOOT_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 5_000;

/**
 * Mounted once near the root of the app. On signer/nostr availability (and
 * after login/account switches once the wallet key finishes loading), walks
 * durable pending mint quotes visible to the active account, finishes claims,
 * and publishes recovered proofs back to Nostr.
 *
 * Retries transient mint failures with bounded exponential backoff so an
 * offline mint does not trigger unbounded polling on every render.
 */
export function MintRecoveryBoot(): null {
  const { signer, isAuthStateResolved, isLoggedIn, pubkey } =
    useContext(SignerContext);
  const { nostr } = useContext(NostrContext);
  const { isLoading: isWalletLoading, cashuPrivkey } =
    useContext(CashuWalletContext);
  const completedPubkeyRef = useRef<string | null>(null);
  const currentSessionRef = useRef<string | null>(null);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      currentSessionRef.current = null;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!isAuthStateResolved || !isLoggedIn) return;

    const triggerRecovery = () => {
      completedPubkeyRef.current = null;
      retryCountRef.current = 0;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (isMountedRef.current) {
        setRetryTick((tick) => tick + 1);
      }
    };

    const unsubscribeRecoveryRequest = onMintRecoveryRequest(triggerRecovery);
    window.addEventListener("online", triggerRecovery);
    return () => {
      unsubscribeRecoveryRequest();
      window.removeEventListener("online", triggerRecovery);
    };
  }, [isAuthStateResolved, isLoggedIn]);

  useEffect(() => {
    if (
      !isAuthStateResolved ||
      !isLoggedIn ||
      !signer ||
      !nostr ||
      typeof window === "undefined"
    ) {
      completedPubkeyRef.current = null;
      currentSessionRef.current = null;
      retryCountRef.current = 0;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      return;
    }

    const sessionKey = pubkey || "__default__";
    if (currentSessionRef.current !== sessionKey) {
      retryCountRef.current = 0;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    }
    currentSessionRef.current = sessionKey;

    // The wallet key arrives with the wallet, and the claim needs it. Wait
    // without locking out the session so recovery runs once wallet state settles.
    if (isWalletLoading) return;

    if (completedPubkeyRef.current === sessionKey) return;

    // Cheap pre-check before doing any wallet construction work. Do not lock
    // out the session when nothing is actionable yet so later quotes can recover.
    const actionable = getPendingMintQuotes().filter(
      (quote) =>
        quote.status !== "claimed" &&
        quote.status !== "failed_terminal" &&
        isPendingMintQuoteVisibleTo(quote, pubkey)
    );
    if (actionable.length === 0) {
      return;
    }

    completedPubkeyRef.current = sessionKey;

    const scheduleBoundedRetry = () => {
      if (!isMountedRef.current) return;
      if (currentSessionRef.current !== sessionKey) return;
      if (retryCountRef.current >= MAX_BOOT_RETRIES) return;
      const attempt = retryCountRef.current;
      retryCountRef.current += 1;
      completedPubkeyRef.current = null;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
      }
      retryTimerRef.current = setTimeout(
        () => {
          retryTimerRef.current = null;
          if (
            isMountedRef.current &&
            currentSessionRef.current === sessionKey
          ) {
            setRetryTick((tick) => tick + 1);
          }
        },
        BASE_RETRY_DELAY_MS * Math.pow(2, attempt)
      );
    };

    (async () => {
      try {
        const result = await recoverPendingMintQuotes({
          ownerPubkey: pubkey,
          buildWallet: async (mintUrl: string) => {
            const wallet = createCashuWallet(mintUrl, cashuPrivkey);
            await wallet.loadMint();
            return wallet;
          },
          cashuPrivkey,
          onProofsClaimed: async (quote: PendingMintQuote, proofs: Proof[]) => {
            // Once minted proofs have arrived, always persist them to storage even if
            // this effect cleaned up or the user switched accounts mid-flight.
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
          console.info("[mint-recovery] boot recovery summary:", result);
        }

        if (currentSessionRef.current !== sessionKey) return;

        if (result.failed > 0) {
          scheduleBoundedRetry();
        } else {
          retryCountRef.current = 0;
        }
      } catch (err) {
        if (currentSessionRef.current !== sessionKey) return;
        console.warn("[mint-recovery] boot pass failed:", err);
        scheduleBoundedRetry();
      }
    })();
  }, [
    signer,
    nostr,
    isAuthStateResolved,
    isLoggedIn,
    isWalletLoading,
    cashuPrivkey,
    pubkey,
    retryTick,
  ]);

  return null;
}

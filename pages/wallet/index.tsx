import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/router";
import { getLocalStorageData } from "@/utils/nostr/nostr-helper-functions";
import MintButton from "../../components/wallet/mint-button";
import ReceiveButton from "../../components/wallet/receive-button";
import SendButton from "../../components/wallet/send-button";
import PayButton from "../../components/wallet/pay-button";
import Transactions from "../../components/wallet/transactions";
import PendingPayouts from "../../components/wallet/pending-payouts";
import UnconfirmedCartPayments from "../../components/wallet/unconfirmed-cart-payments";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  Keyset as MintKeyset,
  Proof,
} from "@cashu/cashu-ts";
import ProtectedRoute from "@/components/utility-components/protected-route";
import { summarizeMintBalances } from "@/utils/cashu/proof-amount";
import { STORAGE_KEYS } from "@/utils/storage";
import { useLocalStorageSubscription } from "@/utils/hooks/useLocalStorageSubscription";

const Wallet = () => {
  const [mintKeysetIds, setMintKeysetIds] = useState<Record<string, string[]>>(
    {}
  );
  const [failedMints, setFailedMints] = useState<Record<string, boolean>>({});
  const [settledMints, setSettledMints] = useState<Record<string, boolean>>({});
  const loadedOrPendingMintsRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);
  const router = useRouter();

  const localStorageData = useMemo(() => getLocalStorageData(), []);
  const { mints: initialMints, tokens: initialTokens } = localStorageData;

  const liveMints = useLocalStorageSubscription<string[]>(
    STORAGE_KEYS.MINTS,
    () => getLocalStorageData().mints,
    initialMints ?? []
  );

  // Key by content so a fresh array reference from localStorage doesn't re-run the effect.
  const mintsKey = useMemo(
    () => Array.from(new Set((liveMints || []).filter(Boolean))).join("\n"),
    [liveMints]
  );

  const uniqueMints = useMemo(
    () => (mintsKey ? mintsKey.split("\n") : []),
    [mintsKey]
  );

  const liveTokens = useLocalStorageSubscription<Proof[]>(
    STORAGE_KEYS.TOKENS,
    () => getLocalStorageData().tokens as Proof[],
    (initialTokens as Proof[]) ?? []
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const activeSet = new Set(uniqueMints);
    Array.from(loadedOrPendingMintsRef.current).forEach((mintUrl) => {
      if (!activeSet.has(mintUrl)) {
        loadedOrPendingMintsRef.current.delete(mintUrl);
      }
    });

    uniqueMints.forEach((mintUrl) => {
      if (loadedOrPendingMintsRef.current.has(mintUrl)) return;
      loadedOrPendingMintsRef.current.add(mintUrl);

      void (async () => {
        try {
          const cashuWallet = new CashuWallet(new CashuMint(mintUrl));
          await cashuWallet.loadMint();
          const keysets = await cashuWallet.keyChain.getKeysets();
          if (!isMountedRef.current) return;
          const ids = (keysets || []).map((k: MintKeyset) => k.id);
          setMintKeysetIds((prev) => ({ ...prev, [mintUrl]: ids }));
          setFailedMints((prev) => ({ ...prev, [mintUrl]: false }));
        } catch (err) {
          if (!isMountedRef.current) return;
          setFailedMints((prev) => ({ ...prev, [mintUrl]: true }));
          console.warn(`Failed to load keysets for mint ${mintUrl}:`, err);
        } finally {
          if (isMountedRef.current) {
            setSettledMints((prev) => ({ ...prev, [mintUrl]: true }));
          }
        }
      })();
    });
  }, [mintsKey, uniqueMints]);

  const { totalBalance, perMintBalances, unmappedBalance } = useMemo(
    () =>
      summarizeMintBalances({
        mints: uniqueMints,
        proofs: liveTokens ?? [],
        mintKeysetIds,
        failedMints,
      }),
    [uniqueMints, liveTokens, mintKeysetIds, failedMints]
  );

  const handleMintClick = () => {
    router.push("/settings/preferences");
  };

  return (
    <ProtectedRoute>
      <div className="bg-light-bg dark:bg-dark-bg flex min-h-screen flex-col px-4 pt-[8rem]">
        <div className="mx-auto w-full max-w-3xl">
          <div className="mb-8 rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
            <h1 className="text-light-text dark:text-dark-text mb-3 text-center text-6xl font-bold">
              {totalBalance} sats
            </h1>
            {(perMintBalances.length > 0 || unmappedBalance > 0) && (
              <div
                className="mb-5 flex flex-col items-center gap-1.5"
                data-testid="mint-balance-breakdown"
              >
                {perMintBalances.map(
                  ({ mintUrl, balance, isActive, isUnavailable }) => (
                    <button
                      key={mintUrl}
                      type="button"
                      onClick={handleMintClick}
                      className="inline-flex max-w-full cursor-pointer flex-wrap items-center justify-center gap-1.5 rounded-md px-2 py-0.5 text-center text-sm break-all text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-800 dark:text-gray-300 dark:hover:bg-gray-700 dark:hover:text-white"
                    >
                      {isActive && (
                        <span className="bg-shopstr-purple-light text-light-bg dark:bg-shopstr-yellow-light dark:text-dark-bg rounded-full px-2 py-0.5 text-xs font-semibold not-italic">
                          Active
                        </span>
                      )}
                      <span className="italic">
                        {mintUrl}: {balance} sats
                      </span>
                      {isUnavailable && (
                        <span className="text-xs text-amber-600 dark:text-amber-400">
                          (Unavailable)
                        </span>
                      )}
                    </button>
                  )
                )}
                {uniqueMints.every((mintUrl) => settledMints[mintUrl]) &&
                  unmappedBalance > 0 && (
                    <p className="text-xs text-gray-500 italic dark:text-gray-400">
                      Other / Unmapped: {unmappedBalance} sats
                    </p>
                  )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              <div className="flex items-center justify-center">
                <ReceiveButton />
              </div>
              <div className="flex items-center justify-center">
                <SendButton />
              </div>
              <div className="flex items-center justify-center">
                <MintButton />
              </div>
              <div className="flex items-center justify-center">
                <PayButton />
              </div>
            </div>
          </div>

          <UnconfirmedCartPayments />
          <PendingPayouts />

          <div className="flex justify-center">
            <Transactions />
          </div>
        </div>
      </div>
    </ProtectedRoute>
  );
};

export default Wallet;

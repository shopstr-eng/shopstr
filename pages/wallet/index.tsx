import { useState, useEffect, useMemo } from "react";
import { useRouter } from "next/router";
import { getLocalStorageData } from "@/utils/nostr/nostr-helper-functions";
import MintButton from "../../components/wallet/mint-button";
import ReceiveButton from "../../components/wallet/receive-button";
import SendButton from "../../components/wallet/send-button";
import PayButton from "../../components/wallet/pay-button";
import Transactions from "../../components/wallet/transactions";
import PendingPayouts from "../../components/wallet/pending-payouts";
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
  const router = useRouter();

  const localStorageData = useMemo(() => getLocalStorageData(), []);
  const { mints, tokens: initialTokens } = localStorageData;
  const uniqueMints = useMemo(
    () => Array.from(new Set((mints || []).filter(Boolean))),
    [mints]
  );

  const liveTokens = useLocalStorageSubscription<Proof[]>(
    STORAGE_KEYS.TOKENS,
    () => getLocalStorageData().tokens as Proof[],
    (initialTokens as Proof[]) ?? []
  );

  useEffect(() => {
    if (uniqueMints.length === 0) {
      setMintKeysetIds({});
      setFailedMints({});
      return;
    }

    let cancelled = false;

    const loadMintKeysets = async () => {
      const results = await Promise.allSettled(
        uniqueMints.map(async (mintUrl) => {
          const cashuWallet = new CashuWallet(new CashuMint(mintUrl));
          await cashuWallet.loadMint();
          const keysets = await cashuWallet.keyChain.getKeysets();
          return {
            mintUrl,
            keysetIds: (keysets || []).map((k: MintKeyset) => k.id),
          };
        })
      );

      if (cancelled) return;

      const nextKeysets: Record<string, string[]> = {};
      const nextFailed: Record<string, boolean> = {};

      results.forEach((result, index) => {
        const mintUrl = uniqueMints[index]!;
        if (result.status === "fulfilled") {
          nextKeysets[result.value.mintUrl] = result.value.keysetIds;
        } else {
          nextFailed[mintUrl] = true;
          console.warn(
            `Failed to load keysets for mint ${mintUrl}:`,
            result.reason
          );
        }
      });

      setMintKeysetIds(nextKeysets);
      setFailedMints(nextFailed);
    };

    loadMintKeysets();

    return () => {
      cancelled = true;
    };
  }, [uniqueMints]);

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
                {unmappedBalance > 0 && (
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

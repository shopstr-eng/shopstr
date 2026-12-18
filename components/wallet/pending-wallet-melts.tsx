import { useCallback, useContext, useEffect, useState } from "react";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import {
  getPendingWalletMelts,
  PendingWalletMelt,
  PendingWalletMeltResolution,
  resolvePendingWalletMelt,
} from "@/utils/payments/pending-wallet-melts";

function mintHost(mintUrl: string): string {
  try {
    return new URL(mintUrl).host;
  } catch {
    return mintUrl;
  }
}

const PendingWalletMelts = () => {
  const { nostr } = useContext(NostrContext);
  const { signer, pubkey } = useContext(SignerContext);
  const [records, setRecords] = useState<PendingWalletMelt[]>([]);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [rowMessages, setRowMessages] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const refreshRecords = useCallback(() => {
    if (!pubkey) {
      setRecords([]);
      return;
    }
    setRecords(
      getPendingWalletMelts().filter((record) => record.ownerPubkey === pubkey)
    );
  }, [pubkey]);

  useEffect(() => {
    refreshRecords();
    const onStorage = () => refreshRecords();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [refreshRecords]);

  if (records.length === 0 && !notice) return null;

  const describeResolution = (result: PendingWalletMeltResolution): string => {
    switch (result.status) {
      case "completed":
        return result.recoveredAmount > 0
          ? `Lightning payment completed and ${result.recoveredAmount} sats of change were restored to your wallet.`
          : "Lightning payment completed at the mint.";
      case "recovered":
        return `Recovered ${result.recoveredAmount} sats back to your wallet.`;
      case "not-owner":
        return "This pending payment belongs to a different account.";
      default:
        return result.reason;
    }
  };

  const handleResolve = async (record: PendingWalletMelt) => {
    if (!nostr || !signer || !pubkey) {
      setRowMessages((prev) => ({
        ...prev,
        [record.meltQuoteId]: "Sign in to check or recover this payment.",
      }));
      return;
    }
    setResolvingId(record.meltQuoteId);
    setNotice(null);
    try {
      const result = await resolvePendingWalletMelt(
        record,
        nostr,
        signer,
        pubkey
      );
      const message = describeResolution(result);
      if (result.status === "completed" || result.status === "recovered") {
        setNotice(message);
        setRowMessages((prev) => {
          const next = { ...prev };
          delete next[record.meltQuoteId];
          return next;
        });
      } else {
        setRowMessages((prev) => ({
          ...prev,
          [record.meltQuoteId]: message,
        }));
      }
    } catch (error) {
      setRowMessages((prev) => ({
        ...prev,
        [record.meltQuoteId]:
          error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setResolvingId(null);
      refreshRecords();
    }
  };

  return (
    <div className="mb-8 rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
      {records.length > 0 && (
        <>
          <h2 className="text-light-text dark:text-dark-text mb-1 text-lg font-semibold">
            Pending wallet payments
          </h2>
          <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
            These Lightning payments did not finish cleanly. Check with the mint
            to confirm payment or recover your quarantined ecash proofs.
          </p>
        </>
      )}
      {notice && (
        <p
          className={`rounded-md bg-green-50 p-3 text-sm text-green-800 dark:bg-green-900/30 dark:text-green-200 ${
            records.length > 0 ? "mb-4" : ""
          }`}
        >
          {notice}
        </p>
      )}
      <ul className="space-y-4">
        {records.map((record) => (
          <li
            key={record.meltQuoteId}
            className="rounded-md border border-gray-200 p-4 dark:border-gray-700"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-light-text dark:text-dark-text truncate text-sm font-medium">
                  {sumProofAmounts(record.quarantinedProofs)} sats ·{" "}
                  {mintHost(record.mintUrl)}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {record.status} · {record.errorMessage}
                </p>
              </div>
              <button
                type="button"
                disabled={resolvingId !== null}
                onClick={() => handleResolve(record)}
                className="bg-shopstr-purple dark:bg-shopstr-yellow rounded-md px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:text-black"
              >
                {resolvingId === record.meltQuoteId
                  ? "Checking…"
                  : "Check & recover"}
              </button>
            </div>
            {rowMessages[record.meltQuoteId] && (
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                {rowMessages[record.meltQuoteId]}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};

export default PendingWalletMelts;

import { useContext, useState } from "react";
import { Mint as CashuMint, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import {
  dismissPendingWalletSwap,
  getPendingWalletSwaps,
  PendingWalletSwap,
  reconcilePendingWalletSwaps,
  ReconcileWalletSwapsResult,
} from "@/utils/cashu/pending-wallet-swaps";
import { useLocalStorageSubscription } from "@/utils/hooks/useLocalStorageSubscription";
import { STORAGE_KEYS } from "@/utils/storage";
import { storageEmitter } from "@/utils/storage-emitter";

function formatAge(timestamp: number): string {
  const minutes = Math.max(1, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function mintHost(mintUrl: string): string {
  try {
    return new URL(mintUrl).host;
  } catch {
    return mintUrl;
  }
}

function sumQuarantinedSats(record: PendingWalletSwap): number {
  return (record.quarantinedProofs ?? []).reduce((sum, p) => {
    const n = Number(p.amount ?? 0);
    return sum + (Number.isFinite(n) ? n : 0);
  }, 0);
}

function describeReconcileOutcome(result: ReconcileWalletSwapsResult): string {
  const parts: string[] = [];
  if (result.restored > 0) {
    parts.push(
      `Recovered ${result.restoredSats} sats (${result.restored} unspent proof(s)) back to your wallet.`
    );
  }
  if (result.recoveredOutputs > 0) {
    parts.push(
      `Recovered ${result.recoveredOutputSats} sats from completed mint swap outputs.`
    );
  }
  if (result.spentUnrecovered > 0) {
    parts.push(
      `Mint marked ${result.spentUnrecoveredSats} sats as spent and new outputs were not received.`
    );
  }
  if (result.keptPending > 0 && parts.length === 0) {
    return "Swap is still pending confirmation on the mint. Try checking again shortly.";
  }
  return parts.join(" ");
}

const PendingSwaps = () => {
  const { signer, pubkey } = useContext(SignerContext);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [rowMessages, setRowMessages] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const records = useLocalStorageSubscription<PendingWalletSwap[]>(
    STORAGE_KEYS.PENDING_WALLET_SWAPS,
    () => (pubkey ? getPendingWalletSwaps({ ownerPubkey: pubkey }) : []),
    [],
    [pubkey]
  );

  if (records.length === 0 && !notice) return null;

  const handleCheckAndRecover = async (record: PendingWalletSwap) => {
    const ownerPubkey = pubkey || (await signer?.getPubKey?.()) || "";
    if (!ownerPubkey || ownerPubkey !== record.ownerPubkey) {
      setRowMessages((prev) => ({
        ...prev,
        [record.swapId]: "Sign in with the owning account to check this swap.",
      }));
      return;
    }

    setCheckingId(record.swapId);
    setNotice(null);
    try {
      const wallet = new CashuWallet(new CashuMint(record.mintUrl));
      await wallet.loadMint();
      const outcome = await reconcilePendingWalletSwaps({
        ownerPubkey,
        mintUrl: record.mintUrl,
        wallet,
      });

      if (outcome.restored > 0 || outcome.recoveredOutputs > 0) {
        storageEmitter.emit(STORAGE_KEYS.TOKENS);
      }

      const message = describeReconcileOutcome(outcome);
      const stillExists = getPendingWalletSwaps({ ownerPubkey }).some(
        (item) => item.swapId === record.swapId
      );
      if (stillExists) {
        setRowMessages((prev) => ({
          ...prev,
          [record.swapId]: message,
        }));
      } else {
        setNotice(message || "Quarantined swap resolved.");
      }
    } catch (error) {
      setRowMessages((prev) => ({
        ...prev,
        [record.swapId]:
          error instanceof Error && error.message
            ? error.message
            : "Could not reach the mint to check this swap.",
      }));
    } finally {
      setCheckingId(null);
    }
  };

  const handleDismiss = (record: PendingWalletSwap) => {
    if (!pubkey) return;
    dismissPendingWalletSwap(record.swapId, pubkey);
    setNotice(null);
  };

  return (
    <div className="mb-8 rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
      <div className="mb-3">
        <h2 className="text-light-text dark:text-dark-text text-lg font-bold">
          Pending Swaps
        </h2>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Interrupted sends stay quarantined here per mint — even if you switch
          your active mint — until recovered or dismissed.
        </p>
      </div>
      {notice && (
        <div className="mb-3 rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-200">
          {notice}
        </div>
      )}
      <ul className="space-y-3">
        {records.map((record) => {
          const isSpentUnrecovered = record.status === "spent_unrecovered";
          const quarantinedSats = sumQuarantinedSats(record);
          const spentSats = Number(record.spentAmount ?? quarantinedSats);

          return (
            <li
              key={record.swapId}
              className="rounded-md border border-gray-200 p-4 dark:border-gray-700"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-light-text dark:text-dark-text truncate text-sm font-medium">
                    Send {record.amount} sats ({quarantinedSats} sats
                    quarantined) · {mintHost(record.mintUrl)}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {isSpentUnrecovered
                      ? "spent (outputs unrecovered)"
                      : "quarantined"}{" "}
                    · {formatAge(record.updatedAt)}
                  </p>
                </div>
                {isSpentUnrecovered ? (
                  <button
                    type="button"
                    onClick={() => handleDismiss(record)}
                    className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 dark:border-gray-600 dark:text-gray-200"
                  >
                    Dismiss
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={checkingId !== null}
                    onClick={() => handleCheckAndRecover(record)}
                    className="bg-shopstr-purple dark:bg-shopstr-yellow rounded-md px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:text-black"
                  >
                    {checkingId === record.swapId
                      ? "Checking…"
                      : "Check & recover"}
                  </button>
                )}
              </div>

              {isSpentUnrecovered && (
                <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
                  The mint already spent {spentSats} sats from this interrupted
                  swap and the new outputs were not received by the client.
                </p>
              )}

              {rowMessages[record.swapId] && (
                <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                  {rowMessages[record.swapId]}
                </p>
              )}
              {!rowMessages[record.swapId] &&
                !isSpentUnrecovered &&
                record.errorMessage && (
                  <p className="mt-2 truncate text-xs text-gray-400 dark:text-gray-500">
                    {record.errorMessage}
                  </p>
                )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default PendingSwaps;

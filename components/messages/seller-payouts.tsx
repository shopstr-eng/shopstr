import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { formatTimestampParts } from "@/utils/date-display";
import type { SellerPayout } from "@/utils/orders/seller-payouts";
import {
  readSellerWalletMatch,
  sellerWalletMatchKey,
  writeSellerWalletMatch,
  type SellerWalletMatch,
} from "@/utils/orders/seller-wallet-matches";
import SellerWalletMatchModal from "./seller-wallet-match-modal";

interface SellerPayoutOrder {
  orderId: string;
  orderCreatedAt: number;
  productTitle?: string;
  paymentMethod?: string;
  sellerPayout?: SellerPayout;
}

const statusLabels: Record<SellerPayout["status"] | "matched", string> = {
  confirmed: "Confirmed",
  reported: "Reported",
  pending: "Pending",
  "needs-review": "Needs review",
  cancelled: "Cancelled",
  matched: "Matched by seller",
};

function canMatchWalletPayment(order: SellerPayoutOrder): boolean {
  const status = order.sellerPayout?.status ?? "needs-review";
  return (
    order.paymentMethod !== "hodl" &&
    order.paymentMethod !== "Lightning Escrow" &&
    (status === "reported" || status === "needs-review")
  );
}

export default function SellerPayouts({
  orders,
  sellerPubkey,
  isLoading,
  loadError,
  onBack,
}: {
  orders: SellerPayoutOrder[];
  sellerPubkey: string;
  isLoading: boolean;
  loadError: string | null;
  onBack: () => void;
}) {
  const [matches, setMatches] = useState(new Map<string, SellerWalletMatch>());
  const [matchOrderId, setMatchOrderId] = useState<string | null>(null);
  const [matchesUnavailable, setMatchesUnavailable] = useState(false);

  useEffect(() => {
    const orderIds = orders
      .filter(canMatchWalletPayment)
      .map((order) => order.orderId);
    const keys = new Set<string>(
      orderIds.map((orderId) => sellerWalletMatchKey(sellerPubkey, orderId))
    );

    function loadMatches() {
      const nextMatches = new Map<string, SellerWalletMatch>();
      try {
        for (const orderId of orderIds) {
          const match = readSellerWalletMatch(sellerPubkey, orderId);
          if (match) nextMatches.set(orderId, match);
        }
        setMatches(nextMatches);
        setMatchesUnavailable(false);
      } catch {
        setMatchesUnavailable(true);
      }
    }

    function onStorage(event: StorageEvent) {
      if (event.key === null || keys.has(event.key)) {
        loadMatches();
      }
    }

    loadMatches();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [orders, sellerPubkey]);

  const selectedOrder = orders.find(
    (order) => order.orderId === matchOrderId && canMatchWalletPayment(order)
  );
  const matchedSats = orders.reduce((total, order) => {
    if (!canMatchWalletPayment(order)) return total;
    return total + (matches.get(order.orderId)?.amountSats ?? 0);
  }, 0);
  const confirmedSats = orders.reduce((total, { sellerPayout }) => {
    return sellerPayout?.status === "confirmed"
      ? total + sellerPayout.amountSats
      : total;
  }, 0);

  return (
    <div className="bg-light-bg dark:bg-dark-bg max-w-[98vw] min-w-0 px-4 py-4 sm:py-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-light-text dark:text-dark-text text-3xl font-bold">
          Seller Payouts
        </h1>
        <Button variant="flat" onPress={onBack}>
          Back to orders
        </Button>
      </div>
      {loadError && (
        <p role="alert" className="mb-4 text-red-600 dark:text-red-400">
          {loadError} Payouts shown may be incomplete or out of date.
        </p>
      )}
      {matchesUnavailable && (
        <p role="alert" className="mb-4 text-red-600 dark:text-red-400">
          Wallet matches could not be read from this browser.
        </p>
      )}
      {isLoading && (
        <p role="status" className="mb-4 text-gray-600 dark:text-gray-400">
          Loading payout records…
        </p>
      )}
      {orders.length > 0 ? (
        <>
          {!isLoading && (
            <div className="text-light-text dark:text-dark-text mb-1 flex flex-wrap gap-x-6 text-lg font-semibold">
              <p>{confirmedSats.toLocaleString()} sats confirmed</p>
              {matchedSats > 0 && (
                <p>{matchedSats.toLocaleString()} sats matched by seller</p>
              )}
            </div>
          )}
          <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
            Reported amounts come from order messages. Check these against your
            wallet.
          </p>
          <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
            <table
              aria-label="Seller payouts"
              className="w-full text-left text-sm text-gray-800 dark:text-gray-200"
            >
              <thead className="bg-gray-100 dark:bg-gray-800">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    Order
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Order date
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Method
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Payout amount
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Payout date
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Wallet match
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {orders.map((order) => {
                  const payout = order.sellerPayout;
                  const canMatch = canMatchWalletPayment(order);
                  const match = canMatch
                    ? matches.get(order.orderId)
                    : undefined;
                  const recordedSats =
                    payout?.status === "confirmed" ||
                    payout?.status === "reported"
                      ? payout.amountSats
                      : undefined;
                  const payoutSats = match?.amountSats ?? recordedSats;
                  const confirmedAt =
                    payout?.status === "confirmed" ? payout.confirmedAt : null;
                  return (
                    <tr key={order.orderId}>
                      <th scope="row" className="px-4 py-3 font-medium">
                        {order.productTitle || "Order"}
                        <span className="block text-xs font-normal break-all text-gray-600 dark:text-gray-400">
                          {order.orderId}
                        </span>
                      </th>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {formatTimestampParts(order.orderCreatedAt)[0] || "—"}
                      </td>
                      <td className="px-4 py-3">
                        {payout?.status === "reported"
                          ? payout.method
                          : order.paymentMethod === "hodl"
                            ? "Lightning Escrow"
                            : order.paymentMethod || "Not specified"}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                        {payoutSats !== undefined
                          ? `${payoutSats.toLocaleString()} sats`
                          : "—"}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {
                          statusLabels[
                            match
                              ? "matched"
                              : (payout?.status ?? "needs-review")
                          ]
                        }
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {match?.paymentDate ??
                          (confirmedAt
                            ? formatTimestampParts(confirmedAt)[0] || "—"
                            : "—")}
                      </td>
                      <td className="px-4 py-3">
                        {canMatch && (
                          <Button
                            size="sm"
                            variant="flat"
                            isDisabled={matchesUnavailable}
                            onPress={() => setMatchOrderId(order.orderId)}
                          >
                            {match ? "Edit match" : "Match payment"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : !isLoading ? (
        <p className="text-gray-600 dark:text-gray-400">
          {loadError ? "No payout records available." : "No seller orders yet."}
        </p>
      ) : null}
      {selectedOrder && (
        <SellerWalletMatchModal
          key={selectedOrder.orderId}
          productTitle={selectedOrder.productTitle || selectedOrder.orderId}
          initialMatch={matches.get(selectedOrder.orderId)}
          reportedAmountSats={
            selectedOrder.sellerPayout?.status === "reported"
              ? selectedOrder.sellerPayout.amountSats
              : undefined
          }
          onClose={() => setMatchOrderId(null)}
          onSave={(match) => {
            writeSellerWalletMatch(sellerPubkey, selectedOrder.orderId, match);
            setMatches((current) => {
              const next = new Map(current);
              if (match) next.set(selectedOrder.orderId, match);
              else next.delete(selectedOrder.orderId);
              return next;
            });
            setMatchOrderId(null);
          }}
        />
      )}
    </div>
  );
}

import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import {
  downloadSellerPayoutCsv,
  filterSellerPayoutRows,
  sellerPayoutStatusLabels,
  toSellerPayoutReportRow,
  type SellerPayoutFilters,
  type SellerPayoutOrder,
} from "@/utils/orders/seller-payout-report";
import {
  readSellerWalletMatch,
  sellerWalletMatchKey,
  writeSellerWalletMatch,
  type SellerWalletMatch,
} from "@/utils/orders/seller-wallet-matches";
import SellerWalletMatchModal from "./seller-wallet-match-modal";
import {
  readSellerCashuClaim,
  sellerCashuClaimKey,
} from "@/utils/orders/seller-cashu-claims";
import { storageEmitter } from "@/utils/storage-emitter";

const filterInputClass =
  "rounded-md border border-gray-300 bg-light-bg p-2 dark:border-gray-600 dark:bg-dark-bg";

function displayCalendarDate(date: string) {
  return date ? new Date(date + "T00:00:00").toLocaleDateString() : "—";
}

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
  orderMessagesIncomplete,
  onBack,
}: {
  orders: SellerPayoutOrder[];
  sellerPubkey: string;
  isLoading: boolean;
  loadError: string | null;
  orderMessagesIncomplete: boolean;
  onBack: () => void;
}) {
  const [matches, setMatches] = useState(new Map<string, SellerWalletMatch>());
  const [claims, setClaims] = useState(new Map<string, SellerWalletMatch>());
  const [matchOrderId, setMatchOrderId] = useState<string | null>(null);
  const [matchesUnavailable, setMatchesUnavailable] = useState(false);
  const [filters, setFilters] = useState<SellerPayoutFilters>({
    dateField: "orderDate",
    from: "",
    through: "",
    status: "all",
  });

  useEffect(() => {
    const orderIds = orders
      .filter(canMatchWalletPayment)
      .map((order) => order.orderId);
    const keys = new Set<string>(
      orderIds.flatMap((orderId) => [
        sellerWalletMatchKey(sellerPubkey, orderId),
        sellerCashuClaimKey(sellerPubkey, orderId),
      ])
    );

    function loadMatches() {
      const nextMatches = new Map<string, SellerWalletMatch>();
      const nextClaims = new Map<string, SellerWalletMatch>();
      try {
        for (const orderId of orderIds) {
          const claim = readSellerCashuClaim(sellerPubkey, orderId);
          if (claim) nextClaims.set(orderId, claim);
          const match = readSellerWalletMatch(sellerPubkey, orderId);
          if (match) nextMatches.set(orderId, match);
        }
        setMatches(nextMatches);
        setClaims(nextClaims);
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
    const unsubscribe = [...keys].map((key) =>
      storageEmitter.on(key, loadMatches)
    );
    window.addEventListener("storage", onStorage);
    return () => {
      unsubscribe.forEach((stop) => stop());
      window.removeEventListener("storage", onStorage);
    };
  }, [orders, sellerPubkey]);

  const selectedOrder = orders.find(
    (order) =>
      order.orderId === matchOrderId &&
      canMatchWalletPayment(order) &&
      !claims.has(order.orderId)
  );
  const matchableOrderIds = new Set(
    orders.filter(canMatchWalletPayment).map((order) => order.orderId)
  );
  const invalidRange = Boolean(
    filters.from && filters.through && filters.from > filters.through
  );
  const rows = invalidRange
    ? []
    : filterSellerPayoutRows(
        orders.map((order) =>
          toSellerPayoutReportRow(
            order,
            matchableOrderIds.has(order.orderId)
              ? matches.get(order.orderId)
              : undefined,
            matchableOrderIds.has(order.orderId)
              ? claims.get(order.orderId)
              : undefined
          )
        ),
        filters
      );
  const totals = rows.reduce(
    (total, row) => {
      if (row.status === "confirmed") total.confirmed += row.amountSats ?? 0;
      if (row.status === "matched") total.matched += row.amountSats ?? 0;
      if (row.status === "claimed") total.claimed += row.amountSats ?? 0;
      return total;
    },
    { confirmed: 0, matched: 0, claimed: 0 }
  );
  const incomplete = Boolean(
    loadError || orderMessagesIncomplete || matchesUnavailable
  );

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
      {orderMessagesIncomplete && (
        <p role="alert" className="mb-4 text-red-600 dark:text-red-400">
          Order messages could only be partially loaded. Payouts shown may be
          incomplete.
        </p>
      )}
      {matchesUnavailable && (
        <p role="alert" className="mb-4 text-red-600 dark:text-red-400">
          Wallet matches or claim receipts could not be read from this browser.
        </p>
      )}
      {isLoading && (
        <p role="status" className="mb-4 text-gray-600 dark:text-gray-400">
          Loading payout records…
        </p>
      )}
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm font-medium">
          Date field
          <select
            className={filterInputClass}
            value={filters.dateField}
            onChange={(event) =>
              setFilters({
                ...filters,
                dateField:
                  event.target.value === "payoutDate"
                    ? "payoutDate"
                    : "orderDate",
              })
            }
          >
            <option value="orderDate">Order date</option>
            <option value="payoutDate">Payout date</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">
          From
          <input
            className={filterInputClass}
            type="date"
            value={filters.from}
            onChange={(event) =>
              setFilters({ ...filters, from: event.target.value })
            }
          />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Through
          <input
            className={filterInputClass}
            type="date"
            value={filters.through}
            onChange={(event) =>
              setFilters({ ...filters, through: event.target.value })
            }
          />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Payout status
          <select
            className={filterInputClass}
            value={filters.status}
            onChange={(event) =>
              setFilters({
                ...filters,
                status: event.target.value as SellerPayoutFilters["status"],
              })
            }
          >
            <option value="all">All statuses</option>
            {Object.entries(sellerPayoutStatusLabels).map(([status, label]) => (
              <option key={status} value={status}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button
          color="primary"
          isDisabled={isLoading || rows.length === 0}
          onPress={() => downloadSellerPayoutCsv(rows, incomplete)}
        >
          {incomplete ? "Download partial CSV" : "Download CSV"}
        </Button>
      </div>
      {invalidRange && (
        <p role="alert" className="mb-4 text-red-600 dark:text-red-400">
          Choose an end date on or after the start date.
        </p>
      )}
      {rows.length > 0 ? (
        <>
          {!isLoading && (
            <div className="text-light-text dark:text-dark-text mb-1 flex flex-wrap gap-x-6 text-lg font-semibold">
              <p>{totals.confirmed.toLocaleString()} sats confirmed</p>
              {totals.matched > 0 && (
                <p>{totals.matched.toLocaleString()} sats matched by seller</p>
              )}
              {totals.claimed > 0 && (
                <p>{totals.claimed.toLocaleString()} sats claimed in wallet</p>
              )}
            </div>
          )}
          <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
            Reported amounts come from order messages. Check these against your
            wallet. Cashu wallet claims reflect credits recorded in this
            browser.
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
                {rows.map((row) => {
                  const canMatch =
                    matchableOrderIds.has(row.orderId) &&
                    row.status !== "claimed";
                  return (
                    <tr key={row.orderId}>
                      <th scope="row" className="px-4 py-3 font-medium">
                        {row.productTitle}
                        <span className="block text-xs font-normal break-all text-gray-600 dark:text-gray-400">
                          {row.orderId}
                        </span>
                      </th>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {displayCalendarDate(row.orderDate)}
                      </td>
                      <td className="px-4 py-3">{row.method}</td>
                      <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                        {row.amountSats !== undefined
                          ? `${row.amountSats.toLocaleString()} sats`
                          : "—"}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {sellerPayoutStatusLabels[row.status]}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {displayCalendarDate(row.payoutDate)}
                      </td>
                      <td className="px-4 py-3">
                        {canMatch && (
                          <Button
                            size="sm"
                            variant="flat"
                            isDisabled={matchesUnavailable}
                            onPress={() => setMatchOrderId(row.orderId)}
                          >
                            {row.status === "matched"
                              ? "Edit match"
                              : "Match payment"}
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
      ) : !isLoading && !invalidRange ? (
        <p className="text-gray-600 dark:text-gray-400">
          {orders.length > 0
            ? "No payouts match these filters."
            : incomplete
              ? "No payout records available."
              : "No seller orders yet."}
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

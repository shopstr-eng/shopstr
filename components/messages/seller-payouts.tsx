import { Button } from "@heroui/react";
import { formatTimestampParts } from "@/utils/date-display";
import type { SellerPayout } from "@/utils/orders/seller-payouts";

interface SellerPayoutOrder {
  orderId: string;
  orderCreatedAt: number;
  productTitle?: string;
  paymentMethod?: string;
  sellerPayout?: SellerPayout;
}

const statusLabels: Record<SellerPayout["status"], string> = {
  confirmed: "Confirmed",
  reported: "Reported",
  pending: "Pending",
  "needs-review": "Needs review",
  cancelled: "Cancelled",
};

export default function SellerPayouts({
  orders,
  isLoading,
  loadError,
  onBack,
}: {
  orders: SellerPayoutOrder[];
  isLoading: boolean;
  loadError: string | null;
  onBack: () => void;
}) {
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
      {isLoading && (
        <p role="status" className="mb-4 text-gray-600 dark:text-gray-400">
          Loading payout records…
        </p>
      )}
      {orders.length > 0 ? (
        <>
          {!isLoading && (
            <p className="text-light-text dark:text-dark-text mb-1 text-lg font-semibold">
              {confirmedSats.toLocaleString()} sats confirmed
            </p>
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
                    Confirmed on
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {orders.map((order) => {
                  const payout = order.sellerPayout;
                  const hasAmount =
                    payout?.status === "confirmed" ||
                    payout?.status === "reported";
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
                        {hasAmount
                          ? `${payout.amountSats.toLocaleString()} sats`
                          : "—"}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {statusLabels[payout?.status ?? "needs-review"]}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {confirmedAt
                          ? formatTimestampParts(confirmedAt)[0] || "—"
                          : "—"}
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
    </div>
  );
}

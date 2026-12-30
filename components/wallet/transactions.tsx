import { useMemo, useState } from "react";
import {
  ArrowDownTrayIcon,
  ArrowUpTrayIcon,
  BanknotesIcon,
  BoltIcon,
  ShoppingBagIcon,
} from "@heroicons/react/24/outline";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { useLocalStorageSubscription } from "@/utils/hooks/useLocalStorageSubscription";
import {
  Transaction,
  TRANSACTION_TYPES,
  TransactionType,
} from "@/utils/types/types";
import {
  buildTransactionsCsv,
  filterTransactions,
  formatTransactionDate,
  getTransactionTypeLabel,
  summarizeTransactions,
  TRANSACTION_TYPE_OPTIONS,
  TransactionTypeFilter,
} from "@/utils/wallet/transaction-helpers";

// add found proofs as nutsack deposit with different icon

const renderTransactionIcon = (type: TransactionType) => {
  switch (type) {
    case TRANSACTION_TYPES.RECEIVE:
      return <ArrowDownTrayIcon className="mr-2 h-5 w-5 text-green-500" />;
    case TRANSACTION_TYPES.SEND:
      return <ArrowUpTrayIcon className="mr-2 h-5 w-5 text-red-500" />;
    case TRANSACTION_TYPES.MINT:
      return <BanknotesIcon className="mr-2 h-5 w-5 text-green-500" />;
    case TRANSACTION_TYPES.LIGHTNING_PAY:
      return <BoltIcon className="mr-2 h-5 w-5 text-red-500" />;
    case TRANSACTION_TYPES.PURCHASE:
      return (
        <ShoppingBagIcon className="text-shopstr-purple-light dark:text-shopstr-yellow-light mr-2 h-5 w-5" />
      );
    default:
      return null;
  }
};

const Transactions = () => {
  const history = useLocalStorageSubscription<Transaction[]>(
    STORAGE_KEYS.HISTORY,
    () => storage.getJson<Transaction[]>(STORAGE_KEYS.HISTORY, []),
    []
  );

  const [typeFilter, setTypeFilter] = useState<TransactionTypeFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const filteredHistory = useMemo(
    () => filterTransactions(history, { typeFilter, query: searchQuery }),
    [history, typeFilter, searchQuery]
  );

  const summary = useMemo(
    () => summarizeTransactions(filteredHistory),
    [filteredHistory]
  );

  const hasActiveFilters = typeFilter !== "all" || searchQuery.trim() !== "";

  const handleClearFilters = () => {
    setTypeFilter("all");
    setSearchQuery("");
  };

  const handleExportCsv = () => {
    if (filteredHistory.length === 0) return;
    const csv = buildTransactionsCsv(filteredHistory);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const dateStamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.setAttribute(
      "download",
      `shopstr-wallet-transactions-${dateStamp}.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mt-4 w-full space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Filter transactions by type"
        >
          <button
            type="button"
            aria-pressed={typeFilter === "all"}
            onClick={() => setTypeFilter("all")}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              typeFilter === "all"
                ? "bg-shopstr-purple dark:bg-shopstr-yellow text-white dark:text-black"
                : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600"
            }`}
          >
            All
          </button>
          {TRANSACTION_TYPE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={typeFilter === option.value}
              onClick={() => setTypeFilter(option.value)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                typeFilter === option.value
                  ? "bg-shopstr-purple dark:bg-shopstr-yellow text-white dark:text-black"
                  : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search amount, type, or date..."
            aria-label="Search transactions"
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs text-gray-800 focus:outline-none dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
          />
          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleClearFilters}
              className="rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
            >
              Clear Filters
            </button>
          )}
          <button
            type="button"
            disabled={filteredHistory.length === 0}
            onClick={handleExportCsv}
            className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-gray-600 dark:hover:bg-gray-500"
          >
            Export CSV
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-gray-50 px-4 py-2 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">
        <span>
          Showing {summary.count}{" "}
          {summary.count === 1 ? "transaction" : "transactions"}
          {hasActiveFilters ? ` of ${history.length}` : ""}
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <span>In: {summary.totalInflow} sats</span>
          <span>Out: {summary.totalOutflow} sats</span>
          <span className="font-semibold">
            Net: {summary.netSats >= 0 ? "+" : ""}
            {summary.netSats} sats
          </span>
        </div>
      </div>

      <div className="relative overflow-x-auto rounded-lg shadow-md">
        <div className="max-h-[50vh]">
          <table className="w-full min-w-[50vw] text-left text-sm text-gray-500 dark:text-gray-400">
            <thead className="bg-gray-50 text-xs text-gray-700 uppercase dark:bg-gray-700 dark:text-gray-400">
              <tr>
                <th scope="col" className="px-6 py-3">
                  Type
                </th>
                <th scope="col" className="px-6 py-3">
                  Amount
                </th>
                <th scope="col" className="px-6 py-3">
                  Date
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredHistory.map((transaction: Transaction, index) => (
                <tr
                  key={`${transaction.type}-${transaction.date}-${transaction.amount}-${index}`}
                  className="border-b bg-white dark:border-gray-700 dark:bg-gray-800"
                >
                  <td className="flex items-center px-6 py-4">
                    {renderTransactionIcon(transaction.type)}
                    <span>{getTransactionTypeLabel(transaction.type)}</span>
                  </td>
                  <td className="px-6 py-4">{transaction.amount} sats</td>
                  <td className="px-6 py-4">
                    {formatTransactionDate(transaction.date)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {history.length === 0 ? (
            <p className="bg-white px-6 py-6 text-center text-sm text-gray-500 dark:bg-gray-800 dark:text-gray-400">
              No transactions yet.
            </p>
          ) : filteredHistory.length === 0 ? (
            <p className="bg-white px-6 py-6 text-center text-sm text-gray-500 dark:bg-gray-800 dark:text-gray-400">
              No transactions match your filter.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default Transactions;

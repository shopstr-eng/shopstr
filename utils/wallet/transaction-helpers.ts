import { escapeCsvCell } from "@/utils/orders/order-dashboard-helpers";
import {
  Transaction,
  TRANSACTION_TYPES,
  TransactionType,
} from "@/utils/types/types";

export type TransactionTypeFilter = TransactionType | "all";

export const TRANSACTION_TYPE_OPTIONS: Array<{
  value: TransactionType;
  label: string;
}> = [
  { value: TRANSACTION_TYPES.RECEIVE, label: "Receive" },
  { value: TRANSACTION_TYPES.SEND, label: "Send" },
  { value: TRANSACTION_TYPES.MINT, label: "Mint" },
  { value: TRANSACTION_TYPES.LIGHTNING_PAY, label: "Lightning Pay" },
  { value: TRANSACTION_TYPES.PURCHASE, label: "Purchase" },
];

const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
  [TRANSACTION_TYPES.RECEIVE]: "Receive",
  [TRANSACTION_TYPES.SEND]: "Send",
  [TRANSACTION_TYPES.MINT]: "Mint",
  [TRANSACTION_TYPES.LIGHTNING_PAY]: "Lightning Pay",
  [TRANSACTION_TYPES.PURCHASE]: "Purchase",
};

export function getTransactionTypeLabel(type: TransactionType): string {
  return TRANSACTION_TYPE_LABELS[type] ?? "Unknown";
}

export function formatTransactionDate(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  };
  return `${date.toLocaleDateString("en-US", options)}`;
}

export function filterTransactions(
  transactions: readonly Transaction[],
  {
    typeFilter = "all",
    query = "",
  }: { typeFilter?: TransactionTypeFilter; query?: string } = {}
): Transaction[] {
  const normalizedQuery = query.trim().toLowerCase();

  return transactions.filter((transaction) => {
    if (typeFilter !== "all" && transaction.type !== typeFilter) {
      return false;
    }

    if (!normalizedQuery) {
      return true;
    }

    const label = getTransactionTypeLabel(transaction.type).toLowerCase();
    const amountText = `${transaction.amount} sats`.toLowerCase();
    const formattedDate = formatTransactionDate(transaction.date).toLowerCase();

    return (
      label.includes(normalizedQuery) ||
      amountText.includes(normalizedQuery) ||
      formattedDate.includes(normalizedQuery)
    );
  });
}

export interface TransactionSummary {
  count: number;
  totalInflow: number;
  totalOutflow: number;
  netSats: number;
}

export function summarizeTransactions(
  transactions: readonly Transaction[]
): TransactionSummary {
  let totalInflow = 0;
  let totalOutflow = 0;

  for (const transaction of transactions) {
    if (
      transaction.type === TRANSACTION_TYPES.RECEIVE ||
      transaction.type === TRANSACTION_TYPES.MINT
    ) {
      totalInflow += transaction.amount;
    } else {
      totalOutflow += transaction.amount;
    }
  }

  return {
    count: transactions.length,
    totalInflow,
    totalOutflow,
    netSats: totalInflow - totalOutflow,
  };
}

export function buildTransactionsCsv(
  transactions: readonly Transaction[]
): string {
  const headers = ["Type", "Amount (sats)", "Date", "Unix Timestamp"];
  const rows = transactions.map((transaction) =>
    [
      getTransactionTypeLabel(transaction.type),
      transaction.amount,
      formatTransactionDate(transaction.date),
      transaction.date,
    ]
      .map(escapeCsvCell)
      .join(",")
  );

  return [headers.map(escapeCsvCell).join(","), ...rows].join("\r\n");
}

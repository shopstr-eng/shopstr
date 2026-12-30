import { TRANSACTION_TYPES, Transaction } from "@/utils/types/types";
import {
  buildTransactionsCsv,
  filterTransactions,
  formatTransactionDate,
  summarizeTransactions,
} from "../transaction-helpers";

const sampleHistory: Transaction[] = [
  { type: TRANSACTION_TYPES.RECEIVE, amount: 1500, date: 1721915400 },
  { type: TRANSACTION_TYPES.MINT, amount: 500, date: 1721915450 },
  { type: TRANSACTION_TYPES.LIGHTNING_PAY, amount: 700, date: 1721915500 },
  { type: TRANSACTION_TYPES.PURCHASE, amount: 300, date: 1721915600 },
];

describe("wallet transaction helpers", () => {
  it("filters by transaction type and query", () => {
    expect(
      filterTransactions(sampleHistory, {
        typeFilter: TRANSACTION_TYPES.LIGHTNING_PAY,
      })
    ).toEqual([sampleHistory[2]]);

    expect(filterTransactions(sampleHistory, { query: "1500" })).toEqual([
      sampleHistory[0],
    ]);

    expect(filterTransactions(sampleHistory, { query: "purchase" })).toEqual([
      sampleHistory[3],
    ]);

    const formatted = formatTransactionDate(sampleHistory[1]!.date);
    expect(filterTransactions(sampleHistory, { query: formatted })).toEqual([
      sampleHistory[1],
    ]);
  });

  it("summarizes inflows, outflows, count, and net sats", () => {
    expect(summarizeTransactions(sampleHistory)).toEqual({
      count: 4,
      totalInflow: 2000,
      totalOutflow: 1000,
      netSats: 1000,
    });
  });

  it("serializes transactions to formula-safe CSV", () => {
    const csv = buildTransactionsCsv(sampleHistory);
    const lines = csv.split("\r\n");

    expect(lines[0]).toBe("Type,Amount (sats),Date,Unix Timestamp");
    expect(lines[1]).toContain("Receive,1500,");
    expect(lines[1]).toContain(",1721915400");
    expect(lines).toHaveLength(5);
  });
});

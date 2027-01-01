/** @jest-environment node */
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import {
  HODL_CONFIRM_EVENT_KIND,
  HODL_RELEASE_EVENT_KIND,
} from "@/utils/nostr/hodl-escrow-records";

const getHodlEscrowOrderPartiesMock = jest.fn();
const getHodlEscrowSettlementSecretMock = jest.fn();
const markHodlEscrowOrderSettledMock = jest.fn();
const markHodlEscrowOrderCancelledMock = jest.fn();
const getHodlEscrowOrderDisputeContextMock = jest.fn();
const settleInvoiceMock = jest.fn();
const cancelInvoiceMock = jest.fn();
const fetchWithRelayStatusMock = jest.fn();
const nostrCloseMock = jest.fn();

jest.mock("@/utils/db/db-service", () => {
  class DatabaseUnavailableError extends Error {
    constructor(message = "Database unavailable") {
      super(message);
      this.name = "DatabaseUnavailableError";
    }
  }
  return {
    DatabaseUnavailableError,
    getHodlEscrowOrderParties: (...args: unknown[]) =>
      getHodlEscrowOrderPartiesMock(...args),
    getHodlEscrowSettlementSecret: (...args: unknown[]) =>
      getHodlEscrowSettlementSecretMock(...args),
    markHodlEscrowOrderSettled: (...args: unknown[]) =>
      markHodlEscrowOrderSettledMock(...args),
    markHodlEscrowOrderCancelled: (...args: unknown[]) =>
      markHodlEscrowOrderCancelledMock(...args),
    getHodlEscrowOrderDisputeContext: (...args: unknown[]) =>
      getHodlEscrowOrderDisputeContextMock(...args),
  };
});

jest.mock("@/utils/db/hodl-payout-store", () => ({
  withHodlPayout: jest.fn().mockResolvedValue(undefined),
  listOwedHodlPayouts: jest.fn().mockResolvedValue([]),
}));

jest.mock("@/utils/lightning/hodl-invoice-provider-registry", () => ({
  ...jest.requireActual("@/utils/lightning/hodl-invoice-provider-registry"),
  getHodlInvoiceProvider: () => ({
    settleInvoice: settleInvoiceMock,
    cancelInvoice: cancelInvoiceMock,
  }),
}));

jest.mock("@/utils/nostr/nostr-manager", () => ({
  NostrManager: jest.fn().mockImplementation(() => ({
    fetchWithRelayStatus: fetchWithRelayStatusMock,
    close: nostrCloseMock,
  })),
}));

import { reconcileHodlDecisions } from "../hodl-recovery";

const PAYMENT_HASH = "ab".repeat(32);
const PREIMAGE = "cd".repeat(32);

describe("reconcileHodlDecisions end-to-end ruling & settlement path", () => {
  let buyerSk: Uint8Array;
  let buyerPubkey: string;
  let sellerPubkey: string;
  let arbiterPubkey: string;
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    buyerSk = generateSecretKey();
    buyerPubkey = getPublicKey(buyerSk);
    sellerPubkey = getPublicKey(generateSecretKey());
    arbiterPubkey = getPublicKey(generateSecretKey());

    getHodlEscrowOrderPartiesMock.mockResolvedValue({
      paymentHash: PAYMENT_HASH,
      buyerNostrPubkey: buyerPubkey,
      sellerNostrPubkey: sellerPubkey,
      arbiterNostrPubkey: arbiterPubkey,
    });
    getHodlEscrowSettlementSecretMock.mockResolvedValue(PREIMAGE);
    markHodlEscrowOrderSettledMock.mockResolvedValue("settled");
    settleInvoiceMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it("does not settle when 3/5 relays answer with [] for arbiter rulings, even if a buyer confirmation exists", async () => {
    const confirmEvent = finalizeEvent(
      {
        kind: HODL_CONFIRM_EVENT_KIND,
        tags: [["d", PAYMENT_HASH]],
        content: "",
        created_at: Math.floor(Date.now() / 1000),
      },
      buyerSk
    );

    fetchWithRelayStatusMock.mockImplementation(
      async ([filter]: [{ kinds: number[] }]) => {
        if (filter.kinds.includes(HODL_RELEASE_EVENT_KIND)) {
          return {
            events: [],
            complete: false,
            respondedRelays: 3,
            totalRelays: 5,
          };
        }
        return {
          events: [confirmEvent],
          complete: true,
          respondedRelays: 5,
          totalRelays: 5,
        };
      }
    );

    await reconcileHodlDecisions([
      { paymentHash: PAYMENT_HASH, ok: true, status: "accepted" },
    ]);

    expect(fetchWithRelayStatusMock).toHaveBeenCalledTimes(1);
    expect(fetchWithRelayStatusMock.mock.calls[0]?.[0]?.[0]?.kinds).toEqual([
      HODL_RELEASE_EVENT_KIND,
    ]);
    expect(settleInvoiceMock).not.toHaveBeenCalled();
    expect(markHodlEscrowOrderSettledMock).not.toHaveBeenCalled();
  });

  it("still settles a buyer confirmation when all relays complete with [] for arbiter rulings", async () => {
    const confirmEvent = finalizeEvent(
      {
        kind: HODL_CONFIRM_EVENT_KIND,
        tags: [["d", PAYMENT_HASH]],
        content: "",
        created_at: Math.floor(Date.now() / 1000),
      },
      buyerSk
    );

    fetchWithRelayStatusMock.mockImplementation(
      async ([filter]: [{ kinds: number[] }]) => {
        if (filter.kinds.includes(HODL_RELEASE_EVENT_KIND)) {
          return {
            events: [],
            complete: true,
            respondedRelays: 5,
            totalRelays: 5,
          };
        }
        return {
          events: [confirmEvent],
          complete: true,
          respondedRelays: 5,
          totalRelays: 5,
        };
      }
    );

    await reconcileHodlDecisions([
      { paymentHash: PAYMENT_HASH, ok: true, status: "accepted" },
    ]);

    expect(fetchWithRelayStatusMock).toHaveBeenCalledTimes(2);
    expect(settleInvoiceMock).toHaveBeenCalledTimes(1);
    expect(settleInvoiceMock).toHaveBeenCalledWith(PREIMAGE);
    expect(markHodlEscrowOrderSettledMock).toHaveBeenCalledWith(PAYMENT_HASH);
  });
});

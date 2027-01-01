import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { getSatoshiValue } from "@getalby/lightning-tools";
import { Line } from "react-chartjs-2";
import { finalizeEvent, getPublicKey, nip19, nip44 } from "nostr-tools";
import OrdersDashboard from "../orders-dashboard";
import {
  ChatsContext,
  ProductContext,
  ReviewsContext,
} from "@/utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import type { NostrEvent, NostrMessageEvent } from "@/utils/types/types";
import type { StoredHodlOrder } from "@/utils/db/hodl-order-store";
import { fetchGiftWrappedChatsAndMessages } from "@/utils/nostr/fetch-service";
import { constructGiftWrappedEvent } from "@/utils/nostr/gift-wrap";
import {
  buildEcashPaymentMessage,
  buildLightningPaymentMessage,
  buildPaymentEventOptions,
} from "@/utils/payments/checkout-messages";
import { generateKeys } from "@/utils/nostr/key-utilities";
import { unwrapGiftWrap } from "@/utils/nostr/unwrap-gift-wrap";
import type { NostrManager } from "@/utils/nostr/nostr-manager";
import type { NostrSigner } from "@/utils/nostr/signers/nostr-signer";
import {
  sellerCashuClaimKey,
  writeSellerCashuClaim,
} from "@/utils/orders/seller-cashu-claims";
import {
  buildSellerPayoutCsv,
  downloadSellerPayoutCsv,
} from "@/utils/orders/seller-payout-report";
import {
  readSellerWalletMatch,
  writeSellerWalletMatch,
} from "@/utils/orders/seller-wallet-matches";
import {
  MAX_ORDER_IDS_PER_REQUEST,
  parseOrderIdList,
} from "@/utils/orders/order-id-list";

const fetchOrderParticipantsMock = jest.fn();

jest.mock("@/utils/orders/seller-payout-report", () => ({
  ...jest.requireActual("@/utils/orders/seller-payout-report"),
  downloadSellerPayoutCsv: jest.fn(),
}));

jest.mock("@/utils/db/order-participants-client", () => ({
  fetchOrderParticipants: (...args: unknown[]) =>
    fetchOrderParticipantsMock(...args),
}));

jest.mock("@/utils/nostr/nip98-auth", () => ({
  createNip98AuthorizationHeader: jest.fn(async () => "Nostr auth"),
}));

const publishReviewEventMock = jest.fn();
const deleteEventMock = jest.fn();

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  ...jest.requireActual("@/utils/nostr/nostr-helper-functions"),
  publishReviewEvent: (...args: unknown[]) => publishReviewEventMock(...args),
  deleteEvent: (...args: unknown[]) => deleteEventMock(...args),
}));

jest.mock("@/utils/nostr/key-utilities", () => ({
  generateKeys: jest.fn(async () => ({ nsec: "nsec", npub: "npub" })),
}));

jest.mock("@/utils/cashu/p2pk-escrow-records", () => ({
  getStoredBuyerP2pkEscrowRecords: jest.fn(async () => []),
}));

jest.mock("@getalby/lightning-tools", () => ({
  getSatoshiValue: jest.fn(async () => 0),
}));

jest.mock("react-chartjs-2", () => ({ Line: jest.fn(() => null) }));

jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: ({ pubkey }: { pubkey: string }) => (
    <span>{pubkey}</span>
  ),
}));
jest.mock(
  "@/components/utility-components/claim-button",
  () =>
    ({ recordSellerPayout }: { recordSellerPayout?: boolean }) =>
      recordSellerPayout ? <span data-testid="seller-cashu-claim" /> : null
);
jest.mock(
  "@/components/display-product-modal",
  () =>
    ({
      productData,
      showModal,
      handleDelete,
    }: {
      productData: { id: string; title: string };
      showModal: boolean;
      handleDelete: (productId: string) => void;
    }) =>
      showModal ? (
        <div role="dialog">
          {productData.title}
          <button onClick={() => handleDelete(productData.id)}>
            Delete Listing
          </button>
        </div>
      ) : null
);

const buyerKey = new Uint8Array(32).fill(1);
const sellerKey = new Uint8Array(32).fill(2);
const ALICE = getPublicKey(buyerKey);
const BOB = getPublicKey(sellerKey);
const MALLORY = "c".repeat(64); // attacker
const ORDER_ID = "7f0c1a52-3d4e-4b6f-8a9b-0c1d2e3f4a5b";
const PRODUCT_ADDRESS = `30402:${BOB}:listing-1`;

const trustedOrder = {
  [ORDER_ID]: {
    buyerPubkey: ALICE,
    sellerPubkey: BOB,
    source: "order_participants",
  },
};

let messageCounter = 0;

function orderMessage(
  sender: string,
  options: {
    subject?: string;
    status?: string;
    buyerTag?: string;
    createdAt?: number;
    wrappedEventId?: string;
    orderId?: string;
    productAddress?: string;
  } = {}
): NostrMessageEvent {
  messageCounter += 1;
  const tags: string[][] = [
    ["subject", options.subject ?? "order-info"],
    ["order", options.orderId ?? ORDER_ID],
    ["b", options.buyerTag ?? ALICE],
    ["item", options.productAddress ?? PRODUCT_ADDRESS],
  ];
  if (options.status) tags.push(["status", options.status]);
  return {
    id: messageCounter.toString(16).padStart(64, "0"),
    wrappedEventId: options.wrappedEventId,
    pubkey: sender,
    created_at: options.createdAt ?? 1_700_000_000 + messageCounter,
    kind: 14,
    tags,
    content: "",
    sig: "",
    read: true,
  };
}

const fetchMock = jest.fn();

function updateStatusCalls() {
  return fetchMock.mock.calls
    .filter(([url]) => url === "/api/db/update-order-status")
    .map(([, init]) => JSON.parse(init.body));
}

function renderDashboard(
  viewer: string,
  messages: NostrMessageEvent[],
  {
    productReviewsData = new Map(),
    productEvents = [],
    sellerOnly = false,
    orderMessagesIncomplete = false,
    signer = { getPubKey: async () => viewer, sign: jest.fn() },
    nostr = {},
    addNewlyCreatedMessageEvent = jest.fn(),
    removeDeletedProductEvent = jest.fn(),
  }: {
    productReviewsData?: Map<string, Map<string, Map<string, string[][]>>>;
    productEvents?: NostrEvent[];
    sellerOnly?: boolean;
    orderMessagesIncomplete?: boolean;
    signer?: Partial<NostrSigner>;
    nostr?: Partial<NostrManager>;
    addNewlyCreatedMessageEvent?: jest.Mock;
    removeDeletedProductEvent?: jest.Mock;
  } = {}
) {
  const chatsMap = new Map<string, NostrMessageEvent[]>([["chat", messages]]);
  return render(
    <SignerContext.Provider
      value={
        {
          signer,
          pubkey: viewer,
          npub: "npub",
          isLoggedIn: true,
        } as any
      }
    >
      <NostrContext.Provider value={{ nostr } as any}>
        <ReviewsContext.Provider
          value={
            {
              merchantReviewsData: new Map(),
              productReviewsData,
              updateMerchantReviewsData: jest.fn(),
              updateProductReviewsData: jest.fn(),
            } as any
          }
        >
          <ProductContext.Provider
            value={{ productEvents, removeDeletedProductEvent } as any}
          >
            <ChatsContext.Provider
              value={
                {
                  chatsMap,
                  isLoading: false,
                  orderMessagesIncomplete,
                  addNewlyCreatedMessageEvent,
                  markAllMessagesAsRead: jest.fn(),
                  newOrderIds: new Set(),
                } as any
              }
            >
              <OrdersDashboard sellerOnly={sellerOnly} />
            </ChatsContext.Provider>
          </ProductContext.Provider>
        </ReviewsContext.Provider>
      </NostrContext.Provider>
    </SignerContext.Provider>
  );
}

async function expectStatus(status: string) {
  await waitFor(() => {
    expect(fetchOrderParticipantsMock).toHaveBeenCalled();
    expect(screen.getByText(status)).toBeInTheDocument();
  });
  // Let the participant-driven re-render and any persist calls settle.
  await waitFor(() => expect(screen.getByText(status)).toBeInTheDocument());
}

describe("OrdersDashboard listing previews", () => {
  function listing(
    identifier: string,
    title: string,
    createdAt: number
  ): NostrEvent {
    return finalizeEvent(
      {
        kind: 30402,
        created_at: createdAt,
        tags: [
          ["d", identifier],
          ["title", title],
          ["price", "500", "sats"],
        ],
        content: "",
      },
      sellerKey
    );
  }

  beforeEach(() => {
    fetchOrderParticipantsMock.mockResolvedValue(trustedOrder);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ orders: [], statuses: {} }),
    });
    global.fetch = fetchMock;
  });

  it.each([false, true])(
    "opens the exact listing regardless of catalog order (reversed: %s)",
    async (reverse) => {
      const productEvents = [
        listing("coffee", "Coffee", 1),
        listing("coffee:dark", "Old Dark Roast", 2),
        listing("coffee:dark", "Dark Roast", 3),
      ];
      if (reverse) productEvents.reverse();
      renderDashboard(
        ALICE,
        [
          orderMessage(ALICE, {
            subject: "order-receipt",
            productAddress: `30402:${BOB}:coffee:dark`,
          }),
        ],
        { productEvents }
      );

      await userEvent.click(
        await screen.findByRole("button", { name: "Dark Roast x 1" })
      );
      expect(await screen.findByRole("dialog")).toHaveTextContent("Dark Roast");
    }
  );

  it("shows the fallback without a product button when the exact listing is missing", async () => {
    renderDashboard(
      ALICE,
      [
        orderMessage(ALICE, {
          subject: "order-receipt",
          productAddress: `30402:${BOB}:coffee-dark`,
        }),
      ],
      { productEvents: [listing("coffee", "Coffee", 1)] }
    );

    expect(
      await screen.findByRole("cell", { name: "Unknown Product x 1" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Coffee|Unknown Product/ })
    ).not.toBeInTheDocument();
  });

  async function deleteCoffee() {
    const coffee = listing("coffee", "Coffee", 1);
    const removeDeletedProductEvent = jest.fn();
    renderDashboard(
      BOB,
      [orderMessage(ALICE, { productAddress: `30402:${BOB}:coffee` })],
      { productEvents: [coffee], sellerOnly: true, removeDeletedProductEvent }
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Coffee x 1" })
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Delete Listing" })
    );
    expect(deleteEventMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      [coffee.id],
      30402,
      [`30402:${BOB}:coffee`]
    );
    return { coffee, removeDeletedProductEvent };
  }

  it("deletes a listing by event id and address", async () => {
    deleteEventMock.mockResolvedValueOnce(undefined);
    const { coffee, removeDeletedProductEvent } = await deleteCoffee();
    expect(removeDeletedProductEvent).toHaveBeenCalledWith(coffee.id);
  });

  it("keeps the listing when the deletion fails", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation();
    deleteEventMock.mockRejectedValueOnce(new Error("No relay accepted"));
    const { removeDeletedProductEvent } = await deleteCoffee();
    expect(removeDeletedProductEvent).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

describe("OrdersDashboard status trust", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    messageCounter = 0;
    fetchOrderParticipantsMock.mockResolvedValue(trustedOrder);
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url === "/api/db/get-order-statuses" ? { statuses: {} } : {},
    }));
    global.fetch = fetchMock as any;
  });

  it("ignores a third party's forged cancellation", async () => {
    renderDashboard(BOB, [
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(MALLORY, { status: "canceled", buyerTag: MALLORY }),
    ]);

    await expectStatus("pending");
    expect(screen.queryByText("canceled")).not.toBeInTheDocument();
    expect(updateStatusCalls()).not.toContainEqual(
      expect.objectContaining({ status: "canceled" })
    );
  });

  it("ignores a competing, backdated order message naming another buyer", async () => {
    renderDashboard(BOB, [
      orderMessage(MALLORY, {
        subject: "order-payment",
        buyerTag: MALLORY,
        createdAt: 1,
      }),
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(MALLORY, {
        status: "canceled",
        buyerTag: MALLORY,
        createdAt: 2,
      }),
    ]);

    await expectStatus("pending");
    expect(screen.queryByText("canceled")).not.toBeInTheDocument();
    expect(fetchOrderParticipantsMock).toHaveBeenCalledWith(expect.anything(), [
      ORDER_ID,
    ]);
  });

  it("applies and persists the buyer's genuine cancellation", async () => {
    renderDashboard(ALICE, [
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(ALICE, { status: "canceled" }),
    ]);

    await expectStatus("canceled");
    await waitFor(() =>
      expect(updateStatusCalls()).toContainEqual(
        expect.objectContaining({ orderId: ORDER_ID, status: "canceled" })
      )
    );
  });

  it("shows but does not persist a cancellation the viewer cannot set", async () => {
    renderDashboard(BOB, [
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(ALICE, { status: "canceled" }),
    ]);

    await expectStatus("canceled");
    expect(updateStatusCalls()).toEqual([]);
  });

  it("ignores the buyer marking their own order shipped", async () => {
    renderDashboard(BOB, [
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(ALICE, { status: "shipped" }),
    ]);

    await expectStatus("pending");
    expect(screen.queryByText("shipped")).not.toBeInTheDocument();
  });

  it("ignores the seller canceling the order", async () => {
    renderDashboard(ALICE, [
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(BOB, { status: "canceled" }),
    ]);

    await expectStatus("pending");
    expect(updateStatusCalls()).not.toContainEqual(
      expect.objectContaining({ status: "canceled" })
    );
  });

  it("applies and persists the seller's shipping update", async () => {
    renderDashboard(BOB, [
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(BOB, { subject: "shipping-info", status: "shipped" }),
    ]);

    await expectStatus("shipped");
    await waitFor(() =>
      expect(updateStatusCalls()).toContainEqual(
        expect.objectContaining({ orderId: ORDER_ID, status: "shipped" })
      )
    );
  });

  describe("saved statuses", () => {
    // Answers like the endpoint: the real id validation, and no NUL
    // characters, which the database rejects.
    function mockStatusEndpoint(saved: Record<string, string>) {
      fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
        if (url !== "/api/db/get-order-statuses") {
          return { ok: true, status: 200, json: async () => ({}) };
        }

        const parsed = parseOrderIdList(JSON.parse(String(init.body)).orderIds);
        if (!parsed.ok || parsed.orderIds.some((id) => id.includes("\0"))) {
          const status = parsed.ok ? 500 : parsed.status;
          return { ok: false, status, json: async () => ({}) };
        }

        const statuses = Object.fromEntries(
          parsed.orderIds.flatMap((id) => (saved[id] ? [[id, saved[id]]] : []))
        );
        return { ok: true, status: 200, json: async () => ({ statuses }) };
      });
    }

    function requestedIds(): string[][] {
      return fetchMock.mock.calls
        .filter(([url]) => url === "/api/db/get-order-statuses")
        .map(([, init]) => JSON.parse(init.body).orderIds);
    }

    // A receipt as checkout sends it, with the tags that form a grouping key.
    function receipt(address: string): NostrMessageEvent {
      const message = orderMessage(ALICE, { subject: "order-receipt" });
      message.tags.push(["amount", "2100"], ["address", address]);
      return message;
    }

    it.each([
      ["a short", "1 Main St"],
      ["a long", "Jane Doe, 1 Main Street, Springfield, IL, 62701, US"],
    ])("shows them for an order with %s address", async (_, address) => {
      mockStatusEndpoint({ [ORDER_ID]: "shipped" });
      const message = receipt(address);
      renderDashboard(BOB, [message]);

      expect(await screen.findByText("shipped")).toBeInTheDocument();
      expect(requestedIds()[0]).toEqual([ORDER_ID, message.id]);
    });

    it("asks in batches the endpoint accepts", async () => {
      mockStatusEndpoint({ [ORDER_ID]: "shipped" });
      const messages = Array.from({ length: MAX_ORDER_IDS_PER_REQUEST }, () =>
        receipt("1 Main St")
      );
      renderDashboard(BOB, messages);

      expect(await screen.findByText("shipped")).toBeInTheDocument();
      // The order id and one id per message.
      const batches = requestedIds().slice(0, 2);
      expect(batches.map((ids) => ids.length)).toEqual([
        MAX_ORDER_IDS_PER_REQUEST,
        1,
      ]);
      expect(new Set(batches.flat()).size).toBe(MAX_ORDER_IDS_PER_REQUEST + 1);
    });
  });

  it("ignores status changes when participants are unresolved", async () => {
    fetchOrderParticipantsMock.mockResolvedValue({});
    renderDashboard(BOB, [
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(BOB, { subject: "shipping-info", status: "shipped" }),
    ]);

    await expectStatus("pending");
    expect(screen.queryByText("shipped")).not.toBeInTheDocument();
    expect(updateStatusCalls()).toEqual([]);
  });

  it("carries the outer wrap ID (wrappedEventId) in the update-order-status request body", async () => {
    const wrapId = "wrap_1059_event_id_abc123";
    renderDashboard(ALICE, [
      orderMessage(ALICE, { subject: "order-payment" }),
      orderMessage(ALICE, { status: "canceled", wrappedEventId: wrapId }),
    ]);

    await expectStatus("canceled");
    await waitFor(() =>
      expect(updateStatusCalls()).toContainEqual({
        orderId: ORDER_ID,
        status: "canceled",
        messageId: wrapId,
      })
    );
  });

  it("falls back to messageEvent.id in the update-order-status request body when wrappedEventId is absent", async () => {
    const paymentMsg = orderMessage(ALICE, {
      subject: "order-payment",
      createdAt: 1_700_000_000,
    });
    const cancelMsg = orderMessage(ALICE, {
      status: "canceled",
      createdAt: 1_700_000_100,
    });
    renderDashboard(ALICE, [paymentMsg, cancelMsg]);

    await expectStatus("canceled");
    await waitFor(() =>
      expect(updateStatusCalls()).toContainEqual({
        orderId: ORDER_ID,
        status: "canceled",
        messageId: cancelMsg.id,
      })
    );
  });
});

describe("OrdersDashboard buyer requests", () => {
  const receipt = () => orderMessage(ALICE, { subject: "order-receipt" });
  const accepted = [{ status: "fulfilled", value: "accepted" }];

  function signerFor(key: Uint8Array): NostrSigner {
    const pubkey = getPublicKey(key);
    return {
      connect: async () => pubkey,
      getPubKey: async () => pubkey,
      sign: async (event) => finalizeEvent(event, key),
      encrypt: async (recipient, message) =>
        nip44.encrypt(message, nip44.getConversationKey(key, recipient)),
      decrypt: async (sender, ciphertext) =>
        nip44.decrypt(ciphertext, nip44.getConversationKey(key, sender)),
      close: async () => {},
      toJSON: () => ({}),
    };
  }

  async function loadInbox(wrap: NostrEvent, signer: NostrSigner) {
    const nostr = {
      fetch: jest.fn().mockResolvedValue([wrap]),
      fetchWithStatus: jest.fn().mockResolvedValue({
        events: [wrap],
        complete: true,
      }),
    };
    const editChatContext = jest.fn();
    await fetchGiftWrappedChatsAndMessages(
      nostr as unknown as NostrManager,
      signer,
      ["wss://relay.example"],
      editChatContext,
      await signer.getPubKey()
    );
    const inbox = editChatContext.mock.calls[0]?.[0] as Map<
      string,
      NostrMessageEvent[]
    >;
    return Array.from(inbox.values()).flat();
  }

  function request(
    sender: string,
    content: string,
    options: {
      seller?: string;
      type?: string;
      orderId?: string;
      createdAt?: number;
    } = {}
  ): NostrMessageEvent {
    const message = orderMessage(sender, {
      subject: "return-request",
      status: options.type ?? "refund",
      orderId: options.orderId,
      createdAt: options.createdAt,
    });
    return {
      ...message,
      content,
      tags: [...message.tags, ["p", options.seller ?? BOB]],
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    fetchOrderParticipantsMock.mockResolvedValue(trustedOrder);
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.startsWith("/api/db/fetch-messages")
          ? []
          : { orders: [], statuses: {} },
    }));
    global.fetch = fetchMock as typeof fetch;
  });

  it.each(["Return", "Refund", "Exchange"])(
    "sends a %s request and reloads it for both parties",
    async (type) => {
      const signer = signerFor(buyerKey);
      const publish = jest.fn().mockResolvedValue(accepted);
      const buyer = renderDashboard(ALICE, [receipt()], {
        signer,
        nostr: { publish },
      });
      await userEvent.click(
        await screen.findByRole("button", { name: "Request Return" })
      );
      await userEvent.click(screen.getByRole("button", { name: type }));
      const message = screen.getByRole("textbox", {
        name: "Message to Seller",
      });
      await userEvent.clear(message);
      await userEvent.type(message, "Wrong size.");
      await userEvent.click(
        screen.getByRole("button", { name: "Submit Request" })
      );
      await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      );
      const [sellerWrap, buyerWrap] = publish.mock.calls.map(([wrap]) => wrap);
      expect(sellerWrap?.tags).toContainEqual(["p", BOB]);
      expect(buyerWrap?.tags).toContainEqual(["p", ALICE]);
      expect(sellerWrap?.pubkey).not.toBe(ALICE);
      buyer.unmount();

      const sellerMessages = await loadInbox(sellerWrap, signerFor(sellerKey));
      const buyerMessages = await loadInbox(buyerWrap, signer);
      expect(sellerMessages).toHaveLength(1);
      expect(buyerMessages).toHaveLength(1);
      expect(sellerMessages[0]).toMatchObject({
        id: buyerMessages[0]?.id,
        pubkey: ALICE,
        content: "Wrong size.",
        tags: expect.arrayContaining([
          ["order", ORDER_ID],
          ["status", type.toLowerCase()],
        ]),
      });

      const seller = renderDashboard(
        BOB,
        [
          orderMessage(ALICE, {
            subject: "order-payment",
            orderId: "another-order",
          }),
          orderMessage(ALICE, { subject: "order-payment" }),
          ...sellerMessages,
        ],
        { sellerOnly: true }
      );
      const request = await screen.findByText(`${type} Request`);
      const row = request.closest("tr")!;
      expect(within(row).getByText("7f0c1a52...")).toBeInTheDocument();
      await userEvent.click(request);
      expect(within(row).getByText("Wrong size.")).toBeVisible();
      seller.unmount();

      renderDashboard(ALICE, [receipt(), ...buyerMessages]);
      expect(await screen.findByText(`${type} Requested`)).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Request Return" })
      ).not.toBeInTheDocument();
    }
  );

  it("retries the same request and retries the buyer copy on its own", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const publish = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(accepted)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(accepted);
    const addNewlyCreatedMessageEvent = jest.fn();
    try {
      renderDashboard(ALICE, [receipt()], {
        signer: signerFor(buyerKey),
        nostr: { publish },
        addNewlyCreatedMessageEvent,
      });
      await userEvent.click(
        await screen.findByRole("button", { name: "Request Return" })
      );
      const submit = screen.getByRole("button", { name: "Submit Request" });
      await userEvent.click(submit);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Delivery could not be confirmed."
      );
      expect(addNewlyCreatedMessageEvent).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalledTimes(1);

      await userEvent.click(submit);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Your copy could not be saved."
      );
      expect(addNewlyCreatedMessageEvent).toHaveBeenCalledTimes(1);
      await userEvent.click(
        screen.getByRole("button", { name: "Save My Copy" })
      );
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      );
      const [sellerFirst, sellerRetry, buyerFirst, buyerRetry] =
        publish.mock.calls.map(([wrap]) => wrap?.id);
      expect(sellerFirst).toBe(sellerRetry);
      expect(buyerFirst).toBe(buyerRetry);
      expect(sellerFirst).not.toBe(buyerFirst);
      expect(addNewlyCreatedMessageEvent).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it("shows the latest valid request once for the matching order", async () => {
    const valid = request(ALICE, "Latest request", { createdAt: 100 });
    renderDashboard(BOB, [
      orderMessage(ALICE, { subject: "order-payment" }),
      valid,
      valid,
      request(ALICE, "Older request", { createdAt: 99 }),
      request(MALLORY, "Wrong sender"),
      request(ALICE, "Wrong recipient", { seller: MALLORY }),
      request(ALICE, "Wrong order", { orderId: "unknown-order" }),
      request(ALICE, "Invalid request type", { type: "shipped" }),
    ]);

    await userEvent.click(await screen.findByText("Refund Request"));
    expect(screen.getAllByText("Refund Request")).toHaveLength(1);
    expect(screen.getByText("Latest request")).toBeVisible();
    expect(
      screen.queryByText(
        /Older request|Wrong sender|Wrong recipient|Wrong order|Invalid request type/
      )
    ).not.toBeInTheDocument();
    expect(fetchOrderParticipantsMock).toHaveBeenCalledWith(expect.anything(), [
      ORDER_ID,
    ]);
  });

  it("keeps the return action hidden when the buyer cannot be verified", async () => {
    fetchOrderParticipantsMock.mockResolvedValue({});
    renderDashboard(ALICE, [receipt(), request(ALICE, "Unverified request")]);

    await expectStatus("pending");
    expect(
      screen.queryByRole("button", { name: "Request Return" })
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Refund Requested")).not.toBeInTheDocument();
  });

  function mockSavedEscrow() {
    const escrow: StoredHodlOrder = {
      paymentHash: "d".repeat(64),
      buyerPubkey: ALICE,
      sellerPubkey: BOB,
      arbiterPubkey: MALLORY,
      status: "settled",
      payoutStatus: null,
      amountSats: 21000,
      createdAt: 1_700_000_000,
      details: null,
    };
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ orders: [escrow], statuses: {} }),
    }));
    return escrow;
  }

  it("uses the saved buyer and seller for Lightning escrow orders", async () => {
    fetchOrderParticipantsMock.mockResolvedValue({});
    const escrow = mockSavedEscrow();
    renderDashboard(BOB, [
      request(ALICE, "Escrow return request", { orderId: escrow.paymentHash }),
      addressChange(ALICE, "9 Relay Road", { orderId: escrow.paymentHash }),
    ]);

    expect(await screen.findByText("Refund Request")).toBeInTheDocument();
    expect(fetchOrderParticipantsMock).not.toHaveBeenCalled();
    // Escrow orders take their address from the server record.
    expect(screen.queryByText("9 Relay Road")).not.toBeInTheDocument();
  });

  it("shows a return request on the saved escrow order when another message has its id", async () => {
    fetchOrderParticipantsMock.mockResolvedValue({});
    const { paymentHash } = mockSavedEscrow();
    renderDashboard(BOB, [
      orderMessage(MALLORY, { orderId: paymentHash, createdAt: 1 }),
      request(ALICE, "Escrow return request", { orderId: paymentHash }),
    ]);

    expect(await screen.findByText("Refund Request")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(2);
  });

  // The tags the MCP update_order_address tool sends.
  function addressChange(
    sender: string,
    address: string,
    options: { seller?: string; orderId?: string; createdAt?: number } = {}
  ): NostrMessageEvent {
    return {
      ...orderMessage(sender, { createdAt: options.createdAt }),
      content: `New Address: ${address}`,
      tags: [
        ["p", options.seller ?? BOB],
        ["subject", "address-change"],
        ["order", options.orderId ?? ORDER_ID],
        ["address", address],
      ],
    };
  }

  const paidOrder = () => {
    const message = orderMessage(ALICE, { subject: "order-payment" });
    return {
      ...message,
      tags: [...message.tags, ["address", "1 Old Street"]],
    };
  };

  async function submitAddressChange(address: string) {
    await userEvent.click(
      await screen.findByRole("button", { name: "Change Address" })
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "New Delivery Address" }),
      address
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Update Address" })
    );
  }

  it("sends an address change and reloads it for both parties", async () => {
    const signer = signerFor(buyerKey);
    const publish = jest.fn().mockResolvedValue(accepted);
    const buyer = renderDashboard(ALICE, [paidOrder()], {
      signer,
      nostr: { publish },
    });
    await submitAddressChange("2 New Street");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    const wraps = publish.mock.calls.map(([wrap]) => wrap);
    buyer.unmount();

    for (const [index, key] of [sellerKey, buyerKey].entries()) {
      const messages = await loadInbox(wraps[index], signerFor(key));
      const reloaded = renderDashboard(getPublicKey(key), [
        paidOrder(),
        ...messages,
      ]);
      expect(await screen.findByText("2 New Street")).toBeInTheDocument();
      expect(screen.queryByText("1 Old Street")).not.toBeInTheDocument();
      reloaded.unmount();
    }
  });

  it("keeps the address form open when no relay accepts the change", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const addNewlyCreatedMessageEvent = jest.fn();
    try {
      renderDashboard(ALICE, [paidOrder()], {
        signer: signerFor(buyerKey),
        nostr: { publish: jest.fn().mockResolvedValue([]) },
        addNewlyCreatedMessageEvent,
      });
      await submitAddressChange("2 New Street");
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "No relay accepted the message."
      );
      expect(addNewlyCreatedMessageEvent).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it.each(["oldest first", "newest first"])(
    "applies only the buyer's newest address change, received %s",
    async (order) => {
      const changes = [
        addressChange(ALICE, "2 New Street", { createdAt: 100 }),
        addressChange(ALICE, "3 Newer Street", { createdAt: 101 }),
        addressChange(ALICE, "Wrong seller", {
          seller: MALLORY,
          createdAt: 102,
        }),
        addressChange(ALICE, "Wrong order", { orderId: "unknown-order" }),
        addressChange(BOB, "Sent by the seller", { createdAt: 103 }),
        addressChange(MALLORY, "Sent by a stranger", { createdAt: 104 }),
      ];
      if (order === "newest first") changes.reverse();
      renderDashboard(BOB, [paidOrder(), ...changes]);

      expect(await screen.findByText("3 Newer Street")).toBeInTheDocument();
      expect(screen.getAllByRole("row")).toHaveLength(2);
      expect(fetchOrderParticipantsMock).toHaveBeenCalledWith(
        expect.anything(),
        [ORDER_ID]
      );
    }
  );

  it.each([
    [
      "an escrow payment tag",
      () => {
        const message = orderMessage(MALLORY, { createdAt: 200 });
        return {
          ...message,
          tags: [...message.tags, ["payment", "hodl", "f".repeat(64)]],
        };
      },
    ],
    [
      "the order id as its message id",
      () => {
        const message = orderMessage(MALLORY);
        return {
          ...message,
          id: ORDER_ID,
          tags: message.tags.filter(([name]) => name !== "order"),
        };
      },
    ],
  ])(
    "applies the buyer's change next to another message with %s",
    async (_name, otherMessage) => {
      renderDashboard(BOB, [
        otherMessage(),
        paidOrder(),
        addressChange(ALICE, "2 New Street"),
      ]);

      expect(await screen.findByText("2 New Street")).toBeInTheDocument();
    }
  );

  it.each([
    ["confirmed", true],
    ["shipped", false],
    ["completed", false],
  ])(
    "for a %s order, offers an address change: %s",
    async (status, offered) => {
      renderDashboard(ALICE, [paidOrder(), orderMessage(BOB, { status })]);

      await expectStatus(status);
      expect(
        screen.queryAllByRole("button", { name: "Change Address" })
      ).toHaveLength(offered ? 1 : 0);
    }
  );

  it("does not offer or apply an address change when the buyer cannot be verified", async () => {
    fetchOrderParticipantsMock.mockResolvedValue({});
    renderDashboard(ALICE, [paidOrder(), addressChange(ALICE, "2 New Street")]);

    await expectStatus("pending");
    expect(screen.getByText("1 Old Street")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Change Address" })
    ).not.toBeInTheDocument();
  });
});

describe("OrdersDashboard seller payouts", () => {
  const listing: NostrEvent = {
    id: "d".repeat(64),
    pubkey: BOB,
    created_at: 1_700_000_000,
    kind: 30402,
    tags: [
      ["d", "listing-1"],
      ["title", "Coffee"],
      ["price", "25", "USD"],
    ],
    content: "",
    sig: "",
  };
  const sellerView = { productEvents: [listing], sellerOnly: true };

  function payout(method: string, amount?: string, orderId?: string) {
    const message = orderMessage(ALICE, { subject: "order-payment", orderId });
    message.tags.push(
      ["type", "2"],
      ["p", BOB, "wss://relay.example"],
      ["payment", method, "payment-reference"],
      ["donation_amount", "500", "2"]
    );
    if (amount !== undefined) message.tags.push(["amount", amount]);
    return message;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .mocked(getSatoshiValue)
      .mockImplementation(async ({ amount }) =>
        Math.floor(Number(amount) * 1000)
      );
    fetchOrderParticipantsMock.mockResolvedValue(trustedOrder);
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ orders: [], statuses: {} }),
    }));
    global.fetch = fetchMock as any;
  });

  afterEach(() => {
    jest.mocked(getSatoshiValue).mockResolvedValue(0);
  });

  async function checkoutPayment(
    kind: "ecash" | "lightning" | "fee-change",
    buyerPubkey = ALICE
  ): Promise<NostrMessageEvent> {
    const details = {
      buyerNpub: nip19.npubEncode(buyerPubkey),
      title: "Coffee",
      productDetails: "",
    };
    const token = kind === "fee-change" ? "cashuAchange" : "cashuApayment";
    const lnurl = "seller@example.com";
    const content =
      kind === "lightning"
        ? buildLightningPaymentMessage({ ...details, lnurl })
        : kind === "fee-change"
          ? `Overpaid fee change: ${token}`
          : buildEcashPaymentMessage({ ...details, token });
    const event = await constructGiftWrappedEvent(
      getPublicKey(new Uint8Array(32).fill(3)),
      BOB,
      content,
      "order-payment",
      buildPaymentEventOptions({
        orderId: ORDER_ID,
        buyerPubkey,
        productAddress: PRODUCT_ADDRESS,
        quantity: 1,
        paymentType: kind === "lightning" ? "lightning" : "ecash",
        paymentReference: kind === "lightning" ? lnurl : token,
        orderAmount: kind === "fee-change" ? 12 : 20000,
      })
    );
    return { ...event, sig: "", read: true };
  }

  it.each([
    ["Cashu", ["ecash"]],
    ["Lightning", ["lightning", "fee-change"]],
    ["Lightning", ["fee-change", "lightning"]],
  ] as const)(
    "reports and exports one checkout payout for %s with messages %j",
    async (method, kinds) => {
      const messages = await Promise.all(
        kinds.map((kind) => checkoutPayment(kind))
      );
      renderDashboard(BOB, messages, sellerView);
      expect(
        await screen.findByRole("cell", { name: "20,000 sats" })
      ).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Payouts" }));
      const table = within(
        screen.getByRole("table", { name: "Seller payouts" })
      );
      expect(table.getByRole("cell", { name: "Reported" })).toBeVisible();
      expect(table.getByRole("cell", { name: method })).toBeVisible();
      expect(table.getByRole("cell", { name: "20,000 sats" })).toBeVisible();
      expect(table.getAllByRole("row")).toHaveLength(2);
      expect(screen.getByText("0 sats confirmed")).toBeVisible();

      await userEvent.selectOptions(
        screen.getByLabelText("Payout status"),
        "reported"
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Download CSV" })
      );
      expect(downloadSellerPayoutCsv).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            orderId: ORDER_ID,
            method,
            amountSats: 20000,
            status: "reported",
          }),
        ],
        false
      );
    }
  );

  it("shows the seller the information the listing asked the buyer for", async () => {
    const info = {
      ...orderMessage(ALICE),
      content: "Additional customer information: alice@example.com",
    };
    renderDashboard(
      BOB,
      [await checkoutPayment("ecash"), info, orderMessage(ALICE)],
      sellerView
    );
    expect(
      await screen.findByText("Customer info: alice@example.com")
    ).toBeInTheDocument();
  });

  it("does not report an ephemeral payment with a different buyer tag", async () => {
    renderDashboard(BOB, [await checkoutPayment("ecash", MALLORY)], sellerView);
    await userEvent.click(
      await screen.findByRole("button", { name: "Payouts" })
    );
    expect(
      await screen.findByRole("cell", { name: "Needs review" })
    ).toBeVisible();
  });

  it("uses the recorded Cashu payout for the seller row, totals, and chart", async () => {
    renderDashboard(BOB, [payout("ecash", "20000")], sellerView);

    expect(
      await screen.findByRole("cell", { name: "20,000 sats" })
    ).toBeInTheDocument();
    expect(screen.getAllByText("20,000 sats")).toHaveLength(2);
    expect(screen.getByText("20000 sats")).toBeInTheDocument();
    expect(screen.getByText("500 sats (2%)")).toBeInTheDocument();
    expect(jest.mocked(Line).mock.lastCall?.[0].data.datasets[0]?.data).toEqual(
      [20000]
    );

    await userEvent.click(screen.getByRole("button", { name: "USD" }));
    await waitFor(() => expect(screen.getAllByText("$20.00")).toHaveLength(3));
    expect(screen.getByText("$0.50 (2%)")).toBeInTheDocument();
    expect(jest.mocked(Line).mock.lastCall?.[0].data.datasets[0]?.data).toEqual(
      [20]
    );
  });

  it("shows confirmed, pending, and reported payouts once for the signed-in seller", async () => {
    const confirmed: StoredHodlOrder = {
      paymentHash: "a".repeat(64),
      buyerPubkey: ALICE,
      sellerPubkey: BOB,
      arbiterPubkey: MALLORY,
      status: "settled",
      payoutStatus: "paid",
      payoutConfirmedAt: 1_700_172_800,
      amountSats: 21000,
      createdAt: 1_700_000_000,
      details: null,
    };
    const pending: StoredHodlOrder = {
      ...confirmed,
      paymentHash: "b".repeat(64),
      payoutStatus: "pending",
      payoutConfirmedAt: undefined,
    };
    const purchase: StoredHodlOrder = {
      ...confirmed,
      paymentHash: "c".repeat(64),
      buyerPubkey: BOB,
      sellerPubkey: ALICE,
    };
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () =>
        url === "/api/lightning/hodl-orders"
          ? { orders: [confirmed, pending, purchase] }
          : { statuses: {} },
    }));
    renderDashboard(
      BOB,
      [payout("ecash", "20000"), payout("ecash", "20000")],
      sellerView
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Payouts" })
    );
    const table = within(screen.getByRole("table", { name: "Seller payouts" }));
    expect(await table.findByRole("cell", { name: "Confirmed" })).toBeVisible();
    expect(table.getByRole("cell", { name: "Pending" })).toBeVisible();
    expect(table.getByRole("cell", { name: "Reported" })).toBeVisible();
    expect(table.getAllByRole("row")).toHaveLength(4);
    expect(table.queryByText(purchase.paymentHash)).not.toBeInTheDocument();
    expect(table.getByRole("cell", { name: "20,000 sats" })).toBeVisible();
    expect(table.getByRole("cell", { name: "21,000 sats" })).toBeVisible();
    expect(
      table.getByRole("cell", {
        name: new Date(
          confirmed.payoutConfirmedAt! * 1000
        ).toLocaleDateString(),
      })
    ).toBeVisible();
    expect(screen.getByText("21,000 sats confirmed")).toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Back to orders" })
    );
    expect(
      screen.getByRole("heading", { name: "Seller Orders Dashboard" })
    ).toBeVisible();
  });

  it("flags conflicting reports for review without showing either as the payout", async () => {
    renderDashboard(
      BOB,
      [payout("ecash", "20000"), payout("ecash", "22000")],
      sellerView
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Payouts" })
    );
    const table = within(screen.getByRole("table", { name: "Seller payouts" }));
    expect(table.getByRole("cell", { name: "Needs review" })).toBeVisible();
    expect(table.queryByRole("cell", { name: /sats/ })).not.toBeInTheDocument();
    expect(screen.getByText("0 sats confirmed")).toBeVisible();
  });

  it("uses the order-linked cashu credit once and includes it in filtered exports", async () => {
    try {
      writeSellerWalletMatch(BOB, ORDER_ID, {
        amountSats: 20000,
        paymentDate: "2024-02-29",
      });
      writeSellerCashuClaim(BOB, ORDER_ID, {
        amountSats: 19500,
        paymentDate: "2024-02-29",
      });
      writeSellerCashuClaim(BOB, ORDER_ID, {
        amountSats: 19500,
        paymentDate: "2024-03-01",
      });
      renderDashboard(
        BOB,
        [payout("ecash", "20000"), payout("ecash", "20000")],
        sellerView
      );
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Payouts" }));
      const table = within(
        screen.getByRole("table", { name: "Seller payouts" })
      );
      expect(
        await table.findByRole("cell", { name: "Claimed in wallet" })
      ).toBeVisible();
      expect(table.getAllByRole("row")).toHaveLength(2);
      expect(screen.getByText("19,500 sats claimed in wallet")).toBeVisible();
      expect(
        screen.queryByText("20,000 sats matched by seller")
      ).not.toBeInTheDocument();
      expect(screen.getByText("0 sats confirmed")).toBeVisible();
      await user.selectOptions(
        screen.getByLabelText("Payout status"),
        "claimed"
      );
      await user.click(screen.getByRole("button", { name: "Download CSV" }));
      expect(downloadSellerPayoutCsv).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            orderId: ORDER_ID,
            status: "claimed",
            amountSats: 19500,
            payoutDate: "2024-02-29",
          }),
        ],
        false
      );
    } finally {
      writeSellerWalletMatch(BOB, ORDER_ID, null);
      localStorage.removeItem(sellerCashuClaimKey(BOB, ORDER_ID));
    }
  });

  it("enables automatic receipt recording for a linked seller payment", async () => {
    renderDashboard(BOB, [await checkoutPayment("ecash")], sellerView);
    await screen.findByRole("cell", { name: "20,000 sats" });
    expect(await screen.findByTestId("seller-cashu-claim")).toBeInTheDocument();
  });

  it("keeps a Lightning fee refund out of seller wallet claim receipts", async () => {
    renderDashboard(
      BOB,
      [await checkoutPayment("lightning"), await checkoutPayment("fee-change")],
      sellerView
    );
    await screen.findByRole("cell", { name: "20,000 sats" });
    expect(screen.queryByTestId("seller-cashu-claim")).not.toBeInTheDocument();
  });

  it("saves a wallet match for this seller, reloads it, and can remove it", async () => {
    writeSellerWalletMatch(BOB, ORDER_ID, null);
    renderDashboard(BOB, [payout("lightning", "20000")], sellerView);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Payouts" }));
    await user.click(screen.getByRole("button", { name: "Match payment" }));
    const modal = within(await screen.findByRole("dialog"));
    const amount = modal.getByLabelText("Amount received (sats)");
    expect(amount).toHaveValue("20000");
    fireEvent.change(amount, { target: { value: "19500" } });
    fireEvent.change(modal.getByLabelText("Date received"), {
      target: { value: "2024-02-29" },
    });
    await user.click(modal.getByRole("button", { name: "Save match" }));

    expect(
      await screen.findByRole("cell", { name: "Matched by seller" })
    ).toBeVisible();
    expect(screen.getByText("19,500 sats matched by seller")).toBeVisible();
    expect(screen.getByText("0 sats confirmed")).toBeVisible();
    expect(readSellerWalletMatch(BOB, ORDER_ID)).toEqual({
      amountSats: 19500,
      paymentDate: "2024-02-29",
    });
    expect(readSellerWalletMatch(ALICE, ORDER_ID)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Back to orders" }));
    await user.click(screen.getByRole("button", { name: "Payouts" }));
    await user.click(await screen.findByRole("button", { name: "Edit match" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove match",
      })
    );
    expect(await screen.findByRole("cell", { name: "Reported" })).toBeVisible();
    expect(readSellerWalletMatch(BOB, ORDER_ID)).toBeNull();
  });

  it("exports exactly the filtered payouts and flags known incomplete order data", async () => {
    writeSellerWalletMatch(BOB, ORDER_ID, {
      amountSats: 19500,
      paymentDate: "2024-02-29",
    });
    try {
      renderDashboard(
        BOB,
        [payout("lightning", "20000"), payout("ecash", "8000", "other-order")],
        { ...sellerView, orderMessagesIncomplete: true }
      );
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Payouts" }));
      expect(screen.getByRole("alert")).toHaveTextContent("partially loaded");
      expect(
        await screen.findByRole("cell", { name: "8,000 sats" })
      ).toBeVisible();

      await user.selectOptions(
        screen.getByLabelText("Date field"),
        "payoutDate"
      );
      fireEvent.change(screen.getByLabelText("From"), {
        target: { value: "2024-02-29" },
      });
      fireEvent.change(screen.getByLabelText("Through"), {
        target: { value: "2024-02-29" },
      });
      expect(
        screen.queryByRole("cell", { name: "8,000 sats" })
      ).not.toBeInTheDocument();
      expect(screen.getByText("19,500 sats matched by seller")).toBeVisible();

      await user.click(
        screen.getByRole("button", { name: "Download partial CSV" })
      );
      expect(downloadSellerPayoutCsv).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            orderId: ORDER_ID,
            status: "matched",
            amountSats: 19500,
            payoutDate: "2024-02-29",
          }),
        ],
        true
      );

      await user.selectOptions(
        screen.getByLabelText("Payout status"),
        "reported"
      );
      expect(screen.getByText("No payouts match these filters.")).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Download partial CSV" })
      ).toBeDisabled();
    } finally {
      writeSellerWalletMatch(BOB, ORDER_ID, null);
    }
  });

  it("writes actual sats and escapes spreadsheet text in the partial CSV", () => {
    const csv = buildSellerPayoutCsv(
      [
        {
          orderId: "order-1",
          productTitle: '=1+1, "Coffee"',
          orderDate: "2024-02-15",
          method: "Cashu",
          amountSats: 19500,
          status: "matched",
          payoutDate: "2024-02-29",
        },
      ],
      true
    );
    expect(csv.split("\r\n")).toEqual([
      '"Order ID","Product","Order date","Payment method","Payout sats","Payout status","Payout date","Data availability"',
      `"order-1","'=1+1, ""Coffee""","2024-02-15","Cashu",19500,"Matched by seller","2024-02-29","Partial"`,
      "",
    ]);
  });

  it.each([false, true])(
    "keeps the Lightning payout when order info is processed first: %s",
    async (infoFirst) => {
      const payment = payout("lightning", "20000");
      const info = orderMessage(ALICE, { subject: "order-info" });
      info.tags.push(["amount", "25"]);
      const shipping = orderMessage(BOB, {
        subject: "shipping-info",
        status: "shipped",
      });

      renderDashboard(
        BOB,
        infoFirst ? [info, shipping, payment] : [payment, info, shipping],
        sellerView
      );

      await waitFor(() => {
        expect(screen.getByText("shipped")).toBeInTheDocument();
        expect(
          screen.getByRole("cell", { name: "20,000 sats" })
        ).toBeInTheDocument();
      });
    }
  );

  it.each([undefined, "20000x", "20.5", "0"])(
    "keeps the listing-currency estimate for a missing or invalid payout (%s)",
    async (amount) => {
      renderDashboard(BOB, [payout("ecash", amount)], sellerView);

      expect(
        await screen.findByRole("cell", { name: "25,000 sats" })
      ).toBeInTheDocument();
    }
  );

  it("uses a fractional KRW quote for the seller row, totals, and chart", async () => {
    jest
      .mocked(getSatoshiValue)
      .mockImplementation(async ({ amount, currency }) =>
        currency === "KRW" ? Math.floor((Number(amount) * 5) / 7) : 0
      );
    const krwListing = {
      ...listing,
      tags: listing.tags.map((tag) =>
        tag[0] === "price" ? ["price", "50000", "KRW"] : tag
      ),
    };
    renderDashboard(BOB, [payout("ecash")], {
      ...sellerView,
      productEvents: [krwListing],
    });

    expect(
      await screen.findByRole("cell", { name: "35,714 sats" })
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("heading", { name: "Total Revenue" }).parentElement!
      ).getByText("35,714 sats")
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/exchange rate is unavailable/i)
    ).not.toBeInTheDocument();
    expect(jest.mocked(Line).mock.lastCall?.[0].data.datasets[0]?.data).toEqual(
      [35714]
    );
  });

  it("only warns about a missing rate after the request settles", async () => {
    let resolveUsdRate: (rate: number) => void = () => {};
    const usdRate = new Promise<number>(
      (resolve) => (resolveUsdRate = resolve)
    );
    jest
      .mocked(getSatoshiValue)
      .mockImplementation(async ({ currency }) =>
        currency === "USD" ? usdRate : 0
      );
    renderDashboard(BOB, [payout("ecash")], sellerView);

    expect(
      await screen.findByRole("cell", { name: "25 USD" })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/exchange rate is unavailable/i)
    ).not.toBeInTheDocument();
    expect(Line).not.toHaveBeenCalled();

    resolveUsdRate(0);
    expect(
      await screen.findByText(/exchange rate is unavailable/i)
    ).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "25 USD" })).toBeInTheDocument();
    expect(Line).not.toHaveBeenCalled();
  });

  it("keeps a fiat order in its original currency when the sats rate is unavailable", async () => {
    jest.mocked(getSatoshiValue).mockResolvedValue(0);
    renderDashboard(BOB, [payout("ecash")], sellerView);

    expect(
      await screen.findByRole("cell", { name: "25 USD" })
    ).toBeInTheDocument();
    expect(screen.queryByText("25 sats")).not.toBeInTheDocument();
    expect(
      await screen.findByText(/exchange rate is unavailable/i)
    ).toBeInTheDocument();
    expect(Line).not.toHaveBeenCalled();
  });

  it.each(["shipping last", "shipping first"])(
    "keeps the sats a buyer paid for a fiat listing, received %s",
    async (order) => {
      const receipt = orderMessage(ALICE, { subject: "order-receipt" });
      receipt.tags.push(["amount", "30000"]);
      const shipping = orderMessage(BOB, {
        subject: "shipping-info",
        status: "shipped",
      });
      const messages = [receipt, shipping];
      if (order === "shipping first") messages.reverse();
      renderDashboard(ALICE, messages, { productEvents: [listing] });

      await screen.findByText("shipped");
      expect(
        await screen.findByRole("cell", { name: "30,000 sats" })
      ).toBeInTheDocument();
    }
  );

  it.each([
    ["ecash", "https://mint.example"],
    // Older single-item checkouts could be paid in fiat.
    ["cash", "in-person"],
  ])(
    "keeps the total of a single-item %s receipt after shipping",
    async (type, reference) => {
      const receipt = orderMessage(ALICE, { subject: "order-receipt" });
      receipt.tags.push(["amount", "30"], ["payment", type, reference]);
      renderDashboard(
        ALICE,
        [
          receipt,
          orderMessage(BOB, { subject: "shipping-info", status: "shipped" }),
        ],
        { productEvents: [listing] }
      );

      await screen.findByText("shipped");
      // 30 USD paid, including shipping, not the listing's 25 USD.
      expect(
        await screen.findByRole("cell", { name: "30,000 sats" })
      ).toBeInTheDocument();
    }
  );

  it("does not relabel a real payout as USD when the USD rate is unavailable", async () => {
    jest.mocked(getSatoshiValue).mockResolvedValue(0);
    renderDashboard(BOB, [payout("ecash", "20000")], sellerView);

    await screen.findByRole("cell", { name: "20,000 sats" });
    expect(jest.mocked(Line).mock.lastCall?.[0].data.datasets[0]?.data).toEqual(
      [20000]
    );
    jest.mocked(Line).mockClear();
    await userEvent.click(screen.getByRole("button", { name: "USD" }));

    expect(
      screen.getByRole("cell", { name: "20,000 sats" })
    ).toBeInTheDocument();
    expect(screen.queryByText("$20,000.00")).not.toBeInTheDocument();
    expect(
      await screen.findByText(/exchange rate is unavailable/i)
    ).toBeInTheDocument();
    expect(
      jest
        .mocked(Line)
        .mock.calls.map(([props]) => props.data.datasets[0]?.label)
    ).not.toContain("USD Value");
  });

  it("starts showing totals only after every currency can be converted", async () => {
    let resolveUsdRate: (rate: number) => void = () => {};
    const usdRate = new Promise<number>(
      (resolve) => (resolveUsdRate = resolve)
    );
    jest
      .mocked(getSatoshiValue)
      .mockImplementation(async ({ amount, currency }) =>
        currency === "USD" ? Math.floor(Number(amount) * (await usdRate)) : 0
      );

    const fiatId = "7f0c1a52-3d4e-4b6f-8a9b-0c1d2e3f4a5c";
    const fiatOrder = payout("ecash");
    fiatOrder.tags = fiatOrder.tags.map((tag) =>
      tag[0] === "order" ? ["order", fiatId] : tag
    );
    fetchOrderParticipantsMock.mockResolvedValue({
      ...trustedOrder,
      [fiatId]: trustedOrder[ORDER_ID],
    });

    renderDashboard(BOB, [payout("ecash", "20000"), fiatOrder], sellerView);
    expect(
      await screen.findByRole("cell", { name: "25 USD" })
    ).toBeInTheDocument();
    expect(screen.queryByText("20,025 sats")).not.toBeInTheDocument();
    expect(Line).not.toHaveBeenCalled();

    expect(
      screen.queryByText(/exchange rate is unavailable/i)
    ).not.toBeInTheDocument();

    resolveUsdRate(1000);
    expect(await screen.findByText("45,000 sats")).toBeInTheDocument();
    expect(jest.mocked(Line).mock.lastCall?.[0].data.datasets[0]?.data).toEqual(
      [45000]
    );
  });

  it.each([false, true])(
    "keeps the purchased quantity after fulfillment updates (reversed: %s)",
    async (reversed) => {
      const payment = payout("ecash", "20000");
      payment.tags.find(([tag]) => tag === "item")?.push("3");
      const legacyCopy = orderMessage(ALICE, { subject: "order-info" });
      legacyCopy.tags.find(([tag]) => tag === "item")?.push("1");
      const shipping = orderMessage(BOB, {
        subject: "shipping-info",
        status: "shipped",
      });
      shipping.tags.find(([tag]) => tag === "item")?.push("1");
      const messages = [payment, legacyCopy, shipping];

      renderDashboard(
        BOB,
        reversed ? messages.reverse() : messages,
        sellerView
      );

      expect(await screen.findByText("shipped")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Coffee x 3" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("cell", { name: "20,000 sats" })
      ).toBeInTheDocument();
    }
  );

  it("keeps the shipping form open when the ETA exceeds the date range", async () => {
    const publish = jest.fn();
    renderDashboard(BOB, [payout("ecash", "20000")], {
      ...sellerView,
      nostr: { publish },
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Send Shipping Update" })
    );
    await userEvent.type(
      screen.getByLabelText(/Expected Delivery Time/i),
      "1000000000"
    );
    await userEvent.type(screen.getByLabelText(/Shipping Carrier/i), "UPS");
    await userEvent.type(screen.getByLabelText(/Tracking Number/i), "12345XYZ");
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm Shipping" })
    );
    expect(
      await screen.findByText(
        "Enter a delivery estimate that gives a valid arrival date."
      )
    ).toBeInTheDocument();
    expect(publish).not.toHaveBeenCalled();
  });

  it("includes the purchased quantity in the published shipping message", async () => {
    for (const fill of [3, 4]) {
      const key = new Uint8Array(32).fill(fill);
      jest.mocked(generateKeys).mockResolvedValueOnce({
        nsec: nip19.nsecEncode(key),
        npub: nip19.npubEncode(getPublicKey(key)),
      });
    }
    const payment = payout("ecash", "20000");
    payment.tags.find(([tag]) => tag === "item")?.push("3");
    const publish = jest
      .fn()
      .mockResolvedValue([{ status: "fulfilled", value: "accepted" }]);
    renderDashboard(BOB, [payment], { ...sellerView, nostr: { publish } });

    await userEvent.click(
      await screen.findByRole("button", { name: "Send Shipping Update" })
    );
    await userEvent.type(screen.getByLabelText(/Expected Delivery Time/i), "5");
    await userEvent.type(screen.getByLabelText(/Shipping Carrier/i), "UPS");
    await userEvent.type(screen.getByLabelText(/Tracking Number/i), "12345XYZ");
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm Shipping" })
    );

    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    const wrap: NostrEvent = publish.mock.calls[0]?.[0];
    await expect(
      unwrapGiftWrap(wrap, {
        decrypt: (pubkey, content) =>
          nip44.decrypt(content, nip44.getConversationKey(buyerKey, pubkey)),
      })
    ).resolves.toMatchObject({
      tags: expect.arrayContaining([
        ["subject", "shipping-info"],
        ["order", ORDER_ID],
        ["item", PRODUCT_ADDRESS, "3"],
      ]),
    });
  });

  it("still uses the amount saved with a Lightning escrow order", async () => {
    const escrow: StoredHodlOrder = {
      paymentHash: ORDER_ID.replaceAll("-", "").padStart(64, "0"),
      buyerPubkey: ALICE,
      sellerPubkey: BOB,
      arbiterPubkey: MALLORY,
      status: "settled",
      payoutStatus: null,
      amountSats: 21000,
      createdAt: 1_700_000_000,
      details: null,
    };
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () =>
        url === "/api/lightning/hodl-orders"
          ? { orders: [escrow] }
          : { statuses: {} },
    }));
    renderDashboard(BOB, [], sellerView);

    expect(
      await screen.findByRole("cell", { name: "21,000 sats" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("cell", {
        name: new Date(escrow.createdAt * 1000).toLocaleDateString(),
      })
    ).toBeInTheDocument();
  });
});

describe("OrdersDashboard own review", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    messageCounter = 0;
    fetchOrderParticipantsMock.mockResolvedValue(trustedOrder);
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url === "/api/db/get-order-statuses" ? { statuses: {} } : {},
    }));
    global.fetch = fetchMock as any;
  });

  const shippedOrder = () => [
    orderMessage(ALICE, { subject: "order-payment" }),
    orderMessage(BOB, { subject: "shipping-info", status: "shipped" }),
  ];

  it("offers Leave Review for a shipped order the buyer hasn't reviewed", async () => {
    renderDashboard(ALICE, shippedOrder());

    expect(
      await screen.findByRole("button", { name: "Leave Review" })
    ).toBeInTheDocument();
    expect(screen.queryByText(/Your rating/)).not.toBeInTheDocument();
  });

  it("shows the buyer's saved review as stars and hides Leave Review", async () => {
    const reviews = new Map([
      [
        BOB,
        new Map([
          [
            "listing-1",
            new Map([
              [
                ALICE,
                [
                  ["comment", "Good"],
                  ["rating", "1", "thumb"],
                  ["rating", "1", "quality"],
                  ["rating", "0", "delivery"],
                ],
              ],
            ]),
          ],
        ]),
      ],
    ]);
    renderDashboard(ALICE, shippedOrder(), { productReviewsData: reviews });

    // 0.5 + 0.5 * 0.5 = 0.75 → 3.8 stars.
    expect(
      await screen.findByRole("img", {
        name: "Your rating: 3.8 out of 5 stars",
      })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Leave Review" })
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Rating:/)).not.toBeInTheDocument();
  });

  it("opens the shared review form and shows the new rating as stars", async () => {
    publishReviewEventMock.mockResolvedValue({
      id: "signed-review-id",
      created_at: 1700000000,
    });
    renderDashboard(ALICE, shippedOrder());

    await userEvent.click(
      await screen.findByRole("button", { name: "Leave Review" })
    );
    await userEvent.click(await screen.findByRole("button", { name: "Good" }));
    await userEvent.type(screen.getByLabelText("Your review"), "Great");
    await userEvent.click(screen.getByRole("button", { name: "Post review" }));

    await waitFor(() =>
      expect(publishReviewEventMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        "Great",
        [
          ["d", `a:${PRODUCT_ADDRESS}`],
          ["rating", "1", "thumb"],
        ]
      )
    );
    expect(
      await screen.findByRole("img", {
        name: "Your rating: 5.0 out of 5 stars",
      })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Leave Review" })
    ).not.toBeInTheDocument();
  });
});

describe("OrdersDashboard order dates", () => {
  const firstDay = new Date(2026, 10, 30, 12);
  const secondDay = new Date(2026, 11, 1, 12);
  const shipmentDay = new Date(2026, 11, 2, 12);

  beforeEach(() => {
    jest.clearAllMocks();
    fetchOrderParticipantsMock.mockResolvedValue(trustedOrder);
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ orders: [], statuses: {} }),
    }));
    global.fetch = fetchMock as typeof fetch;
  });

  it.each([false, true])(
    "keeps sales on the order date after shipment (reversed: %s)",
    async (reversed) => {
      const payment = orderMessage(ALICE, {
        subject: "order-payment",
        createdAt: firstDay.getTime() / 1000,
      });
      payment.tags.push(["amount", "1000"]);
      const receipt = orderMessage(ALICE, {
        subject: "order-receipt",
        createdAt: secondDay.getTime() / 1000,
      });
      const shipment = orderMessage(BOB, {
        subject: "shipping-info",
        status: "shipped",
        createdAt: shipmentDay.getTime() / 1000,
      });
      const nextOrder = orderMessage(ALICE, {
        subject: "order-payment",
        createdAt: secondDay.getTime() / 1000,
      });
      nextOrder.tags = nextOrder.tags.map((tag) =>
        tag[0] === "order" ? ["order", "another-order"] : tag
      );
      nextOrder.tags.push(["amount", "2000"]);
      const messages = [payment, receipt, nextOrder, shipment];
      const dates = [firstDay, secondDay].map((date) =>
        date.toLocaleDateString()
      );

      renderDashboard(BOB, reversed ? messages.reverse() : messages, {
        sellerOnly: true,
      });

      await screen.findByText("shipped");
      const [, newestRow, originalRow] = screen.getAllByRole("row");
      expect(newestRow).toHaveTextContent(dates[1]!);
      expect(originalRow).toHaveTextContent(dates[0]!);
      expect(screen.queryByText(shipmentDay.toLocaleDateString())).toBeNull();
      expect(jest.mocked(Line).mock.lastCall?.[0].data).toMatchObject({
        labels: dates,
        datasets: [{ data: [1000, 2000] }],
      });
      await waitFor(() => {
        expect(updateStatusCalls()).toContainEqual(
          expect.objectContaining({ status: "shipped", messageId: shipment.id })
        );
      });
    }
  );

  it.each([
    ["shipping-info", "shipped", "order-completed", "completed", false],
    ["shipping-info", "shipped", "order-completed", "completed", true],
    ["payment-change", "pending", "shipping-info", "shipped", false],
    ["payment-change", "pending", "shipping-info", "shipped", true],
  ])(
    "keeps the first available day for %s (%s) followed by %s (%s), reversed: %s",
    async (firstSubject, firstStatus, lastSubject, lastStatus, reversed) => {
      const first = orderMessage(
        firstSubject === "payment-change" ? ALICE : BOB,
        {
          subject: firstSubject,
          status: firstStatus,
          createdAt: firstDay.getTime() / 1000,
        }
      );
      const last = orderMessage(BOB, {
        subject: lastSubject,
        status: lastStatus,
        createdAt: shipmentDay.getTime() / 1000,
      });
      renderDashboard(BOB, reversed ? [last, first] : [first, last], {
        sellerOnly: true,
      });

      await screen.findByText(lastStatus);
      const date = firstDay.toLocaleDateString();
      expect(screen.getByRole("cell", { name: date })).toBeInTheDocument();
      expect(jest.mocked(Line).mock.lastCall?.[0].data.labels).toEqual([date]);
    }
  );
});

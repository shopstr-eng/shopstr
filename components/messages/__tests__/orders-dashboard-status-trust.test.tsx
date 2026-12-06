import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { getSatoshiValue } from "@getalby/lightning-tools";
import { Line } from "react-chartjs-2";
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
import {
  MAX_ORDER_IDS_PER_REQUEST,
  parseOrderIdList,
} from "@/utils/orders/order-id-list";

const fetchOrderParticipantsMock = jest.fn();

jest.mock("@/utils/db/order-participants-client", () => ({
  fetchOrderParticipants: (...args: unknown[]) =>
    fetchOrderParticipantsMock(...args),
}));

jest.mock("@/utils/nostr/nip98-auth", () => ({
  createNip98AuthorizationHeader: jest.fn(async () => "Nostr auth"),
}));

const publishReviewEventMock = jest.fn();

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  ...jest.requireActual("@/utils/nostr/nostr-helper-functions"),
  publishReviewEvent: (...args: unknown[]) => publishReviewEventMock(...args),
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
jest.mock("@/components/utility-components/claim-button", () => () => null);
jest.mock("@/components/display-product-modal", () => () => null);
jest.mock(
  "@/components/utility-components/address-change-modal",
  () => () => null
);

const ALICE = "a".repeat(64); // buyer
const BOB = "b".repeat(64); // seller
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
  } = {}
): NostrMessageEvent {
  messageCounter += 1;
  const tags: string[][] = [
    ["subject", options.subject ?? "order-info"],
    ["order", ORDER_ID],
    ["b", options.buyerTag ?? ALICE],
    ["item", PRODUCT_ADDRESS],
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
  }: {
    productReviewsData?: Map<string, Map<string, Map<string, string[][]>>>;
    productEvents?: NostrEvent[];
    sellerOnly?: boolean;
  } = {}
) {
  const chatsMap = new Map<string, NostrMessageEvent[]>([["chat", messages]]);
  return render(
    <SignerContext.Provider
      value={
        {
          signer: { getPubKey: async () => viewer, sign: jest.fn() },
          pubkey: viewer,
          npub: "npub",
          isLoggedIn: true,
        } as any
      }
    >
      <NostrContext.Provider value={{ nostr: {} } as any}>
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
          <ProductContext.Provider value={{ productEvents } as any}>
            <ChatsContext.Provider
              value={
                {
                  chatsMap,
                  isLoading: false,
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

  function payout(method: string, amount?: string) {
    const message = orderMessage(ALICE, { subject: "order-payment" });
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
    jest.mocked(getSatoshiValue).mockResolvedValue(1000);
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

  it("uses the update date when checkout history is unavailable", async () => {
    const shipment = orderMessage(BOB, {
      subject: "shipping-info",
      status: "shipped",
      createdAt: shipmentDay.getTime() / 1000,
    });
    renderDashboard(BOB, [shipment], { sellerOnly: true });

    expect(
      await screen.findByRole("cell", {
        name: shipmentDay.toLocaleDateString(),
      })
    ).toBeInTheDocument();
  });
});

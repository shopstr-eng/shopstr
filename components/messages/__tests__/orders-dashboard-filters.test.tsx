import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { getPublicKey } from "nostr-tools";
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
import type { NostrMessageEvent } from "@/utils/types/types";

const useHodlOrdersMock = jest.fn();

jest.mock("@/utils/hooks/use-hodl-orders", () => ({
  useHodlOrders: (...args: unknown[]) => useHodlOrdersMock(...args),
}));

jest.mock("@/utils/db/order-participants-client", () => ({
  fetchOrderParticipants: jest.fn(async () => ({})),
}));

jest.mock("@/utils/nostr/nip98-auth", () => ({
  createNip98AuthorizationHeader: jest.fn(async () => "Nostr auth"),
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

const ALICE = getPublicKey(new Uint8Array(32).fill(1));
const BOB = getPublicKey(new Uint8Array(32).fill(2));

describe("OrdersDashboard filters and CSV export", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useHodlOrdersMock.mockReturnValue({
      orders: [
        {
          paymentHash: "a".repeat(64),
          buyerPubkey: ALICE,
          sellerPubkey: BOB,
          amountSats: 5000,
          status: "open",
          fulfillmentStatus: null,
          createdAt: 1734700000,
          details: {
            productAddress: `30402:${BOB}:milk`,
            productTitle: "Raw Whole Milk",
            quantity: 1,
            fulfillment: { address: "100 Dairy Rd" },
          },
        },
        {
          paymentHash: "b".repeat(64),
          buyerPubkey: ALICE,
          sellerPubkey: BOB,
          amountSats: 3000,
          status: "accepted",
          fulfillmentStatus: "shipped",
          createdAt: 1734700100,
          details: {
            productAddress: `30402:${BOB}:butter`,
            productTitle: "Cultured Butter",
            quantity: 1,
            fulfillment: { address: "200 Churn Ln" },
          },
          fulfillmentUpdates: {
            tracking: "TRK-7788",
            carrier: "USPS",
          },
        },
      ],
      error: null,
      isLoading: false,
    });
  });

  function renderDashboard() {
    return render(
      <NostrContext.Provider value={{ nostr: {} as any }}>
        <SignerContext.Provider
          value={{
            signer: {} as any,
            pubkey: ALICE,
            npub: "npub1test",
            isLoggedIn: true,
          }}
        >
          <ProductContext.Provider value={{ productEvents: [] } as any}>
            <ReviewsContext.Provider
              value={
                {
                  merchantReviewsData: new Map(),
                  productReviewsData: new Map(),
                } as any
              }
            >
              <ChatsContext.Provider
                value={
                  {
                    chatsMap: new Map<string, NostrMessageEvent[]>(),
                    chatsData: [],
                    isLoading: false,
                    newOrderIds: new Set<string>(),
                    markAllMessagesAsRead: jest.fn(),
                    addNewlyCreatedMessageEvent: jest.fn(),
                  } as any
                }
              >
                <OrdersDashboard />
              </ChatsContext.Provider>
            </ReviewsContext.Provider>
          </ProductContext.Provider>
        </SignerContext.Provider>
      </NostrContext.Provider>
    );
  }

  it("filters by status chips and search input, shows empty-filtered state, and resets", async () => {
    const user = userEvent.setup();
    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText(/Raw Whole Milk x 1/)).toBeInTheDocument();
      expect(screen.getByText(/Cultured Butter x 1/)).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Shipped \(1\)/i }));
    expect(screen.queryByText(/Raw Whole Milk x 1/)).not.toBeInTheDocument();
    expect(screen.getByText(/Cultured Butter x 1/)).toBeInTheDocument();
    expect(screen.getByText("Showing 1 of 2 orders")).toBeInTheDocument();

    const searchInput = screen.getByLabelText("Search orders");
    await user.type(searchInput, "NOMATCH");
    expect(
      screen.getByText("No orders match your filters")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export CSV" })).toBeDisabled();

    const clearButtons = screen.getAllByRole("button", {
      name: "Clear filters",
    });
    await user.click(clearButtons[0]!);
    expect(screen.getByText(/Raw Whole Milk x 1/)).toBeInTheDocument();
    expect(screen.getByText(/Cultured Butter x 1/)).toBeInTheDocument();
    expect(screen.getByText("Showing 2 of 2 orders")).toBeInTheDocument();
  });

  it("exports filtered orders to CSV", async () => {
    const user = userEvent.setup();
    const createObjectUrlMock = jest.fn(() => "blob:orders-csv");
    const revokeObjectUrlMock = jest.fn();
    URL.createObjectURL = createObjectUrlMock;
    URL.revokeObjectURL = revokeObjectUrlMock;
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    renderDashboard();
    await waitFor(() => {
      expect(screen.getByText(/Cultured Butter x 1/)).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText("Search orders"), "TRK-7788");
    await user.click(screen.getByRole("button", { name: "Export CSV" }));

    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    const blobArg = (
      createObjectUrlMock.mock.calls as unknown[][]
    )[0]![0] as Blob;
    expect(blobArg).toBeInstanceOf(Blob);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:orders-csv");

    clickSpy.mockRestore();
  });
});

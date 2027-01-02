// components/messages/__tests__/chat-message.test.tsx

import React from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import "@testing-library/jest-dom";

import ChatMessage from "../chat-message";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { NostrMessageEvent } from "@/utils/types/types";
import { nip19 } from "nostr-tools";
import { getDecodedToken, getTokenMetadata } from "@cashu/cashu-ts";

// --- Mocking External Dependencies ---

const mockRouterReplace = jest.fn();
jest.mock("next/router", () => ({
  useRouter: jest.fn(() => ({
    replace: mockRouterReplace,
  })),
}));

jest.mock("nostr-tools", () => ({
  nip19: {
    decode: jest.fn(),
  },
}));
const mockNip19Decode = nip19.decode as jest.Mock;

jest.mock("@cashu/cashu-ts", () => ({
  getDecodedToken: jest.fn(),
  getTokenMetadata: jest.fn(),
}));
const mockGetDecodedToken = getDecodedToken as jest.Mock;
const mockGetTokenMetadata = getTokenMetadata as jest.Mock;

// Render ClaimButton as a <span> to prevent invalid nesting inside <p>
jest.mock("../../utility-components/claim-button", () => ({
  __esModule: true,
  default: ({ token }: { token: string }) => (
    <span data-testid="claim-button">{token}</span>
  ),
}));

jest.mock("@/utils/messages/utils", () => ({
  timeSinceMessageDisplayText: jest.fn(() => ({ dateTime: "5 minutes ago" })),
}));

const mockUserPubkey = "user_pubkey";
const mockChatPartnerPubkey = "partner_pubkey";

const baseMessageEvent: NostrMessageEvent = {
  id: "msg1",
  pubkey: mockChatPartnerPubkey,
  created_at: Math.floor(Date.now() / 1000),
  kind: 4,
  tags: [],
  content: "Hello world",
  sig: "",
  read: true,
};

/**
 * Renders the ChatMessage and returns both:
 *  - the RTL render helpers (container, getByText, etc.)
 *  - the mocked setter functions
 */
const renderComponent = (
  props: Omit<
    Partial<React.ComponentProps<typeof ChatMessage>>,
    "messageEvent"
  > & {
    messageEvent?: Partial<NostrMessageEvent>;
  }
) => {
  const mockSetters = {
    setBuyerPubkey: jest.fn(),
    setCanReview: jest.fn(),
    setProductAddress: jest.fn(),
    setOrderId: jest.fn(),
  };

  const messageEvent = { ...baseMessageEvent, ...props.messageEvent };

  const renderResult = render(
    <SignerContext.Provider
      value={{ pubkey: mockUserPubkey, signer: undefined }}
    >
      <ChatMessage
        index={0}
        currentChatPubkey={mockChatPartnerPubkey}
        {...mockSetters}
        {...props}
        messageEvent={messageEvent as NostrMessageEvent}
      />
    </SignerContext.Provider>
  );

  return { ...mockSetters, ...renderResult };
};

describe("ChatMessage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetTokenMetadata.mockReturnValue({ mint: "https://testmint.com" });
    // Suppress IndexedDB warning in tests
    jest.spyOn(console, "warn").mockImplementation(() => {});
    // Mock clipboard API
    Object.assign(navigator, {
      clipboard: {
        writeText: jest.fn().mockResolvedValue(undefined),
      },
    });
  });

  describe("Styling and Alignment", () => {
    test("aligns to the right for the current user's message", () => {
      const { container } = renderComponent({
        messageEvent: { pubkey: mockUserPubkey },
      });
      expect(container.firstChild).toHaveClass("justify-end");
    });

    test("aligns to the left for the chat partner's message", () => {
      const { container } = renderComponent({
        messageEvent: { pubkey: mockChatPartnerPubkey },
      });
      expect(container.firstChild).toHaveClass("justify-start");
    });
  });

  describe("Side Effects from Props", () => {
    test("calls setBuyerPubkey with decoded npub when present", () => {
      const decodedPubkey = "decoded_buyer_pubkey";
      mockNip19Decode.mockReturnValue({ type: "npub", data: decodedPubkey });
      const { setBuyerPubkey } = renderComponent({
        messageEvent: { content: "My pubkey is npub1abcde..." },
      });
      expect(mockNip19Decode).toHaveBeenCalledWith("npub1abcde");
      expect(setBuyerPubkey).toHaveBeenCalledWith(decodedPubkey);
    });

    test("calls setBuyerPubkey with empty string when no npub is present", () => {
      const { setBuyerPubkey } = renderComponent({
        messageEvent: { content: "Just a regular message" },
      });
      expect(setBuyerPubkey).toHaveBeenCalledWith("");
    });

    test("falls back to empty buyer pubkey when npub decoding fails", () => {
      mockNip19Decode.mockImplementation(() => {
        throw new Error("invalid npub");
      });
      const { setBuyerPubkey } = renderComponent({
        messageEvent: { content: "Broken npub npub1abcde..." },
      });
      expect(mockNip19Decode).toHaveBeenCalledWith("npub1abcde");
      expect(setBuyerPubkey).toHaveBeenCalledWith("");
    });

    test("calls setCanReview(true) for order-related subjects", () => {
      const { setCanReview } = renderComponent({
        messageEvent: { tags: [["subject", "order-receipt"]] },
      });
      expect(setCanReview).toHaveBeenCalledWith(true);
    });

    test("calls setProductAddress and setOrderId with values from tags", () => {
      const { setProductAddress, setOrderId } = renderComponent({
        messageEvent: {
          tags: [
            ["a", "product_address_123"],
            ["order", "order_id_456"],
          ],
        },
      });
      expect(setProductAddress).toHaveBeenCalledWith("product_address_123");
      expect(setOrderId).toHaveBeenCalledWith("order_id_456");
    });
  });

  describe("Content Rendering", () => {
    test("renders a simple text message", () => {
      renderComponent({ messageEvent: { content: "This is a test" } });
      expect(screen.getByText("This is a test")).toBeInTheDocument();
    });

    test("renders a clickable npub link that calls router.replace", () => {
      const npub = "npub1testtest";
      mockNip19Decode.mockReturnValue({ type: "npub", data: "decoded" });
      renderComponent({ messageEvent: { content: `Check out ${npub}` } });
      const link = screen.getByText(npub);
      expect(link).toBeInTheDocument();
      fireEvent.click(link);
      expect(mockRouterReplace).toHaveBeenCalledWith({
        pathname: "/orders",
        query: { pk: npub, isInquiry: true },
      });
    });

    test("does not render malformed npub text as a clickable link", () => {
      mockNip19Decode.mockImplementation(() => {
        throw new Error("invalid npub");
      });
      renderComponent({
        messageEvent: { content: "Broken npub npub1abcde" },
      });

      fireEvent.click(screen.getByText("Broken npub npub1abcde"));
      expect(mockRouterReplace).not.toHaveBeenCalled();
    });

    test("renders a ClaimButton and copy icon for a valid cashu token", () => {
      const token =
        "cashuAeyJUb2tlbiI6W3sicHJvb2ZzIjpbXSwibWludCI6Imh0dHBzOi8vODg4OC5nb";
      renderComponent({
        messageEvent: { content: `Here is your token: ${token}` },
      });
      expect(mockGetTokenMetadata).toHaveBeenCalledWith(token);
      expect(mockGetDecodedToken).not.toHaveBeenCalled();
      expect(screen.getByTestId("claim-button")).toHaveTextContent(token);
      expect(screen.getByText("Here is your token:")).toBeInTheDocument();
    });

    test("renders as plain text if cashu token is invalid", () => {
      const invalidToken = "cashuA_invalid_token";
      mockGetTokenMetadata.mockImplementation(() => {
        throw new Error("Invalid token");
      });
      renderComponent({
        messageEvent: { content: `This is fake: ${invalidToken}` },
      });
      expect(screen.queryByTestId("claim-button")).not.toBeInTheDocument();
      expect(
        screen.getByText(`This is fake: ${invalidToken}`)
      ).toBeInTheDocument();
    });

    test("renders a Zapsnag order card for a valid zapsnag_order JSON payload", () => {
      const payload = JSON.stringify({
        type: "zapsnag_order",
        orderId: "12345678-abcd-efgh",
        item: "item-1",
        shipping: {
          name: "Alice Satoshi",
          address: "123 Nostr Way",
          city: "Austin",
          state: "TX",
          zip: "78701",
          country: "US",
        },
      });
      renderComponent({ messageEvent: { content: payload } });

      expect(screen.getByText(/Zapsnag Order/i)).toBeInTheDocument();
      expect(screen.getByText("Alice Satoshi")).toBeInTheDocument();
      expect(screen.getByText("123 Nostr Way")).toBeInTheDocument();
      expect(screen.getByText("Austin, TX 78701")).toBeInTheDocument();
      expect(screen.getByText("US")).toBeInTheDocument();
      expect(screen.getByText("Order ID: 12345678...")).toBeInTheDocument();
    });

    test("renders a Zapsnag order card when optional shipping fields are omitted", () => {
      const payload = JSON.stringify({
        type: "zapsnag_order",
        orderId: "87654321-wxyz",
        shipping: {
          name: "Bob",
          address: "456 Lightning Blvd",
        },
      });
      renderComponent({ messageEvent: { content: payload } });

      expect(screen.getByText(/Zapsnag Order/i)).toBeInTheDocument();
      expect(screen.getByText("Bob")).toBeInTheDocument();
      expect(screen.getByText("456 Lightning Blvd")).toBeInTheDocument();
      expect(screen.getByText("Order ID: 87654321...")).toBeInTheDocument();
    });

    test.each([
      [
        "missing orderId",
        JSON.stringify({ type: "zapsnag_order", shipping: { name: "Alice" } }),
      ],
      [
        "non-string orderId",
        JSON.stringify({
          type: "zapsnag_order",
          orderId: 12345678,
          shipping: { name: "Alice" },
        }),
      ],
      [
        "blank orderId",
        JSON.stringify({
          type: "zapsnag_order",
          orderId: "   ",
          shipping: { name: "Alice" },
        }),
      ],
      [
        "non-object shipping",
        JSON.stringify({
          type: "zapsnag_order",
          orderId: "12345678-abcd",
          shipping: true,
        }),
      ],
      [
        "array shipping",
        JSON.stringify({
          type: "zapsnag_order",
          orderId: "12345678-abcd",
          shipping: ["Alice"],
        }),
      ],
      [
        "nested object in shipping field",
        JSON.stringify({
          type: "zapsnag_order",
          orderId: "12345678-abcd",
          shipping: {
            name: { bad: "object" },
            address: "123 Main",
          },
        }),
      ],
    ])(
      "falls back to plain text without crashing for malformed zapsnag_order (%s)",
      (_label, content) => {
        const { container } = renderComponent({ messageEvent: { content } });

        expect(screen.queryByText(/Zapsnag Order/i)).not.toBeInTheDocument();
        expect(container).toHaveTextContent(content, {
          normalizeWhitespace: false,
        });
      }
    );
  });

  describe("User Interactions", () => {
    test("copies token to clipboard and shows checkmark on icon click", async () => {
      jest.useFakeTimers();
      const token =
        "cashuAeyJUb2tlbiI6W3sicHJvb2ZzIjpbXSwibWludCI6Imh0dHBzOi8vODg4OC5nb";
      renderComponent({ messageEvent: { content: token } });

      const clipboardIcon = document.querySelector(".cursor-pointer");
      expect(clipboardIcon).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(clipboardIcon!);
      });

      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(token);
      expect(document.querySelector(".text-green-400")).toBeInTheDocument();

      act(() => {
        jest.advanceTimersByTime(2200);
      });

      expect(document.querySelector(".text-green-400")).not.toBeInTheDocument();
      expect(document.querySelector(".cursor-pointer")).toBeInTheDocument();

      jest.useRealTimers();
    });
  });
});

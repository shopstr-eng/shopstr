import React from "react";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import ChatPanel from "../chat-panel";
import {
  SignerContext,
  NostrContext,
} from "@/components/utility-components/nostr-context-provider";
import { ReviewsContext } from "@/utils/context/context";
import type { NostrMessageEvent } from "@/utils/types/types";
import * as nostrHelpers from "@/utils/nostr/nostr-helper-functions";
import * as giftWrapHelpers from "@/utils/nostr/gift-wrap";
import * as nostrTools from "nostr-tools";
import ChatMessage from "../chat-message";

jest.mock("@heroicons/react/24/outline", () => ({
  ...jest.requireActual("@heroicons/react/24/outline"),
  ArrowUturnLeftIcon: (props: any) => (
    <svg data-testid="ArrowUturnLeftIcon" {...props} />
  ),
}));

window.HTMLElement.prototype.scrollIntoView = jest.fn();

jest.mock("../chat-message");
const MockedChatMessage = ChatMessage as jest.Mock;

jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: ({ pubkey }: { pubkey: string }) => (
    <div data-testid="profile-dropdown">{pubkey}</div>
  ),
}));

jest.mock("@/utils/nostr/key-utilities", () => ({
  generateKeys: jest
    .fn()
    .mockResolvedValue({ npub: "mock-npub", nsec: "mock-nsec" }),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  publishReviewEvent: jest
    .fn()
    .mockResolvedValue({ id: "signed-review-id", created_at: 1700000000 }),
}));

jest.mock("@/utils/nostr/gift-wrap", () => ({
  constructGiftWrappedEvent: jest.fn().mockResolvedValue({}),
  constructMessageSeal: jest.fn().mockResolvedValue({}),
  constructMessageGiftWrap: jest.fn().mockResolvedValue({}),
  sendGiftWrappedMessageEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("nostr-tools", () => ({
  nip19: {
    decode: jest.fn((key) => ({
      data: key.includes("nsec") ? new Uint8Array([1, 2, 3]) : "decoded-pubkey",
    })),
  },
}));

const defaultProps = {
  handleGoBack: jest.fn(),
  handleSendMessage: jest.fn().mockResolvedValue(true),
  currentChatPubkey: "test-pubkey-1",
  chatsMap: new Map([
    [
      "test-pubkey-1",
      {
        decryptedChat: [
          {
            id: "msg1",
            pubkey: "test-pubkey-1",
            kind: 14,
            content: "Hello there",
            created_at: 1,
            sig: "sig1",
            tags: [],
            read: true,
          },
        ],
        unreadCount: 0,
      },
    ],
  ]),
  isSendingDMLoading: false,
  isPayment: false,
};

const mockSignerContext = {
  signer: {},
  pubkey: "user-pubkey",
  npub: "user-npub",
};
const mockNostrContext = { nostr: {} };
const mockReviewsContext = {
  reviewsData: new Map(),
  merchantReviewsData: new Map(),
  updateProductReviewsData: jest.fn(),
  updateMerchantReviewsData: jest.fn(),
};

const renderComponent = async (props = {}, context = {}) => {
  const finalProps = { ...defaultProps, ...props };
  const finalContext = { ...mockReviewsContext, ...context };

  await act(async () => {
    render(
      <NostrContext.Provider value={mockNostrContext as any}>
        <SignerContext.Provider value={mockSignerContext as any}>
          <ReviewsContext.Provider value={finalContext as any}>
            <ChatPanel {...finalProps} />
          </ReviewsContext.Provider>
        </SignerContext.Provider>
      </NostrContext.Provider>
    );
  });
};

describe("ChatPanel Component", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    MockedChatMessage.mockImplementation((props: any) => (
      <div data-testid={`chat-message-${props.messageEvent.id}`}>
        {props.messageEvent.content}
      </div>
    ));
    (nostrTools.nip19.decode as jest.Mock).mockImplementation((key) => ({
      data: key.includes("nsec") ? new Uint8Array([1, 2, 3]) : "decoded-pubkey",
    }));
  });

  describe("Initial Rendering and Basic UI", () => {
    it('should render "No chat selected" when no pubkey is provided', async () => {
      await renderComponent({ currentChatPubkey: "" });
      expect(screen.getByText(/No chat selected/i)).toBeInTheDocument();
    });

    it("should call handleGoBack when the back arrow is clicked", async () => {
      await renderComponent();
      const backButton = screen.getByTestId("ArrowUturnLeftIcon");
      await userEvent.click(backButton);
      expect(defaultProps.handleGoBack).toHaveBeenCalledTimes(1);
    });
  });

  describe("Standard Messaging", () => {
    it("should not send message on Enter key if input is empty", async () => {
      await renderComponent();
      const input = screen.getByPlaceholderText(/Type your message/i);
      await userEvent.type(input, "{enter}");
      expect(defaultProps.handleSendMessage).not.toHaveBeenCalled();
    });

    it("should send a message by pressing the Enter key", async () => {
      await renderComponent();
      const input = screen.getByPlaceholderText(/Type your message/i);
      await userEvent.type(input, "Hello, world!{enter}");
      await waitFor(() => {
        expect(defaultProps.handleSendMessage).toHaveBeenCalledWith(
          "Hello, world!"
        );
      });
      expect(input).toHaveValue("");
    });

    it("keeps the text in the input when sending fails", async () => {
      const handleSendMessage = jest.fn().mockResolvedValue(false);
      await renderComponent({ handleSendMessage });
      const input = screen.getByPlaceholderText("Type your message...");
      await userEvent.type(input, "Is this still available?{enter}");

      expect(handleSendMessage).toHaveBeenCalledWith(
        "Is this still available?"
      );
      expect(input).toHaveValue("Is this still available?");
    });

    it("should send a message by clicking the send button", async () => {
      await renderComponent();
      const input = screen.getByPlaceholderText(/Type your message/i);
      const sendButton = screen.getByRole("button", { name: /Send/i });

      await userEvent.type(input, "This is a test");
      await userEvent.click(sendButton);

      await waitFor(() => {
        expect(defaultProps.handleSendMessage).toHaveBeenCalledWith(
          "This is a test"
        );
      });
      expect(input).toHaveValue("");
    });
  });

  describe("Payment Context - Shipping", () => {
    beforeEach(() => {
      MockedChatMessage.mockImplementation((props: any) => {
        React.useEffect(() => {
          props.setBuyerPubkey("mock-buyer-pubkey");
          const tags: string[][] = props.messageEvent.tags;
          props.setOrderId(tags.find(([tag]) => tag === "order")?.[1] ?? "");
          props.setProductAddress(
            tags.find(([tag]) => tag === "item")?.[1] ?? ""
          );
        }, []);
        return (
          <div data-testid={`chat-message-${props.messageEvent.id}`}>
            {props.messageEvent.content}
          </div>
        );
      });
    });

    it("sends the selected order's checkout quantity in shipping and completion messages", async () => {
      const productAddress = "30402:merchant:listing";
      function makeOrderMessage(
        id: string,
        subject: string,
        orderId: string,
        quantity: string
      ): NostrMessageEvent {
        return {
          id,
          pubkey: "test-pubkey-1",
          kind: 14,
          content: "Order update",
          created_at: 1,
          sig: "sig",
          read: true,
          tags: [
            ["subject", subject],
            ["order", orderId],
            ["item", productAddress, quantity],
          ],
        };
      }
      const legacyShipment = makeOrderMessage(
        "3",
        "shipping-info",
        "order-1",
        "1"
      );
      legacyShipment.tags.push(["carrier", "UPS"], ["tracking", "12345XYZ"]);
      await renderComponent({
        isPayment: true,
        chatsMap: new Map([
          [
            "test-pubkey-1",
            {
              decryptedChat: [
                makeOrderMessage("1", "order-payment", "order-1", "3"),
                makeOrderMessage("2", "order-payment", "order-2", "8"),
                legacyShipment,
              ],
              unreadCount: 0,
            },
          ],
        ]),
      });

      await userEvent.click(
        await screen.findByRole("button", { name: /Send Shipping Info/i })
      );
      await userEvent.type(
        screen.getByLabelText(/Expected Delivery Time/i),
        "5"
      );
      await userEvent.type(screen.getByLabelText(/Shipping Carrier/i), "UPS");
      await userEvent.type(
        screen.getByLabelText(/Tracking Number/i),
        "12345XYZ"
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Confirm Shipping/i })
      );
      await waitFor(() =>
        expect(
          giftWrapHelpers.sendGiftWrappedMessageEvent
        ).toHaveBeenCalledTimes(1)
      );
      await userEvent.click(
        await screen.findByRole("button", { name: /Mark as Completed/i })
      );
      await waitFor(() =>
        expect(
          giftWrapHelpers.sendGiftWrappedMessageEvent
        ).toHaveBeenCalledTimes(2)
      );

      for (const subject of ["shipping-info", "order-completed"]) {
        expect(giftWrapHelpers.constructGiftWrappedEvent).toHaveBeenCalledWith(
          expect.anything(),
          "mock-buyer-pubkey",
          expect.any(String),
          subject,
          expect.objectContaining({
            productAddress,
            orderId: "order-1",
            quantity: 3,
          })
        );
      }
    });

    it("should block completion when shipping info is incomplete", async () => {
      await renderComponent(
        {
          isPayment: true,
          chatsMap: new Map([
            [
              "test-pubkey-1",
              {
                decryptedChat: [
                  {
                    id: "shipping-msg-1",
                    pubkey: "test-pubkey-1",
                    kind: 14,
                    content: "Shipping update",
                    created_at: 1,
                    sig: "sig-shipping",
                    read: true,
                    tags: [
                      ["subject", "shipping-info"],
                      ["carrier", "UPS"],
                    ],
                  },
                ],
                unreadCount: 0,
              },
            ],
          ]),
        },
        {}
      );

      await userEvent.click(
        await screen.findByRole("button", { name: /Mark as Completed/i })
      );

      expect(
        await screen.findByText(/Missing shipping fields: tracking/i)
      ).toBeInTheDocument();
    });

    it("should dismiss the failure modal when closed", async () => {
      await renderComponent(
        {
          isPayment: true,
          chatsMap: new Map([
            [
              "test-pubkey-1",
              {
                decryptedChat: [
                  {
                    id: "shipping-msg-2",
                    pubkey: "test-pubkey-1",
                    kind: 14,
                    content: "Shipping update",
                    created_at: 1,
                    sig: "sig-shipping-2",
                    read: true,
                    tags: [
                      ["subject", "shipping-info"],
                      ["carrier", "FedEx"],
                    ],
                  },
                ],
                unreadCount: 0,
              },
            ],
          ]),
        },
        {}
      );

      await userEvent.click(
        await screen.findByRole("button", { name: /Mark as Completed/i })
      );

      const errorText = await screen.findByText(
        /Missing shipping fields: tracking/i
      );
      expect(errorText).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: /close/i }));

      await waitFor(() => {
        expect(
          screen.queryByText(/Missing shipping fields: tracking/i)
        ).not.toBeInTheDocument();
      });
    });

    it("should allow completion when no shipping info message exists", async () => {
      await renderComponent(
        {
          isPayment: true,
          chatsMap: new Map([
            [
              "test-pubkey-1",
              {
                decryptedChat: [
                  {
                    id: "order-msg-1",
                    pubkey: "test-pubkey-1",
                    kind: 14,
                    content: "Order placed",
                    created_at: 1,
                    sig: "sig-1",
                    read: true,
                    tags: [["subject", "order-info"]],
                  },
                ],
                unreadCount: 0,
              },
            ],
          ]),
        },
        {}
      );

      await userEvent.click(
        await screen.findByRole("button", { name: /Mark as Completed/i })
      );

      await waitFor(() => {
        expect(giftWrapHelpers.constructGiftWrappedEvent).toHaveBeenCalledWith(
          expect.anything(),
          "mock-buyer-pubkey",
          expect.stringContaining("has been completed"),
          "order-completed",
          expect.objectContaining({
            status: "completed",
          })
        );
      });
    });

    const submitShippingForm = async (deliveryTime = "5") => {
      await userEvent.click(
        await screen.findByRole("button", { name: /Send Shipping Info/i })
      );
      await userEvent.type(
        await screen.findByLabelText(/Expected Delivery Time/i),
        deliveryTime
      );
      await userEvent.type(screen.getByLabelText(/Shipping Carrier/i), "UPS");
      await userEvent.type(
        screen.getByLabelText(/Tracking Number/i),
        "12345XYZ"
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Confirm Shipping/i })
      );
    };

    it("sends the buyer a shipped order update and then closes the form", async () => {
      await renderComponent({ isPayment: true });
      await submitShippingForm();

      await waitFor(() => {
        expect(giftWrapHelpers.sendGiftWrappedMessageEvent).toHaveBeenCalled();
      });
      expect(giftWrapHelpers.constructGiftWrappedEvent).toHaveBeenCalledWith(
        "decoded-pubkey",
        "mock-buyer-pubkey",
        expect.stringContaining("UPS tracking number is: 12345XYZ"),
        "shipping-info",
        expect.objectContaining({
          type: 4,
          status: "shipped",
          isOrder: true,
          carrier: "UPS",
          tracking: "12345XYZ",
        })
      );
      await waitFor(() => {
        expect(
          screen.queryByRole("button", { name: /Confirm Shipping/i })
        ).not.toBeInTheDocument();
      });
    });

    it.each(["-2", "1e9"])(
      "refuses delivery time %s and sends nothing to the buyer",
      async (value) => {
        await renderComponent({ isPayment: true });
        await submitShippingForm(value);

        expect(
          await screen.findByText(
            "Enter a delivery estimate that gives a valid arrival date."
          )
        ).toBeInTheDocument();
        expect(
          giftWrapHelpers.constructGiftWrappedEvent
        ).not.toHaveBeenCalled();
        expect(
          giftWrapHelpers.sendGiftWrappedMessageEvent
        ).not.toHaveBeenCalled();
        expect(
          screen.getByRole("button", { name: /Confirm Shipping/i })
        ).toBeInTheDocument();
      }
    );

    it("keeps a fractional delivery time in the ETA instead of truncating it", async () => {
      const now = Date.UTC(2026, 11, 12, 12, 0, 0);
      const nowSpy = jest.spyOn(Date, "now").mockReturnValue(now);
      try {
        await renderComponent({ isPayment: true });
        await submitShippingForm("1.5");

        await waitFor(() => {
          expect(
            giftWrapHelpers.constructGiftWrappedEvent
          ).toHaveBeenCalledWith(
            "decoded-pubkey",
            "mock-buyer-pubkey",
            expect.stringContaining("expected to arrive on"),
            "shipping-info",
            expect.objectContaining({ eta: now / 1000 + 36 * 60 * 60 })
          );
        });
      } finally {
        nowSpy.mockRestore();
      }
    });

    it("keeps the shipping form open when sending the update fails", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      (
        giftWrapHelpers.sendGiftWrappedMessageEvent as jest.Mock
      ).mockRejectedValueOnce(new Error("Nostr error"));

      await renderComponent({ isPayment: true });
      await submitShippingForm();

      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled();
      });
      expect(
        screen.getByRole("button", { name: /Confirm Shipping/i })
      ).toBeInTheDocument();
      consoleErrorSpy.mockRestore();
    });

    it("should gracefully handle errors on shipping form submission", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      (
        giftWrapHelpers.sendGiftWrappedMessageEvent as jest.Mock
      ).mockRejectedValueOnce(new Error("Nostr error"));

      await renderComponent({ isPayment: true });
      await userEvent.click(
        await screen.findByRole("button", { name: /Send Shipping Info/i })
      );

      const deliveryInput = await screen.findByLabelText(
        /Expected Delivery Time/i
      );
      await userEvent.type(deliveryInput, "5");
      await userEvent.type(screen.getByLabelText(/Shipping Carrier/i), "UPS");
      await userEvent.type(
        screen.getByLabelText(/Tracking Number/i),
        "12345XYZ"
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Confirm Shipping/i })
      );

      await waitFor(() => {
        expect(console.error).toHaveBeenCalledWith(new Error("Nostr error"));
      });
      consoleErrorSpy.mockRestore();
    });

    it("should handle errors during gift wrap construction", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      (
        giftWrapHelpers.constructGiftWrappedEvent as jest.Mock
      ).mockRejectedValueOnce(new Error("Construction failed"));

      await renderComponent({ isPayment: true });
      await userEvent.click(
        await screen.findByRole("button", { name: /Send Shipping Info/i })
      );

      await userEvent.type(
        await screen.findByLabelText(/Expected Delivery Time/i),
        "3"
      );
      await userEvent.type(screen.getByLabelText(/Shipping Carrier/i), "FedEx");
      await userEvent.type(
        screen.getByLabelText(/Tracking Number/i),
        "98765ABC"
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Confirm Shipping/i })
      );

      await waitFor(() => {
        expect(console.error).toHaveBeenCalledWith(
          new Error("Construction failed")
        );
      });
      consoleErrorSpy.mockRestore();
    });

    it("should handle errors if nostr key decoding fails", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      (nostrTools.nip19.decode as jest.Mock).mockImplementationOnce(() => {
        throw new Error("Decode failed");
      });

      await renderComponent({ isPayment: true });
      await userEvent.click(
        await screen.findByRole("button", { name: /Send Shipping Info/i })
      );

      await userEvent.type(
        await screen.findByLabelText(/Expected Delivery Time/i),
        "1"
      );
      await userEvent.type(screen.getByLabelText(/Shipping Carrier/i), "DHL");
      await userEvent.type(screen.getByLabelText(/Tracking Number/i), "55555");
      await userEvent.click(
        screen.getByRole("button", { name: /Confirm Shipping/i })
      );

      await waitFor(() => {
        expect(console.error).toHaveBeenCalledWith(new Error("Decode failed"));
      });
      consoleErrorSpy.mockRestore();
    }, 10000);
  });

  describe("Payment Context - Review", () => {
    beforeEach(() => {
      MockedChatMessage.mockImplementation((props: any) => {
        React.useEffect(() => {
          props.setBuyerPubkey("mock-buyer-pubkey");
          props.setProductAddress("30402:merchant-pubkey:dTag");
          props.setCanReview(true);
        }, []);
        return (
          <div data-testid={`chat-message-${props.messageEvent.id}`}>
            {props.messageEvent.content}
          </div>
        );
      });
    });

    it("should submit a review with the rated traits only", async () => {
      const updateProductReviewsData = jest.fn();
      await renderComponent({ isPayment: true }, { updateProductReviewsData });
      await userEvent.click(
        await screen.findByRole("button", { name: /Leave a Review/i })
      );

      const commentTextarea = await screen.findByPlaceholderText(
        /What should other buyers know/i
      );
      await userEvent.click(screen.getByRole("button", { name: "Good" }));
      await userEvent.click(
        screen.getByRole("button", { name: "Quality: good" })
      );
      await userEvent.click(
        screen.getByRole("button", { name: "As described: good" })
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Delivery: not good" })
      );

      await userEvent.type(commentTextarea, "Excellent experience!");
      await userEvent.click(
        screen.getByRole("button", { name: /Post review/i })
      );

      const tags = [
        ["d", "a:30402:merchant-pubkey:dTag"],
        ["rating", "1", "thumb"],
        ["rating", "1", "quality"],
        ["rating", "1", "accuracy"],
        ["rating", "0", "delivery"],
      ];
      await waitFor(() => {
        expect(nostrHelpers.publishReviewEvent).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          "Excellent experience!",
          tags
        );
      });
      // The review is stored under the product's real seller and d tag, with
      // its comment.
      await waitFor(() =>
        expect(updateProductReviewsData).toHaveBeenCalledWith(
          "merchant-pubkey",
          "dTag",
          new Map([
            [
              "user-pubkey",
              [
                ["comment", "Excellent experience!"],
                ["created_at", "1700000000"],
                ["event_id", "signed-review-id"],
                ...tags,
              ],
            ],
          ])
        )
      );
    });

    it("should submit a review with a thumbs-down vote", async () => {
      await renderComponent({ isPayment: true });
      await userEvent.click(
        await screen.findByRole("button", { name: /Leave a Review/i })
      );

      await userEvent.click(screen.getByRole("button", { name: "Not good" }));
      await userEvent.type(
        screen.getByPlaceholderText(/What should other buyers know/i),
        "Bad experience."
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Post review/i })
      );

      await waitFor(() => {
        expect(nostrHelpers.publishReviewEvent).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          "Bad experience.",
          expect.arrayContaining([["rating", "0", "thumb"]])
        );
      });
    });

    it("should add a new merchant to context if it does not exist", async () => {
      const newMerchantContext = {
        merchantReviewsData: new Map(),
        updateMerchantReviewsData: jest.fn(),
      };

      await renderComponent({ isPayment: true }, newMerchantContext);
      await userEvent.click(
        await screen.findByRole("button", { name: /Leave a Review/i })
      );

      await screen.findByPlaceholderText(/What should other buyers know/i);
      await userEvent.click(screen.getByRole("button", { name: "Good" }));
      await userEvent.type(
        screen.getByPlaceholderText(/What should other buyers know/i),
        "First time review"
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Post review/i })
      );

      await waitFor(() => {
        expect(newMerchantContext.updateMerchantReviewsData).toHaveBeenCalled();
        const callArgs =
          newMerchantContext.updateMerchantReviewsData.mock.calls[0];
        expect(callArgs[0]).toBe("merchant-pubkey");
        expect(callArgs[1]).toEqual(expect.any(Array));
        expect(callArgs[1].length).toBe(1);
      });
    });

    it("should update an existing merchant in context when a new review is added", async () => {
      const existingMerchantContext = {
        merchantReviewsData: new Map([
          ["merchant-pubkey", [[50, 50, 50, 50, 50]]],
        ]), // Pre-existing score
        updateMerchantReviewsData: jest.fn(),
      };

      await renderComponent({ isPayment: true }, existingMerchantContext);
      await userEvent.click(
        await screen.findByRole("button", { name: /Leave a Review/i })
      );

      await userEvent.click(screen.getByRole("button", { name: "Good" }));
      await userEvent.type(
        screen.getByPlaceholderText(/What should other buyers know/i),
        "Another great review"
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Post review/i })
      );

      await waitFor(() => {
        expect(
          existingMerchantContext.updateMerchantReviewsData
        ).toHaveBeenCalled();
        const callArgs =
          existingMerchantContext.updateMerchantReviewsData.mock.calls[0];
        expect(callArgs[0]).toBe("merchant-pubkey");
        expect(callArgs[1].length).toBe(2);
      });
    });

    it("should handle errors on review submission", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      (nostrHelpers.publishReviewEvent as jest.Mock).mockRejectedValueOnce(
        new Error("Review failed")
      );

      await renderComponent({ isPayment: true });
      await userEvent.click(
        await screen.findByRole("button", { name: /Leave a Review/i })
      );

      await screen.findByPlaceholderText(/What should other buyers know/i);
      await userEvent.click(screen.getByRole("button", { name: "Good" }));
      await userEvent.type(
        screen.getByPlaceholderText(/What should other buyers know/i),
        "This will fail"
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Post review/i })
      );

      await waitFor(() => {
        expect(console.error).toHaveBeenCalledWith(
          "Error submitting review:",
          new Error("Review failed")
        );
      });
      consoleErrorSpy.mockRestore();
    });
  });
});

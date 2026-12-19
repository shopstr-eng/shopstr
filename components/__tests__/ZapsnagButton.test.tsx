import React from "react";
import {
  render,
  screen,
  fireEvent,
  act,
  waitFor,
} from "@testing-library/react";
import ZapsnagButton, { clearSellerZapContextCache } from "../ZapsnagButton";
import {
  NostrContext,
  NWCContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import * as nostrHelpers from "@/utils/nostr/nostr-helper-functions";
import * as giftWrapHelpers from "@/utils/nostr/gift-wrap";
import * as zapValidator from "@/utils/nostr/zap-validator";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import { parseZapsnagNote } from "@/utils/parsers/zapsnag-parser";
import { LightningAddress } from "@getalby/lightning-tools";

jest.mock("@heroui/react", () => ({
  Button: ({
    onClick,
    children,
    isDisabled,
    isLoading,
    startContent,
    className,
  }: any) => (
    <button
      onClick={onClick}
      disabled={isDisabled || isLoading}
      className={className}
      data-testid={isLoading ? "loading-button" : "nextui-button"}
    >
      {startContent} {children}
    </button>
  ),
  Modal: ({ isOpen, children }: any) =>
    isOpen ? <div data-testid="modal">{children}</div> : null,
  ModalContent: ({ children }: any) => <div>{children}</div>,
  ModalHeader: ({ children }: any) => <h1>{children}</h1>,
  ModalBody: ({ children }: any) => <div>{children}</div>,
  Input: ({ label, value, onValueChange, placeholder }: any) => (
    <input
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    />
  ),
  useDisclosure: () => {
    const [isOpen, setIsOpen] = React.useState(false);
    return {
      isOpen,
      onOpen: () => setIsOpen(true),
      onClose: () => setIsOpen(false),
      onOpenChange: setIsOpen,
    };
  },
}));

jest.mock("@heroicons/react/24/outline", () => ({
  BoltIcon: () => <span data-testid="bolt-icon">⚡</span>,
}));

const mockLightningAddressInstances: any[] = [];
const mockGetSatoshiValue = jest.fn();

jest.mock("@getalby/lightning-tools", () => {
  return {
    LightningAddress: jest.fn().mockImplementation(() => {
      const instance = {
        nostrPubkey: "lnurl-provider-pubkey",
        fetch: jest.fn().mockResolvedValue(true),
        zap: jest.fn().mockResolvedValue({ preimage: "test-preimage" }),
      };
      mockLightningAddressInstances.push(instance);
      return instance;
    }),
    getSatoshiValue: (...args: unknown[]) => mockGetSatoshiValue(...args),
  };
});

jest.mock("@getalby/sdk", () => ({
  NostrWebLNProvider: jest.fn().mockImplementation(() => ({
    enable: jest.fn().mockResolvedValue(true),
  })),
  webln: {
    NostrWebLNProvider: jest.fn().mockImplementation(() => ({
      enable: jest.fn().mockResolvedValue(true),
    })),
  },
}));

jest.mock("nostr-tools", () => ({
  generateSecretKey: jest.fn().mockReturnValue(new Uint8Array([1, 2, 3])),
  getPublicKey: jest.fn().mockReturnValue("ephemeral-pubkey-hex"),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getLocalStorageData: jest.fn(),
  getStoredRelays: jest.fn(() => []),
}));

jest.mock("@/utils/nostr/gift-wrap", () => ({
  constructGiftWrappedEvent: jest.fn(),
  constructMessageSeal: jest.fn(),
  constructMessageGiftWrap: jest.fn(),
  sendGiftWrappedMessageEvent: jest.fn(),
}));

jest.mock("@/utils/nostr/zap-validator", () => ({
  validateZapReceipt: jest.fn(),
  validateSingleReceipt: jest.fn(),
}));

Object.defineProperty(global, "crypto", {
  value: {
    randomUUID: () => "1234-order-id",
  },
});

const mockProduct = {
  id: "item-123",
  title: "Test Product",
  price: 100,
  pubkey: "seller-pubkey",
  images: [],
  createdAt: 1630000000,
  summary: "Test Summary",
  publishedAt: "1630000000",
  categories: [],
  location: "Internet",
  currency: "sats",
  totalCost: 100,
};

const flashSaleNote = {
  id: mockProduct.id,
  pubkey: mockProduct.pubkey,
  created_at: mockProduct.createdAt,
  kind: 1,
  tags: [
    ["t", "zapsnag"],
    ["t", "shopstr-zapsnag"],
    ["d", "zapsnag"],
  ],
  content: "Test Product\n\nPrice: 100 sats\n\n#zapsnag",
  sig: "test-signature",
};

const LNURL_NOSTR_PUBKEY = "lnurl-provider-pubkey";
const mockSigner = { signEvent: jest.fn() };
const mockNostrManager = { fetch: jest.fn() };

const renderComponent = (
  contextOverrides = {},
  product: ProductData = mockProduct
) => {
  const defaultContext = {
    nostrContext: { nostr: mockNostrManager },
    signerContext: {
      signer: mockSigner,
      isLoggedIn: true,
      pubkey: "buyer-pubkey",
    },
    nwcContext: {
      nwcString: null,
      hasStoredConnection: false,
      ensureUnlocked: jest.fn(),
    },
    ...contextOverrides,
  };

  return render(
    <NostrContext.Provider value={defaultContext.nostrContext as any}>
      <NWCContext.Provider value={defaultContext.nwcContext as any}>
        <SignerContext.Provider value={defaultContext.signerContext as any}>
          <ZapsnagButton product={product} />
        </SignerContext.Provider>
      </NWCContext.Provider>
    </NostrContext.Provider>
  );
};

describe("ZapsnagButton Component", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .mocked(zapValidator.validateSingleReceipt)
      .mockReset()
      .mockReturnValue({ valid: true, amountSats: 100, errors: [] });
    clearSellerZapContextCache();
    mockLightningAddressInstances.length = 0;
    mockNostrManager.fetch.mockReset();
    mockSigner.signEvent.mockReset();
    window.alert = jest.fn();

    (LightningAddress as unknown as jest.Mock).mockImplementation(() => {
      const instance = {
        nostrPubkey: LNURL_NOSTR_PUBKEY,
        fetch: jest.fn().mockResolvedValue(true),
        zap: jest.fn().mockResolvedValue({ preimage: "test-preimage" }),
      };
      mockLightningAddressInstances.push(instance);
      return instance;
    });

    Storage.prototype.getItem = jest.fn(() => null);
    Storage.prototype.setItem = jest.fn();

    (nostrHelpers.getLocalStorageData as jest.Mock).mockReturnValue({
      nwcString: null,
      relays: ["wss://relay.test"],
    });

    (window as any).webln = {
      enable: jest.fn().mockResolvedValue(true),
      sendPayment: jest.fn(),
    };
  });

  test("offers checkout without a stock limit when the note has no quantity", () => {
    renderComponent({}, parseZapsnagNote(flashSaleNote));

    expect(
      screen.getByRole("button", { name: /Zap to Buy \(100 sats\)/ })
    ).toBeEnabled();
    expect(mockNostrManager.fetch).not.toHaveBeenCalled();
  });

  test("opens modal when clicked", () => {
    renderComponent();
    fireEvent.click(screen.getByText(/Zap to Buy/i));
    expect(screen.getByText(/Zapsnag: Test Product/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Full Name")).toBeInTheDocument();
  });

  test("pre-fills form from localStorage if available", () => {
    const savedInfo = {
      name: "John Doe",
      address: "123 Main St",
      city: "Bitcoin City",
      state: "BTC",
      zip: "21000",
      country: "El Salvador",
    };
    (localStorage.getItem as jest.Mock).mockReturnValue(
      JSON.stringify(savedInfo)
    );

    renderComponent();
    fireEvent.click(screen.getByText(/Zap to Buy/i));

    expect((screen.getByLabelText("Full Name") as HTMLInputElement).value).toBe(
      "John Doe"
    );
    expect((screen.getByLabelText("City") as HTMLInputElement).value).toBe(
      "Bitcoin City"
    );
  });

  test("disables confirm button if form is invalid", () => {
    renderComponent();
    fireEvent.click(screen.getByText(/Zap to Buy/i));

    const confirmBtn = screen.getByText("Confirm & Zap").closest("button");
    expect(confirmBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "User" },
    });
    expect(confirmBtn).toBeDisabled();
  });

  test("enables confirm button when form is valid", () => {
    renderComponent();
    fireEvent.click(screen.getByText(/Zap to Buy/i));

    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "User" },
    });
    fireEvent.change(screen.getByLabelText("Street Address"), {
      target: { value: "123 St" },
    });
    fireEvent.change(screen.getByLabelText("City"), {
      target: { value: "City" },
    });
    fireEvent.change(screen.getByLabelText("Postal / Zip Code"), {
      target: { value: "00000" },
    });
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "US" },
    });

    const confirmBtn = screen.getByText("Confirm & Zap").closest("button");
    expect(confirmBtn).not.toBeDisabled();
  });

  test("shows alert if user is not logged in", () => {
    renderComponent({
      signerContext: { isLoggedIn: false, signer: null, pubkey: null },
    });

    fireEvent.click(screen.getByText(/Zap to Buy/i));

    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "User" },
    });
    fireEvent.change(screen.getByLabelText("Street Address"), {
      target: { value: "123 St" },
    });
    fireEvent.change(screen.getByLabelText("City"), {
      target: { value: "City" },
    });
    fireEvent.change(screen.getByLabelText("Postal / Zip Code"), {
      target: { value: "00000" },
    });
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "US" },
    });

    fireEvent.click(screen.getByText("Confirm & Zap"));

    expect(window.alert).toHaveBeenCalledWith("Please sign in to purchase.");
  });

  test("handles full purchase flow successfully", async () => {
    const dateNowSpy = jest.spyOn(Date, "now").mockReturnValue(1700000000000);

    mockNostrManager.fetch.mockResolvedValueOnce([
      {
        created_at: 100,
        content: JSON.stringify({ lud16: "seller@alby.com" }),
      },
    ]);

    const giftWrapEvent = { id: "gift-wrap-event" };
    const sealEvent = { id: "seal-event" };
    const finalEvent = { id: "final-event" };

    (
      giftWrapHelpers.constructGiftWrappedEvent as jest.Mock
    ).mockResolvedValueOnce(giftWrapEvent);
    (giftWrapHelpers.constructMessageSeal as jest.Mock).mockResolvedValueOnce(
      sealEvent
    );
    (
      giftWrapHelpers.constructMessageGiftWrap as jest.Mock
    ).mockResolvedValueOnce(finalEvent);
    (
      giftWrapHelpers.sendGiftWrappedMessageEvent as jest.Mock
    ).mockResolvedValueOnce(undefined);

    (zapValidator.validateZapReceipt as jest.Mock).mockResolvedValue({
      valid: true,
      amountSats: 100,
      payerPubkey: "buyer-pubkey",
      receiptId: "receipt-id",
      errors: [],
    });

    renderComponent();

    fireEvent.click(screen.getByText(/Zap to Buy/i));
    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "Buyer" },
    });
    fireEvent.change(screen.getByLabelText("Street Address"), {
      target: { value: "Road" },
    });
    fireEvent.change(screen.getByLabelText("City"), {
      target: { value: "Town" },
    });
    fireEvent.change(screen.getByLabelText("Postal / Zip Code"), {
      target: { value: "123" },
    });
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "US" },
    });

    const confirmBtn = screen.getByText("Confirm & Zap");
    await act(async () => {
      fireEvent.click(confirmBtn);
    });

    expect(mockNostrManager.fetch).toHaveBeenCalledTimes(1);
    expect(mockNostrManager.fetch).toHaveBeenCalledWith([
      {
        kinds: [0],
        authors: [mockProduct.pubkey],
      },
    ]);

    expect(giftWrapHelpers.constructGiftWrappedEvent).toHaveBeenCalledTimes(1);
    const giftWrapCall = (
      giftWrapHelpers.constructGiftWrappedEvent as jest.Mock
    ).mock.calls[0];
    expect(giftWrapCall).toEqual(
      expect.arrayContaining([
        "buyer-pubkey",
        "seller-pubkey",
        expect.any(String),
        "zapsnag-order",
        expect.objectContaining({ isOrder: true, orderId: "1234-order-id" }),
      ])
    );
    expect(JSON.parse(giftWrapCall[2] as string)).toEqual({
      type: "zapsnag_order",
      orderId: "1234-order-id",
      item: mockProduct.id,
      shipping: {
        name: "Buyer",
        address: "Road",
        unit: "",
        city: "Town",
        state: "",
        zip: "123",
        country: "US",
      },
    });

    expect(giftWrapHelpers.constructMessageSeal).toHaveBeenCalledWith(
      mockSigner,
      giftWrapEvent,
      "buyer-pubkey",
      "seller-pubkey"
    );
    expect(giftWrapHelpers.constructMessageGiftWrap).toHaveBeenCalledWith(
      sealEvent,
      "ephemeral-pubkey-hex",
      expect.any(Uint8Array),
      "seller-pubkey"
    );
    expect(
      Array.from(
        (giftWrapHelpers.constructMessageGiftWrap as jest.Mock).mock.calls[0][2]
      )
    ).toEqual([1, 2, 3]);

    expect(giftWrapHelpers.constructGiftWrappedEvent).toHaveBeenCalledWith(
      "buyer-pubkey",
      "seller-pubkey",
      expect.any(String),
      "zapsnag-order",
      expect.objectContaining({ isOrder: true })
    );
    expect(giftWrapHelpers.sendGiftWrappedMessageEvent).toHaveBeenCalledWith(
      mockNostrManager,
      finalEvent,
      mockSigner
    );

    expect(LightningAddress).toHaveBeenCalledWith("seller@alby.com");
    const mockLnInstance = (LightningAddress as unknown as jest.Mock).mock
      .results[0]!.value;
    expect(mockLnInstance.zap).toHaveBeenCalledWith(
      expect.objectContaining({
        satoshi: 100,
        comment: expect.stringContaining("Order #1234-order-id"),
      })
    );

    expect(zapValidator.validateZapReceipt).toHaveBeenCalled();
    expect(zapValidator.validateZapReceipt).toHaveBeenCalledWith(
      mockNostrManager,
      expect.objectContaining({
        productId: mockProduct.id,
        minTimestamp: 1700000000,
        expectedRecipientPubkey: LNURL_NOSTR_PUBKEY,
        expectedReceiptSignerPubkey: LNURL_NOSTR_PUBKEY,
        expectedAmountSats: mockProduct.price,
        expectedPreimage: "test-preimage",
      })
    );

    expect(localStorage.setItem).toHaveBeenCalledWith(
      "shopstr_shipping_info",
      expect.any(String)
    );
    expect(window.alert).toHaveBeenCalledWith(
      expect.stringContaining("Order Placed & Verified")
    );

    dateNowSpy.mockRestore();
  });

  test("shows fallback alert when zap receipt validation fails", async () => {
    const dateNowSpy = jest.spyOn(Date, "now").mockReturnValue(1700000000000);

    mockNostrManager.fetch.mockResolvedValueOnce([
      {
        created_at: 100,
        content: JSON.stringify({ lud16: "seller@alby.com" }),
      },
    ]);

    (
      giftWrapHelpers.constructGiftWrappedEvent as jest.Mock
    ).mockResolvedValueOnce({ id: "gift-wrap" });
    (giftWrapHelpers.constructMessageSeal as jest.Mock).mockResolvedValueOnce({
      id: "seal",
    });
    (
      giftWrapHelpers.constructMessageGiftWrap as jest.Mock
    ).mockResolvedValueOnce({
      id: "final",
    });
    (
      giftWrapHelpers.sendGiftWrappedMessageEvent as jest.Mock
    ).mockResolvedValueOnce(undefined);

    (zapValidator.validateZapReceipt as jest.Mock).mockResolvedValue({
      valid: false,
      amountSats: 0,
      errors: ["No valid zap receipt found after all retries"],
    });

    renderComponent();
    fireEvent.click(screen.getByText(/Zap to Buy/i));
    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "Buyer" },
    });
    fireEvent.change(screen.getByLabelText("Street Address"), {
      target: { value: "Road" },
    });
    fireEvent.change(screen.getByLabelText("City"), {
      target: { value: "Town" },
    });
    fireEvent.change(screen.getByLabelText("Postal / Zip Code"), {
      target: { value: "123" },
    });
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "US" },
    });

    const confirmBtn = screen.getByText("Confirm & Zap");
    await act(async () => {
      fireEvent.click(confirmBtn);
    });

    expect(window.alert).toHaveBeenCalledWith(
      expect.stringContaining("Payment sent (Preimage received)")
    );

    dateNowSpy.mockRestore();
  });

  test("handles error if seller has no LUD16", async () => {
    mockNostrManager.fetch.mockResolvedValue([
      { created_at: 100, content: JSON.stringify({ name: "Just a name" }) },
    ]);

    renderComponent();
    fireEvent.click(screen.getByText(/Zap to Buy/i));

    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "Buyer" },
    });
    fireEvent.change(screen.getByLabelText("Street Address"), {
      target: { value: "Road" },
    });
    fireEvent.change(screen.getByLabelText("City"), {
      target: { value: "Town" },
    });
    fireEvent.change(screen.getByLabelText("Postal / Zip Code"), {
      target: { value: "123" },
    });
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "US" },
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Confirm & Zap"));
    });

    expect(window.alert).toHaveBeenCalledWith(
      expect.stringContaining("Seller has not set up a Lightning Address")
    );
  });

  test("shows alert if seller Lightning Address does not support NIP-57 zaps", async () => {
    (LightningAddress as unknown as jest.Mock).mockImplementationOnce(() => ({
      nostrPubkey: "",
      fetch: jest.fn().mockResolvedValue(true),
      zap: jest.fn(),
    }));

    mockNostrManager.fetch.mockResolvedValueOnce([
      {
        created_at: 100,
        content: JSON.stringify({ lud16: "seller@alby.com" }),
      },
    ]);

    renderComponent();
    fireEvent.click(screen.getByText(/Zap to Buy/i));

    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "Buyer" },
    });
    fireEvent.change(screen.getByLabelText("Street Address"), {
      target: { value: "Road" },
    });
    fireEvent.change(screen.getByLabelText("City"), {
      target: { value: "Town" },
    });
    fireEvent.change(screen.getByLabelText("Postal / Zip Code"), {
      target: { value: "123" },
    });
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "US" },
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Confirm & Zap"));
    });

    expect(window.alert).toHaveBeenCalledWith(
      expect.stringContaining("does not support NIP-57 zaps")
    );
    expect(zapValidator.validateZapReceipt).not.toHaveBeenCalled();
  });

  test.each([
    { quantity: "1", buttonLabel: /Sold Out/, soldOut: true },
    { quantity: "3", buttonLabel: /Zap to Buy \(2 left\)/, soldOut: false },
  ])(
    "counts only verified receipts against a note's stock of $quantity",
    async ({ quantity, buttonLabel, soldOut }) => {
      const product = parseZapsnagNote({
        ...flashSaleNote,
        tags: [...flashSaleNote.tags, ["quantity", quantity]],
      });
      const invalidReceipt = { id: "invalid-receipt" };
      jest.mocked(zapValidator.validateSingleReceipt).mockReturnValueOnce({
        valid: false,
        amountSats: 0,
        errors: ["Invalid receipt"],
      });
      mockNostrManager.fetch
        .mockResolvedValueOnce([
          {
            created_at: 100,
            content: JSON.stringify({ lud16: "seller@alby.com" }),
          },
        ])
        .mockResolvedValueOnce([invalidReceipt, { id: "verified-receipt" }]);

      renderComponent({}, product);

      const button = await screen.findByRole("button", { name: buttonLabel });
      if (soldOut) {
        expect(button).toBeDisabled();
      } else {
        expect(button).toBeEnabled();
      }
    }
  );

  test("uses LNURL provider pubkey when validating inventory receipts", async () => {
    const quantityProduct = { ...mockProduct, quantity: 3 };
    const receipt = { id: "receipt-id" };

    mockNostrManager.fetch
      .mockResolvedValueOnce([
        {
          created_at: 100,
          content: JSON.stringify({ lud16: "seller@alby.com" }),
        },
      ])
      .mockResolvedValueOnce([receipt]);

    renderComponent({}, quantityProduct);

    await waitFor(() => {
      expect(zapValidator.validateSingleReceipt).toHaveBeenCalledWith(
        receipt,
        expect.objectContaining({
          productId: quantityProduct.id,
          expectedRecipientPubkey: LNURL_NOSTR_PUBKEY,
          expectedReceiptSignerPubkey: LNURL_NOSTR_PUBKEY,
          alternateRecipientPubkeys: [quantityProduct.pubkey],
          expectedAmountSats: quantityProduct.price,
          allowOverpayment: true,
          minTimestamp: 0,
          skipFreshnessCheck: true,
        })
      );
    });

    expect(screen.getByText(/Zap to Buy \(2 left\)/i)).toBeInTheDocument();
  });

  test("reuses cached seller zap context across inventory checks for the same seller", async () => {
    const quantityProduct = { ...mockProduct, quantity: 3 };
    const receipt = { id: "receipt-id" };

    mockNostrManager.fetch
      .mockResolvedValueOnce([
        {
          created_at: 100,
          content: JSON.stringify({ lud16: "seller@alby.com" }),
        },
      ])
      .mockResolvedValue([receipt]);

    const { unmount } = renderComponent({}, quantityProduct);

    await waitFor(() => {
      expect(zapValidator.validateSingleReceipt).toHaveBeenCalled();
    });

    const lightningInstancesAfterFirstRender =
      mockLightningAddressInstances.length;
    expect(lightningInstancesAfterFirstRender).toBe(1);

    unmount();
    renderComponent({}, quantityProduct);

    await waitFor(() => {
      expect(screen.getByText(/Zap to Buy/i)).toBeInTheDocument();
    });

    expect(mockLightningAddressInstances.length).toBe(
      lightningInstancesAfterFirstRender
    );
  });

  test("shows alert when nostrManager is not available", async () => {
    renderComponent({
      nostrContext: { nostr: null },
      signerContext: {
        signer: mockSigner,
        isLoggedIn: true,
        pubkey: "buyer-pubkey",
      },
    });

    fireEvent.click(screen.getByText(/Zap to Buy/i));
    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "Buyer" },
    });
    fireEvent.change(screen.getByLabelText("Street Address"), {
      target: { value: "Road" },
    });
    fireEvent.change(screen.getByLabelText("City"), {
      target: { value: "Town" },
    });
    fireEvent.change(screen.getByLabelText("Postal / Zip Code"), {
      target: { value: "123" },
    });
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "US" },
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Confirm & Zap"));
    });

    expect(window.alert).toHaveBeenCalledWith(
      "Connection error: unable to verify payment."
    );
  });

  test("handles NWC connection if nwcString exists", async () => {
    (nostrHelpers.getLocalStorageData as jest.Mock).mockReturnValue({
      relays: [],
    });

    mockNostrManager.fetch.mockResolvedValue([
      {
        created_at: 100,
        content: JSON.stringify({ lud16: "seller@alby.com" }),
      },
    ]);

    renderComponent({
      nwcContext: {
        nwcString: "nostr+walletconnect://...",
        hasStoredConnection: true,
        ensureUnlocked: jest
          .fn()
          .mockResolvedValue("nostr+walletconnect://..."),
      },
    });
    fireEvent.click(screen.getByText(/Zap to Buy/i));

    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "A" },
    });
    fireEvent.change(screen.getByLabelText("Street Address"), {
      target: { value: "B" },
    });
    fireEvent.change(screen.getByLabelText("City"), { target: { value: "C" } });
    fireEvent.change(screen.getByLabelText("Postal / Zip Code"), {
      target: { value: "D" },
    });
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "E" },
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Confirm & Zap"));
    });

    expect(window.alert).not.toHaveBeenCalledWith(
      expect.stringContaining("No wallet connected")
    );
  });

  describe("flash sale priced in fiat", () => {
    const fiatProduct = {
      ...mockProduct,
      price: 20,
      currency: "USD",
      rawEvent: { id: "item-123", kind: 1, content: "Price: 20 USD" },
    };
    const originalFetch = global.fetch;
    const quoteFetch = jest.fn();

    beforeEach(() => {
      mockGetSatoshiValue.mockReset();
      quoteFetch.mockReset();
      global.fetch = quoteFetch as unknown as typeof fetch;
    });

    afterEach(() => {
      global.fetch = originalFetch;
    });

    const fillShippingAndConfirm = async () => {
      fireEvent.click(await screen.findByText(/Zap to Buy/i));
      for (const [label, value] of [
        ["Full Name", "User"],
        ["Street Address", "123 St"],
        ["City", "City"],
        ["Postal / Zip Code", "00000"],
        ["Country", "US"],
      ]) {
        fireEvent.change(screen.getByLabelText(label!), {
          target: { value },
        });
      }
      await act(async () => {
        fireEvent.click(screen.getByText("Confirm & Zap"));
      });
    };

    const mockSellerProfile = () =>
      mockNostrManager.fetch.mockResolvedValueOnce([
        {
          created_at: 100,
          content: JSON.stringify({ lud16: "seller@alby.com" }),
        },
      ]);

    test("shows the price converted to sats", async () => {
      mockGetSatoshiValue.mockResolvedValue(31000);
      renderComponent({}, fiatProduct);

      expect(
        await screen.findByText(/Zap to Buy \(31000 sats\)/i)
      ).toBeInTheDocument();
      expect(mockGetSatoshiValue).toHaveBeenCalledWith({
        amount: 20,
        currency: "USD",
      });
    });

    test("zaps the amount the server converted", async () => {
      mockGetSatoshiValue.mockResolvedValue(31000);
      quoteFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ amountSats: 31100, price: 20, currency: "USD" }),
      });
      mockSellerProfile();
      (zapValidator.validateZapReceipt as jest.Mock).mockResolvedValue({
        valid: true,
      });
      renderComponent({}, fiatProduct);

      await fillShippingAndConfirm();

      expect(quoteFetch).toHaveBeenCalledWith(
        "/api/listing/zapsnag-quote",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ productEvent: fiatProduct.rawEvent }),
        })
      );
      const mockLnInstance = (LightningAddress as unknown as jest.Mock).mock
        .results[0]!.value;
      expect(mockLnInstance.zap).toHaveBeenCalledWith(
        expect.objectContaining({ satoshi: 31100 })
      );
      expect(zapValidator.validateZapReceipt).toHaveBeenCalledWith(
        mockNostrManager,
        expect.objectContaining({ expectedAmountSats: 31100 })
      );
    });

    test("does not zap when the server price moved past the tolerance", async () => {
      mockGetSatoshiValue.mockResolvedValue(31000);
      quoteFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ amountSats: 40000, price: 20, currency: "USD" }),
      });
      renderComponent({}, fiatProduct);

      await fillShippingAndConfirm();

      expect(window.alert).toHaveBeenCalledWith(
        expect.stringContaining("The new total is 40000 sats")
      );
      expect(LightningAddress).not.toHaveBeenCalled();
      expect(screen.getByText(/Total: 40000 sats/i)).toBeInTheDocument();
    });

    test("does not zap when the server cannot convert the price", async () => {
      mockGetSatoshiValue.mockResolvedValue(31000);
      quoteFetch.mockResolvedValue({
        ok: false,
        json: async () => ({
          error: "Could not get the current exchange rate",
        }),
      });
      renderComponent({}, fiatProduct);

      await fillShippingAndConfirm();

      expect(window.alert).toHaveBeenCalledWith(
        "Order failed: Could not get the current exchange rate"
      );
      expect(LightningAddress).not.toHaveBeenCalled();
    });

    test("disables Zap to Buy when the price cannot be converted", async () => {
      mockGetSatoshiValue.mockRejectedValue(new Error("rates down"));
      renderComponent({}, fiatProduct);

      const label = await screen.findByText(/Price unavailable/i);
      expect(label.closest("button")).toBeDisabled();
    });

    test("counts past sales paid at an older exchange rate", async () => {
      mockGetSatoshiValue.mockResolvedValue(40000);
      mockSellerProfile();
      mockNostrManager.fetch.mockResolvedValueOnce([{ id: "receipt-1" }]);
      const limitedProduct = { ...fiatProduct, quantity: 3 };
      renderComponent({}, limitedProduct);

      expect(
        await screen.findByText(/Zap to Buy \(2 left\)/i)
      ).toBeInTheDocument();
      expect(zapValidator.validateSingleReceipt).toHaveBeenCalledWith(
        { id: "receipt-1" },
        expect.objectContaining({
          expectedAmountSats: 30000,
          allowOverpayment: true,
        })
      );
    });
  });
});

import { screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";

import ProductInvoiceCard from "../product-invoice-card";
import {
  makeProductData,
  renderWithCheckoutContext,
  installFetchMock,
  mockFetchJsonOnce,
  makeMintQuoteResponse,
  connectedNWCContextValue,
  type CheckoutContextOverrides,
} from "@/test-utils/checkout-test-helpers";
import { getLocalStorageData } from "@/utils/nostr/nostr-helper-functions";
import { getSatoshiValue } from "@getalby/lightning-tools";
import {
  Mint as CashuMintCtor,
  Wallet as CashuWalletCtor,
} from "@cashu/cashu-ts";
import { safeSwap } from "@/utils/cashu/swap-retry-service";
import { safeMeltProofs } from "@/utils/cashu/melt-retry-service";
import { resolveSellerCheckoutProfile } from "@/utils/cashu/p2pk-checkout";
import {
  constructGiftWrappedEvent,
  sendGiftWrappedMessageEvent,
} from "@/utils/nostr/gift-wrap";
import { recoverProofsToBuyerWallet } from "@/utils/cashu/wallet-recovery";
import { getPendingSellerLightningPayouts } from "@/utils/payments/pending-lightning-payouts";
import { NostrWebLNProvider } from "@getalby/sdk";
import QRCode from "qrcode";
import type { ProductData } from "@/utils/parsers/product-parser-functions";

// ── Module mocks ──────────────────────────────────────────────────────────────

jest.mock("nostr-tools", () => ({
  nip19: {
    decode: jest.fn().mockReturnValue({ type: "npub", data: "mock_decoded" }),
    npubEncode: jest.fn().mockReturnValue("npub1mockencoded"),
  },
}));

jest.mock("@heroui/react", () => {
  const React = require("react");

  const Input = ({
    label,
    value,
    onChange,
    onBlur,
    isInvalid,
    errorMessage,
    disabled,
    "aria-label": ariaLabel,
  }: any) => {
    const id = React.useId();
    return (
      <div>
        {ariaLabel ? null : <label htmlFor={id}>{label}</label>}
        <input
          id={ariaLabel ? undefined : id}
          aria-label={ariaLabel}
          value={value ?? ""}
          onChange={onChange}
          onBlur={onBlur}
          disabled={disabled}
        />
        {isInvalid && errorMessage ? (
          <span role="alert">{errorMessage}</span>
        ) : null}
      </div>
    );
  };

  const Select = ({
    label,
    onChange,
    children,
    selectedKeys,
    isRequired,
  }: any) => {
    const id = React.useId();
    return (
      <div>
        <label htmlFor={id}>{label}</label>
        <select
          id={id}
          value={selectedKeys?.[0] ?? ""}
          onChange={onChange}
          required={isRequired}
        >
          <option value="" />
          {children}
        </select>
      </div>
    );
  };

  const SelectItem = ({ children }: any) =>
    React.createElement("option", { value: children }, children);

  return {
    Button: ({ children, onClick, isDisabled, disabled, isLoading }: any) =>
      React.createElement(
        "button",
        {
          type: "button",
          onClick,
          disabled: isDisabled ?? disabled,
          "data-loading": isLoading ? "true" : undefined,
        },
        children
      ),
    Image: ({ src, alt }: any) => React.createElement("img", { src, alt }),
    useDisclosure: () => {
      const [isOpen, setIsOpen] = React.useState(false);
      return {
        isOpen,
        onOpen: () => setIsOpen(true),
        onClose: () => setIsOpen(false),
      };
    },
    Select,
    SelectItem,
    Input,
  };
});

jest.mock("@heroicons/react/24/outline", () => ({
  BanknotesIcon: () => null,
  BoltIcon: () => null,
  CheckIcon: () => null,
  ClipboardIcon: () => null,
  WalletIcon: () => null,
}));

jest.mock("@getalby/lightning-tools", () =>
  require("@/test-utils/checkout-test-helpers").mockGetAlbyLightningToolsModule()
);

jest.mock("@cashu/cashu-ts", () =>
  require("@/test-utils/checkout-test-helpers").mockCashuTsModule()
);

jest.mock("@/utils/cashu/melt-retry-service", () =>
  require("@/test-utils/checkout-test-helpers").mockMeltRetryServiceModule()
);

jest.mock("@/utils/cashu/swap-retry-service", () =>
  require("@/test-utils/checkout-test-helpers").mockSwapRetryServiceModule()
);

jest.mock("@/utils/cashu/p2pk-checkout", () =>
  require("@/test-utils/checkout-test-helpers").mockP2pkCheckoutModule()
);

jest.mock("@/utils/cashu/mint-retry-service", () =>
  require("@/test-utils/checkout-test-helpers").mockMintRetryServiceModule()
);

jest.mock("@/utils/cashu/pending-mint-operations", () => ({
  recordPendingMintQuote: jest.fn(),
  markMintQuoteClaimed: jest.fn(),
  updatePendingMintQuote: jest.fn(),
  getPendingMintQuotes: jest.fn().mockReturnValue([]),
  removePendingMintQuote: jest.fn(),
}));

jest.mock("@/utils/cashu/wallet-recovery", () => {
  const actual = jest.requireActual("@/utils/cashu/wallet-recovery");
  return {
    ...actual,
    recoverProofsToBuyerWallet: jest.fn().mockResolvedValue(undefined),
    withDeadline: jest.fn((fn: (signal: AbortSignal) => Promise<unknown>) =>
      fn(new AbortController().signal)
    ),
    isTimeoutError: jest.fn().mockReturnValue(false),
  };
});

jest.mock("@/utils/cashu/p2pk-escrow-records", () => ({
  createBuyerP2pkEscrowRecord: jest.fn().mockReturnValue({}),
  persistBuyerP2pkEscrowRecord: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/nostr/key-utilities", () => ({
  generateKeys: jest
    .fn()
    .mockResolvedValue({ nsec: "nsec1mock", npub: "npub1mock" }),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () =>
  require("@/test-utils/checkout-test-helpers").mockNostrHelperFunctionsModule()
);

jest.mock("@/utils/nostr/gift-wrap", () =>
  require("@/test-utils/checkout-test-helpers").mockGiftWrapModule()
);

jest.mock("qrcode", () =>
  require("@/test-utils/checkout-test-helpers").mockQrCodeModule()
);

jest.mock("@getalby/sdk", () =>
  require("@/test-utils/checkout-test-helpers").mockGetAlbySdkModule()
);

jest.mock("@/components/sign-in/SignInModal", () => ({
  __esModule: true,
  default: ({ isOpen }: any) =>
    isOpen ? <div data-testid="sign-in-modal" /> : null,
}));

jest.mock("@/components/utility-components/failure-modal", () => ({
  __esModule: true,
  default: ({ bodyText, isOpen }: any) =>
    isOpen ? <div role="alert">{bodyText}</div> : null,
}));

jest.mock("@/components/utility-components/dropdowns/country-dropdown", () => ({
  __esModule: true,
  default: ({ "aria-label": ariaLabel, value, onChange }: any) => (
    <input aria-label={ariaLabel} value={value ?? ""} onChange={onChange} />
  ),
}));

jest.mock("@/components/utility-components/address-picker", () => ({
  __esModule: true,
  default: () => null,
}));

// ── Typed mock handles ────────────────────────────────────────────────────────

const mockGetLocalStorageData = getLocalStorageData as jest.Mock;
const mockGetSatoshiValue = getSatoshiValue as jest.Mock;
const mockCashuWalletCtor = CashuWalletCtor as unknown as jest.Mock;
const mockCashuMintCtor = CashuMintCtor as unknown as jest.Mock;
const mockSafeSwap = safeSwap as jest.Mock;
const mockSafeMeltProofs = safeMeltProofs as jest.Mock;
const mockResolveSellerCheckoutProfile =
  resolveSellerCheckoutProfile as jest.Mock;
const mockConstructGiftWrappedEvent = constructGiftWrappedEvent as jest.Mock;
const mockSendGiftWrappedMessageEvent =
  sendGiftWrappedMessageEvent as jest.Mock;
const mockRecoverProofsToBuyerWallet = recoverProofsToBuyerWallet as jest.Mock;
const mockNostrWebLNProvider = NostrWebLNProvider as unknown as jest.Mock;
const mockQrCodeToDataURL = (QRCode as unknown as { toDataURL: jest.Mock })
  .toDataURL;

// ── Fixtures & render helper ─────────────────────────────────────────────────

const BUYER_PUBKEY = "buyer_pubkey";
const SELLER_PUBKEY = "seller_pubkey";

const DEFAULT_LOCAL_STORAGE_DATA = {
  mints: ["https://mint.example.com"],
  tokens: [] as { id: string; amount: number; secret: string }[],
  history: [] as unknown[],
};

function renderProductInvoiceCard(
  overrides: Partial<ProductData> = {},
  props: Partial<{
    selectedSize: string;
    selectedVolume: string;
    selectedWeight: string;
    selectedBulkOption: number;
    discountCode: string;
    discountPercentage: number;
    originalPrice: number;
  }> = {},
  contextOverrides: CheckoutContextOverrides = {}
) {
  const productData = makeProductData({ pubkey: SELLER_PUBKEY, ...overrides });
  const setIsBeingPaid = jest.fn();
  const setInvoiceIsPaid = jest.fn();
  const setInvoiceGenerationFailed = jest.fn();
  const setCashuPaymentSent = jest.fn();
  const setCashuPaymentFailed = jest.fn();

  const rendered = renderWithCheckoutContext(
    <ProductInvoiceCard
      productData={productData}
      setIsBeingPaid={setIsBeingPaid}
      setInvoiceIsPaid={setInvoiceIsPaid}
      setInvoiceGenerationFailed={setInvoiceGenerationFailed}
      setCashuPaymentSent={setCashuPaymentSent}
      setCashuPaymentFailed={setCashuPaymentFailed}
      {...props}
    />,
    {
      signer: { pubkey: BUYER_PUBKEY, isLoggedIn: true, signer: {} },
      ...contextOverrides,
    }
  );

  return {
    productData,
    setIsBeingPaid,
    setInvoiceIsPaid,
    setInvoiceGenerationFailed,
    setCashuPaymentSent,
    setCashuPaymentFailed,
    ...rendered,
  };
}

/** Digital/no-shipping listing: clicking the single order-type button lands
 * directly on formType "contact" with isFormValid true immediately (no
 * pickup location required) — the cheapest path to an enabled Pay button. */
function makeDigitalProduct(overrides: Partial<ProductData> = {}) {
  return {
    price: 1000,
    currency: "SATS",
    totalCost: 1000,
    shippingType: "N/A" as const,
    ...overrides,
  };
}

function fillShippingForm(
  values: Partial<{
    Name: string;
    Address: string;
    City: string;
    "Postal Code": string;
    "State/Province": string;
    Country: string;
  }>
) {
  Object.entries(values).forEach(([label, value]) => {
    fireEvent.change(screen.getByLabelText(new RegExp(label, "i")), {
      target: { value },
    });
  });
}

function makeShippingQuote(
  unitPrice: number,
  subtotal: number,
  shippingCost: number
) {
  const amount = subtotal + shippingCost;
  return makeMintQuoteResponse({
    amount,
    pricing: { unitPrice, subtotal, shippingCost, total: amount },
  });
}

function selectShipping() {
  fireEvent.click(
    screen.getByRole("button", { name: /Online order with shipping/i })
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  installFetchMock();
  sessionStorage.clear();
  localStorage.clear();
  mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
  mockGetSatoshiValue.mockResolvedValue(500);
  mockCashuWalletCtor.mockImplementation(() => ({
    loadMint: jest.fn().mockResolvedValue(undefined),
    checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "UNPAID" }),
    mintProofsBolt11: jest.fn().mockResolvedValue([]),
    createMeltQuoteBolt11: jest.fn().mockResolvedValue({
      amount: 100,
      fee_reserve: 5,
    }),
    keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
  }));
  mockCashuMintCtor.mockImplementation(() => ({}));
  mockSafeSwap.mockResolvedValue({
    status: "swapped",
    keep: [],
    send: [{ id: "ks1", amount: 2, secret: "mockSend" }],
  });
  mockSafeMeltProofs.mockResolvedValue({
    status: "paid",
    meltQuote: { amount: 100 },
    changeProofs: [],
  });
  mockResolveSellerCheckoutProfile.mockResolvedValue(null);
  mockRecoverProofsToBuyerWallet.mockResolvedValue(undefined);
  mockNostrWebLNProvider.mockImplementation(() => ({
    enable: jest.fn().mockResolvedValue(undefined),
    sendPayment: jest.fn().mockResolvedValue({ preimage: "mock" }),
    close: jest.fn(),
  }));
  delete (window as any).webln;
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("supportsShipping / supportsPickup / requiresPickupLocation", () => {
  it("shows only the shipping order option for a shippingType of 'Added Cost' with no pickup locations", () => {
    renderProductInvoiceCard({
      shippingType: "Added Cost",
      shippingCost: 100,
    });

    expect(
      screen.getByRole("button", { name: /Online order with shipping/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Pickup/ })
    ).not.toBeInTheDocument();
  });

  it("shows only the pickup-location picker for a shippingType of 'Pickup' with pickupLocations present", () => {
    renderProductInvoiceCard({
      shippingType: "Pickup",
      pickupLocations: ["Downtown Store", "Uptown Store"],
    });

    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));

    expect(screen.getByText("Select Pickup Location")).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Downtown Store" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Uptown Store" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Name/)).not.toBeInTheDocument();
  });

  it("shows both order-type buttons when the listing supports both shipping and pickup", () => {
    renderProductInvoiceCard({
      shippingType: "Free/Pickup",
      shippingCost: 0,
    });

    expect(
      screen.getByRole("button", { name: /^Free shipping/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Pickup/ })).toBeInTheDocument();
  });

  it("skips the address form entirely for a free-shipping/digital listing with no pickup locations", () => {
    renderProductInvoiceCard(makeDigitalProduct());

    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));

    expect(screen.queryByLabelText(/^Name/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Address/)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Pay with Lightning/ })
    ).toBeEnabled();
  });
});

describe("form validity (useEffect)", () => {
  it("requires a postcode again when the buyer changes to a destination that uses one", async () => {
    renderProductInvoiceCard({ shippingType: "Added Cost", shippingCost: 100 });
    mockFetchJsonOnce(makeShippingQuote(500, 500, 100));
    selectShipping();
    const payButton = screen.getByRole("button", {
      name: /Pay with Lightning/,
    });
    fillShippingForm({
      Name: "Ada Lovelace",
      Address: "123 Main St",
      City: "Dubai",
      "State/Province": "Dubai",
      Country: "United Arab Emirates",
    });
    await waitFor(() => expect(payButton).toBeEnabled());

    fillShippingForm({ Country: "USA" });
    await waitFor(() => expect(payButton).toBeDisabled());
    fillShippingForm({ "Postal Code": "12345" });
    await waitFor(() => expect(payButton).toBeEnabled());
  });

  it("isFormValid is false until all required shipping fields are non-empty (post-trim)", async () => {
    renderProductInvoiceCard({
      shippingType: "Added Cost",
      shippingCost: 100,
    });
    mockFetchJsonOnce(makeShippingQuote(1000, 1000, 100));
    selectShipping();

    const payButton = screen.getByRole("button", {
      name: /Pay with Lightning/,
    });
    await waitFor(() => expect(payButton).toBeDisabled());

    fillShippingForm({
      Name: "Ada Lovelace",
      Address: "123 Main St",
      City: "Metropolis",
      "Postal Code": "12345",
      "State/Province": "  ",
      Country: "USA",
    });
    await waitFor(() => expect(payButton).toBeDisabled());

    fillShippingForm({ "State/Province": "NY" });
    await waitFor(() => expect(payButton).toBeEnabled());
  });

  it("isFormValid depends on selectedPickupLocation, not the shipping fields, when formType is 'contact' and requiresPickupLocation", async () => {
    renderProductInvoiceCard({
      shippingType: "Pickup",
      pickupLocations: ["Downtown Store"],
    });
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));

    const payButton = screen.getByRole("button", {
      name: /Pay with Lightning/,
    });
    await waitFor(() => expect(payButton).toBeDisabled());

    fireEvent.change(screen.getByLabelText("Pickup Location"), {
      target: { value: "Downtown Store" },
    });

    await waitFor(() => expect(payButton).toBeEnabled());
  });

  it("does not show Pickup Details for N/A or non-pickup contact orders", () => {
    for (const shippingType of ["N/A", undefined] as const) {
      const view = renderProductInvoiceCard({
        shippingType,
        pickupLocations: [],
      });
      fireEvent.click(screen.getByRole("button", { name: /Online order/i }));

      expect(screen.queryByText("Pickup Details")).not.toBeInTheDocument();
      expect(
        screen.queryByText(/This listing supports pickup/i)
      ).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it("shows Pickup Details for Pickup and Free/Pickup orders without pickup locations", () => {
    const pickupOnly = renderProductInvoiceCard({
      shippingType: "Pickup",
      pickupLocations: [],
    });
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    expect(screen.getByText("Pickup Details")).toBeInTheDocument();
    expect(
      screen.getByText(/This listing supports pickup/i)
    ).toBeInTheDocument();
    pickupOnly.unmount();

    renderProductInvoiceCard({
      shippingType: "Free/Pickup",
      pickupLocations: [],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Pickup/i }));
    expect(screen.getByText("Pickup Details")).toBeInTheDocument();
  });
});

describe("onFormSubmit — payment method dispatch", () => {
  function renderDigitalReadyToPay(
    extraLocalStorage: Partial<typeof DEFAULT_LOCAL_STORAGE_DATA> = {},
    contextOverrides: CheckoutContextOverrides = {}
  ) {
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      ...extraLocalStorage,
    });
    const rendered = renderProductInvoiceCard(
      makeDigitalProduct(),
      {},
      contextOverrides
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("calls handleLightningPayment for any other/undefined paymentType", async () => {
    renderDigitalReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(
      await screen.findByRole("heading", { name: "Lightning Invoice" })
    ).toBeInTheDocument();
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(requestInit.body).priceOnly).toBeUndefined();
  });

  it("calls handleCashuPayment when paymentType is 'cashu'", async () => {
    renderDigitalReadyToPay({
      tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
    });
    mockFetchJsonOnce(makeMintQuoteResponse());

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(requestInit.body).priceOnly).toBe(true);
    expect(
      screen.queryByRole("heading", { name: "Lightning Invoice" })
    ).not.toBeInTheDocument();
    expect(mockNostrWebLNProvider).not.toHaveBeenCalled();
  });

  it("calls handleNWCPayment when paymentType is 'nwc'", async () => {
    renderDigitalReadyToPay(
      {},
      {
        nwc: connectedNWCContextValue(),
      }
    );
    mockFetchJsonOnce(makeMintQuoteResponse());

    fireEvent.click(screen.getByRole("button", { name: /Pay with MyWallet/ }));

    await waitFor(() => expect(mockNostrWebLNProvider).toHaveBeenCalled());
  });

  it("converts a fiat-currency price to sats via getSatoshiValue before dispatch", async () => {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    renderProductInvoiceCard(makeDigitalProduct({ currency: "USD" }));
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockFetchJsonOnce(makeMintQuoteResponse());

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() =>
      expect(mockGetSatoshiValue).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 1000, currency: "USD" })
      )
    );
  });
});

describe("discount/total display (currentPrice/appliedDiscount)", () => {
  it("renders discountedTotal = discountedPrice + shippingCost only when formType is 'shipping'", async () => {
    renderProductInvoiceCard(
      {
        shippingType: "Added Cost",
        shippingCost: 100,
        price: 500,
        totalCost: 500,
      },
      { originalPrice: 1000, discountPercentage: 20 }
    );
    mockFetchJsonOnce(makeShippingQuote(1000, 800, 100));
    selectShipping();

    const totalRow = screen.getByText("Total:").closest("div")!;
    expect(await within(totalRow).findByText("900 SATS")).toBeInTheDocument();
  });

  it("renders discountedTotal without shippingCost when formType is 'contact' (pickup)", () => {
    renderProductInvoiceCard(
      {
        shippingType: "Free/Pickup",
        shippingCost: 100,
        price: 500,
        totalCost: 500,
      },
      { originalPrice: 1000, discountPercentage: 20 }
    );
    fireEvent.click(screen.getByRole("button", { name: /^Pickup/ }));

    const totalRow = screen.getByText("Total:").closest("div")!;
    expect(within(totalRow).getByText("800 SATS")).toBeInTheDocument();
  });

  it("shows the shipping cost once on the Lightning invoice when a discount applies", async () => {
    renderProductInvoiceCard(
      {
        price: 800,
        currency: "SATS",
        totalCost: 900,
        shippingType: "Added Cost",
        shippingCost: 100,
      },
      { originalPrice: 1000, discountPercentage: 20 }
    );
    const quote = makeShippingQuote(1000, 800, 100);
    mockFetchJsonOnce(quote);
    selectShipping();
    fillShippingForm({
      Name: "Ada Lovelace",
      Address: "123 Main St",
      City: "Metropolis",
      "Postal Code": "12345",
      "State/Province": "NY",
      Country: "USA",
    });
    mockFetchJsonOnce(quote);
    const payButton = screen.getByRole("button", {
      name: /Pay with Lightning:/,
    });
    await waitFor(() => expect(payButton).toBeEnabled());

    fireEvent.click(payButton);

    expect(
      await screen.findByRole("heading", { name: "Lightning Invoice" })
    ).toBeInTheDocument();
    expect(screen.getAllByText("Shipping cost:")).toHaveLength(1);
    const totalRow = screen.getByText("Total:").closest("div")!;
    expect(within(totalRow).getByText("900 SATS")).toBeInTheDocument();
  });

  describe("seller free shipping", () => {
    const address = {
      Name: "Ada Lovelace",
      Address: "123 Main St",
      City: "Metropolis",
      "Postal Code": "12345",
      "State/Province": "NY",
      Country: "USA",
    };

    function startShippingCheckout() {
      renderProductInvoiceCard({
        shippingType: "Added Cost",
        price: 1000,
        shippingCost: 100,
      });
      selectShipping();
      fillShippingForm(address);
      return screen.getByRole("button", { name: /Pay with Lightning/ });
    }

    it("shows free shipping before payment and on the invoice", async () => {
      const quote = makeShippingQuote(1000, 1000, 0);
      mockFetchJsonOnce(quote);
      const payButton = startShippingCheckout();
      expect(payButton).toBeDisabled();

      await waitFor(() => expect(payButton).toHaveTextContent("1,000 SATS"));
      expect(payButton).toBeEnabled();
      expect(
        screen.getByText("Shipping cost:").closest("div")
      ).toHaveTextContent("Free");
      expect(
        JSON.parse((fetch as jest.Mock).mock.calls[0][1].body)
      ).toMatchObject({
        formType: "shipping",
        priceOnly: true,
      });

      mockFetchJsonOnce(quote);
      fireEvent.click(payButton);
      await screen.findByRole("heading", { name: "Lightning Invoice" });
      expect(
        screen.getByText("Shipping cost:").closest("div")
      ).toHaveTextContent("Free");
      expect(screen.getByText("Total:").closest("div")).toHaveTextContent(
        "1,000 SATS"
      );
    });

    it.each([0, 2])(
      "uses the current exchange rate when paying for a USD listing with %s USD shipping",
      async (shippingCost) => {
        const total = 10 + shippingCost;
        const { setInvoiceGenerationFailed } = renderProductInvoiceCard({
          shippingType: "Added Cost",
          currency: "USD",
          price: 10,
          shippingCost: 2,
        });
        const pricing = {
          currency: "USD",
          unitPrice: 10,
          subtotal: 10,
          shippingCost,
          total,
        };
        mockFetchJsonOnce(makeMintQuoteResponse({ amount: 10000, pricing }));
        selectShipping();
        fillShippingForm(address);

        const payButton = screen.getByRole("button", {
          name: /Pay with Lightning/,
        });
        await waitFor(() => expect(payButton).toBeEnabled());
        expect(payButton).toHaveTextContent(`${total} USD`);
        expect(mockGetSatoshiValue).not.toHaveBeenCalled();

        mockGetSatoshiValue.mockResolvedValueOnce(10300);
        const invoice = makeMintQuoteResponse({ amount: 10300, pricing });
        mockFetchJsonOnce(invoice);
        fireEvent.click(payButton);

        await waitFor(() =>
          expect(QRCode.toDataURL).toHaveBeenCalledWith(invoice.request)
        );
        expect(mockGetSatoshiValue).toHaveBeenCalledWith({
          amount: total,
          currency: "USD",
        });
        expect(setInvoiceGenerationFailed).not.toHaveBeenCalled();
        expect(
          screen.queryByText(/Review the new total/)
        ).not.toBeInTheDocument();
      }
    );

    it("shows the new total for review if shipping changes before invoicing", async () => {
      mockFetchJsonOnce(makeShippingQuote(1000, 1000, 0));
      const payButton = startShippingCheckout();
      await waitFor(() => expect(payButton).toBeEnabled());
      mockFetchJsonOnce(makeShippingQuote(1000, 1000, 100));

      fireEvent.click(payButton);
      expect(await screen.findByRole("status")).toHaveTextContent(
        "Review the new total"
      );
      expect(payButton).toHaveTextContent("1,100 SATS");
      expect(mockCashuWalletCtor).not.toHaveBeenCalled();
      expect(QRCode.toDataURL).not.toHaveBeenCalled();
    });

    it("retries a failed price check before enabling payment", async () => {
      mockFetchJsonOnce(
        { error: "Service temporarily unavailable." },
        { ok: false, status: 503 }
      );
      const payButton = startShippingCheckout();
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Service temporarily unavailable."
      );
      expect(payButton).toBeDisabled();

      mockFetchJsonOnce(makeShippingQuote(1000, 1000, 0));
      fireEvent.click(
        screen.getByRole("button", { name: "Retry shipping quote" })
      );
      await waitFor(() => expect(payButton).toBeEnabled());
      expect(payButton).toHaveTextContent("1,000 SATS");
    });
  });

  it("shows the whole-sat amounts that are charged", () => {
    // 10% off 999 sats leaves 899.1, which is charged as 900.
    renderProductInvoiceCard(makeDigitalProduct({ price: 899.1 }), {
      originalPrice: 999,
      discountPercentage: 10,
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Online order|Digital|Contact/i })
    );

    const totalRow = screen.getByText("Total:").closest("div")!;
    expect(within(totalRow).getByText("900 SATS")).toBeInTheDocument();
    expect(
      screen.getByText("Discounted price:").closest("div")
    ).toHaveTextContent("900 SATS");
    expect(screen.queryByText(/899\.1|99\.9/)).not.toBeInTheDocument();
  });

  it("uses the originalPrice prop over productData.price when both are present", () => {
    renderProductInvoiceCard(
      { price: 500, totalCost: 500 },
      { originalPrice: 1200 }
    );

    expect(screen.getByText("Product cost:").closest("div")).toHaveTextContent(
      "1,200 SATS"
    );
  });
});

describe("server-side repricing guard (validateQuoteMatchesSelectedListingOptions, assertServerAmountWithinTolerance)", () => {
  function renderNwcReady() {
    renderProductInvoiceCard(
      makeDigitalProduct({ price: 1000, totalCost: 1000 }),
      {},
      { nwc: connectedNWCContextValue() }
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
  }

  it("accepts a server quote within tolerance (max(2, ceil(displayed*0.01)) sats) of the displayed total", async () => {
    renderNwcReady();
    mockFetchJsonOnce(makeMintQuoteResponse({ amount: 1002 }));
    mockNostrWebLNProvider.mockImplementation(() => ({
      enable: jest.fn().mockResolvedValue(undefined),
      sendPayment: jest
        .fn()
        .mockRejectedValue(new Error("STOP_AFTER_TOLERANCE_CHECK")),
      close: jest.fn(),
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with MyWallet/ }));

    expect(
      await screen.findByText(/STOP_AFTER_TOLERANCE_CHECK/)
    ).toBeInTheDocument();
  });

  it("rejects/flags a server quote whose amount exceeds tolerance of the displayed total", async () => {
    renderNwcReady();
    mockFetchJsonOnce(makeMintQuoteResponse({ amount: 2000 }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with MyWallet/ }));

    expect(await screen.findByText(/verified price/)).toBeInTheDocument();
  });

  it.each([
    ["size", { selectedSize: "M" }],
    ["volume", { selectedVolume: "1L" }],
    ["weight", { selectedWeight: "1kg" }],
    ["bulk option", { selectedBulkOption: 5 }],
  ])(
    "rejects a quote whose selected %s differs from the client",
    async (_, pricing) => {
      renderNwcReady();
      mockFetchJsonOnce(makeMintQuoteResponse({ pricing }));

      fireEvent.click(
        screen.getByRole("button", { name: /Pay with MyWallet/ })
      );

      expect(
        await screen.findByText(/did not match the selected listing options/)
      ).toBeInTheDocument();
    }
  );
});

describe("handleLightningPayment", () => {
  function renderLightningReadyToPay() {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const rendered = renderProductInvoiceCard(makeDigitalProduct());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  /** Freezes invoiceHasBeenPaid right after its first poll so a test can
   * assert pre-payment state (QR rendering, webln attempt) without needing
   * to drive the whole polling/hand-off chain to completion. */
  function stallAfterFirstPoll() {
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn(() => new Promise(() => {})),
      mintProofsBolt11: jest.fn(),
      keyChain: { getKeysets: jest.fn() },
    }));
  }

  it("creates a mint quote and renders a QR code for the returned bolt11 invoice", async () => {
    renderLightningReadyToPay();
    stallAfterFirstPoll();
    mockFetchJsonOnce(makeMintQuoteResponse({ request: "lnbc_test_invoice" }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    const img = await screen.findByAltText("Lightning invoice");
    expect(img).toHaveAttribute("src", "data:image/png;base64,mock");
    expect(mockQrCodeToDataURL).toHaveBeenCalledWith("lnbc_test_invoice");
  });

  it("resets showInvoiceCard/invoice/qrCodeUrl and calls setInvoiceGenerationFailed(true) on quote-creation failure (no FailureModal shown here)", async () => {
    const { setInvoiceGenerationFailed } = renderLightningReadyToPay();
    (global.fetch as jest.Mock).mockRejectedValueOnce(
      new Error("network down")
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() =>
      expect(setInvoiceGenerationFailed).toHaveBeenCalledWith(true)
    );
    expect(
      screen.queryByRole("heading", { name: "Lightning Invoice" })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("attempts window.webln auto-pay when available", async () => {
    renderLightningReadyToPay();
    stallAfterFirstPoll();
    mockFetchJsonOnce(makeMintQuoteResponse({ request: "lnbc_test_invoice" }));
    const sendPayment = jest.fn().mockResolvedValue(true);
    (window as any).webln = {
      enable: jest.fn().mockResolvedValue(undefined),
      isEnabled: jest.fn().mockResolvedValue(true),
      sendPayment,
    };

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() =>
      expect(sendPayment).toHaveBeenCalledWith("lnbc_test_invoice")
    );
    expect(await screen.findByAltText("Lightning invoice")).toBeInTheDocument();
  });

  it("still shows the QR when window.webln is unavailable", async () => {
    renderLightningReadyToPay();
    stallAfterFirstPoll();
    mockFetchJsonOnce(makeMintQuoteResponse({ request: "lnbc_test_invoice" }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(await screen.findByAltText("Lightning invoice")).toBeInTheDocument();
    expect(mockQrCodeToDataURL).toHaveBeenCalledWith("lnbc_test_invoice");
  });
});

describe("invoiceHasBeenPaid polling", () => {
  function renderLightningReadyToPay() {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const rendered = renderProductInvoiceCard(makeDigitalProduct());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("calls setInvoiceIsPaid(true) once checkMintQuoteBolt11 (wrapped in withMintRetry) reports PAID", async () => {
    const { setInvoiceIsPaid } = renderLightningReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest
        .fn()
        .mockResolvedValue([{ id: "ks1", amount: 1000, secret: "s1" }]),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() => expect(setInvoiceIsPaid).toHaveBeenCalledWith(true), {
      timeout: 8000,
    });
  }, 10000);

  it("retries on an unrecognized quote state up to maxRetries=42 with a 2100ms delay", async () => {
    jest.useFakeTimers();
    try {
      renderLightningReadyToPay();
      mockFetchJsonOnce(makeMintQuoteResponse());
      mockCashuWalletCtor.mockImplementation(() => ({
        loadMint: jest.fn().mockResolvedValue(undefined),
        checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "WEIRD" }),
        mintProofsBolt11: jest.fn(),
        keyChain: { getKeysets: jest.fn() },
      }));

      fireEvent.click(
        screen.getByRole("button", { name: /Pay with Lightning/ })
      );

      await jest.advanceTimersByTimeAsync(0);
      const wallet = mockCashuWalletCtor.mock.results[0]!.value;
      expect(wallet.checkMintQuoteBolt11).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(2100 * 41);
      expect(wallet.checkMintQuoteBolt11).toHaveBeenCalledTimes(42);

      // maxRetries reached — loop exits without further polling.
      await jest.advanceTimersByTimeAsync(2100 * 5);
      expect(wallet.checkMintQuoteBolt11).toHaveBeenCalledTimes(42);
    } finally {
      jest.useRealTimers();
    }
  }, 15000);

  it("recovers proofs to the buyer wallet via recoverProofsToBuyerWallet when hand-off fails after PAID", async () => {
    renderLightningReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: { shopstr_donation: 0 },
    });
    mockSafeSwap.mockRejectedValueOnce(new Error("swap failed"));
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest
        .fn()
        .mockResolvedValue([{ id: "ks1", amount: 1000, secret: "s1" }]),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() =>
      expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalled()
    );
    expect(
      await screen.findByText(/couldn't be delivered to the seller/)
    ).toBeInTheDocument();
  });

  it("recovers only definitely unspent proofs after a PAID invoice when the seller melt is pending", async () => {
    renderLightningReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: {
        payment_preference: "lightning",
        lud16: "seller@getalby.com",
        shopstr_donation: 0,
      },
    });
    mockSafeSwap
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [],
        send: [{ id: "ks1", amount: 1000, secret: "seller" }],
      })
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [{ id: "ks1", amount: 17, secret: "keep" }],
        send: [{ id: "ks1", amount: 983, secret: "melt" }],
      });
    mockSafeMeltProofs.mockResolvedValueOnce({
      status: "pending",
      meltQuote: { quote: "pending-quote" },
      changeProofs: [],
      errorMessage: "mint still processing",
    });
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest
        .fn()
        .mockResolvedValue([{ id: "ks1", amount: 1000, secret: "s1" }]),
      createMeltQuoteBolt11: jest.fn().mockResolvedValue({
        amount: 978,
        fee_reserve: 5,
        quote: "pending-quote",
      }),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() =>
      expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalled()
    );
    expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "https://mint.example.com",
      [expect.objectContaining({ secret: "keep", amount: 17 })],
      17
    );
    expect(mockRecoverProofsToBuyerWallet).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      [expect.objectContaining({ secret: "s1" })],
      expect.anything()
    );
    expect(await screen.findByText(/do not retry/i)).toBeInTheDocument();
  });
});

describe("handleCashuPayment", () => {
  function renderCashuReadyToPay(
    extraLocalStorage: Partial<typeof DEFAULT_LOCAL_STORAGE_DATA> = {}
  ) {
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
      ...extraLocalStorage,
    });
    const rendered = renderProductInvoiceCard(makeDigitalProduct());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("reprices server-side via requestListingPriceQuote before spending proofs", async () => {
    renderCashuReadyToPay();
    let resolveQuote!: (quote: unknown) => void;
    const parseQuote = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveQuote = resolve;
        })
    );
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: parseQuote,
    });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() => expect(parseQuote).toHaveBeenCalled());
    const [url, requestInit] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe("/api/listing/mint-quote");
    const body = JSON.parse(requestInit.body);
    expect(body.priceOnly).toBe(true);
    expect(body.productId).toBeDefined();
    expect(mockCashuWalletCtor).not.toHaveBeenCalled();
    expect(mockSafeSwap).not.toHaveBeenCalled();

    resolveQuote(makeMintQuoteResponse());

    await waitFor(() => expect(mockSafeSwap).toHaveBeenCalled());
  });

  it("does not construct a wallet or spend proofs when server repricing fails", async () => {
    const { setCashuPaymentFailed } = renderCashuReadyToPay();
    mockFetchJsonOnce({ error: "listing unavailable" }, { ok: false });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() =>
      expect(setCashuPaymentFailed).toHaveBeenCalledWith(true)
    );
    expect(mockCashuWalletCtor).not.toHaveBeenCalled();
    expect(mockSafeSwap).not.toHaveBeenCalled();
  });

  it.each([
    ["the amount exceeds tolerance", { amount: 2000 }],
    ["a selected option does not match", { pricing: { selectedSize: "M" } }],
  ])("does not spend proofs when %s", async (_, quoteOverrides) => {
    const { setCashuPaymentFailed } = renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse(quoteOverrides));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() =>
      expect(setCashuPaymentFailed).toHaveBeenCalledWith(true)
    );
    expect(mockCashuWalletCtor).not.toHaveBeenCalled();
    expect(mockSafeSwap).not.toHaveBeenCalled();
  });

  it("calls setCashuPaymentFailed(true) (not FailureModal) when sendTokens/safeSwap rejects", async () => {
    const { setCashuPaymentFailed } = renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockSafeSwap.mockRejectedValueOnce(new Error("swap failed"));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() =>
      expect(setCashuPaymentFailed).toHaveBeenCalledWith(true)
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not clear/mutate the buyer's local wallet proofs when payment fails", async () => {
    const setItemSpy = jest.spyOn(Storage.prototype, "setItem");
    const { setCashuPaymentFailed } = renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockSafeSwap.mockRejectedValueOnce(new Error("swap failed"));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() =>
      expect(setCashuPaymentFailed).toHaveBeenCalledWith(true)
    );
    expect(setItemSpy).not.toHaveBeenCalledWith("tokens", expect.anything());
  });
});

describe("sendTokens — seller payout branches", () => {
  function renderCashuReadyToPay(overrides: Partial<ProductData> = {}) {
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
    });
    const rendered = renderProductInvoiceCard(makeDigitalProduct(overrides));
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("routes to safeMeltProofs when the seller's payment_preference is 'lightning' and lud16 is present and not @zeuspay.com", async () => {
    renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: {
        payment_preference: "lightning",
        lud16: "seller@getalby.com",
        shopstr_donation: 0,
      },
    });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() => expect(mockSafeMeltProofs).toHaveBeenCalled());
  });

  it("keeps the successful Lightning order-payment contract unchanged", async () => {
    const { setCashuPaymentSent } = renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: {
        payment_preference: "lightning",
        lud16: "seller@getalby.com",
        shopstr_donation: 0,
      },
    });
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      createMeltQuoteBolt11: jest.fn().mockResolvedValue({
        amount: 978,
        fee_reserve: 5,
        quote: "paid-quote",
      }),
      keyChain: {
        getKeysets: jest.fn().mockResolvedValue([{ id: "ks1" }]),
      },
    }));
    mockSafeSwap
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [],
        send: [{ id: "ks1", amount: 1000, secret: "seller" }],
      })
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [{ id: "ks1", amount: 17, secret: "keep" }],
        send: [{ id: "ks1", amount: 983, secret: "melt" }],
      });
    mockSafeMeltProofs.mockResolvedValueOnce({
      status: "paid",
      meltQuote: { amount: 978, quote: "paid-quote" },
      changeProofs: [],
    });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      {
        timeout: 5000,
      }
    );
    expect(
      mockConstructGiftWrappedEvent.mock.calls.some(
        ([, recipient, , subject, options]) =>
          recipient === SELLER_PUBKEY &&
          subject === "order-payment" &&
          options?.paymentType === "lightning" &&
          options?.paymentReference === "seller@getalby.com" &&
          options?.orderAmount === 978
      )
    ).toBe(true);
  });

  it("falls back to an ecash seller payment when Lightning cannot create a melt quote", async () => {
    const { setCashuPaymentSent, setCashuPaymentFailed } =
      renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: {
        payment_preference: "lightning",
        lud16: "seller@getalby.com",
        shopstr_donation: 0,
      },
    });
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      createMeltQuoteBolt11: jest.fn().mockResolvedValue(null),
      keyChain: {
        getKeysets: jest.fn().mockResolvedValue([{ id: "ks1" }]),
      },
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 5000 }
    );
    expect(setCashuPaymentFailed).not.toHaveBeenCalledWith(true);
    expect(mockSafeMeltProofs).not.toHaveBeenCalled();
    expect(
      mockConstructGiftWrappedEvent.mock.calls.some(
        ([, recipient, , subject, options]) =>
          recipient === SELLER_PUBKEY &&
          subject === "order-payment" &&
          options?.paymentType === "ecash" &&
          options?.paymentReference === "cashuAmocktoken"
      )
    ).toBe(true);
  });

  it("does not report success or send an order-payment event while a Lightning melt is pending", async () => {
    const setItemSpy = jest.spyOn(Storage.prototype, "setItem");
    const { setCashuPaymentSent, setCashuPaymentFailed } =
      renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: {
        payment_preference: "lightning",
        lud16: "seller@getalby.com",
        shopstr_donation: 0,
      },
    });
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      createMeltQuoteBolt11: jest.fn().mockResolvedValue({
        amount: 978,
        fee_reserve: 5,
        quote: "pending-quote",
      }),
      keyChain: {
        getKeysets: jest.fn().mockResolvedValue([{ id: "ks1" }]),
      },
    }));
    mockSafeSwap
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [],
        send: [{ id: "ks1", amount: 1000, secret: "seller" }],
      })
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [{ id: "ks1", amount: 17, secret: "keep" }],
        send: [{ id: "ks1", amount: 983, secret: "melt" }],
      });
    mockSafeMeltProofs.mockResolvedValueOnce({
      status: "pending",
      meltQuote: { quote: "pending-quote" },
      changeProofs: [],
      errorMessage: "mint still processing",
    });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() =>
      expect(setCashuPaymentFailed).toHaveBeenCalledWith(true)
    );
    expect(setCashuPaymentSent).not.toHaveBeenCalledWith(true);
    expect(
      mockConstructGiftWrappedEvent.mock.calls.some(
        ([, , , subject]) => subject === "order-payment"
      )
    ).toBe(false);
    expect(getPendingSellerLightningPayouts()).toEqual([
      expect.objectContaining({
        mintUrl: "https://mint.example.com",
        sellerPubkey: SELLER_PUBKEY,
        status: "pending",
        meltQuoteId: "pending-quote",
        recoverableProofs: [
          expect.objectContaining({ secret: "keep", amount: 17 }),
        ],
        quarantinedProofs: [
          expect.objectContaining({ secret: "melt", amount: 983 }),
        ],
      }),
    ]);
    expect(setItemSpy).toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([{ id: "ks1", amount: 17, secret: "keep" }])
    );
  });

  it("captures a shipping address without a postcode in the pending payout record", async () => {
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
    });
    const { setCashuPaymentFailed } = renderProductInvoiceCard({
      price: 1000,
      currency: "SATS",
      totalCost: 1100,
      shippingType: "Added Cost",
      shippingCost: 100,
    });
    const quote = makeShippingQuote(1000, 1000, 100);
    mockFetchJsonOnce(quote);
    selectShipping();
    fillShippingForm({
      Name: "Ada Lovelace",
      Address: "123 Main St",
      City: "Dubai",
      "State/Province": "Dubai",
      Country: "United Arab Emirates",
    });
    mockFetchJsonOnce(quote);
    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: {
        payment_preference: "lightning",
        lud16: "seller@getalby.com",
        shopstr_donation: 0,
      },
    });
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      createMeltQuoteBolt11: jest.fn().mockResolvedValue({
        amount: 1078,
        fee_reserve: 5,
        quote: "pending-quote",
      }),
      keyChain: {
        getKeysets: jest.fn().mockResolvedValue([{ id: "ks1" }]),
      },
    }));
    mockSafeSwap.mockResolvedValueOnce({
      status: "swapped",
      keep: [],
      send: [{ id: "ks1", amount: 1100, secret: "seller" }],
    });
    mockSafeMeltProofs.mockResolvedValueOnce({
      status: "pending",
      meltQuote: { quote: "pending-quote" },
      changeProofs: [],
      errorMessage: "mint still processing",
    });

    const payButton = screen.getByRole("button", { name: /Pay with Cashu/ });
    await waitFor(() => expect(payButton).toBeEnabled());
    fireEvent.click(payButton);

    await waitFor(() =>
      expect(setCashuPaymentFailed).toHaveBeenCalledWith(true)
    );
    // Without the address, the delayed buyer receipt would fall back to the
    // thank-you variant instead of the order-processed one checkout sends.
    const pendingRecords = getPendingSellerLightningPayouts();
    expect(pendingRecords).toEqual([
      expect.objectContaining({
        meltQuoteId: "pending-quote",
        address:
          "Ada Lovelace, 123 Main St, Dubai, Dubai, United Arab Emirates",
      }),
    ]);
    expect(pendingRecords[0]!.pickup).toBeUndefined();
  });

  it.each([
    ["the seller prefers ecash", { payment_preference: "ecash" }],
    ["a Lightning address is missing", { payment_preference: "lightning" }],
    [
      "the Lightning address is hosted by ZeusPay",
      { payment_preference: "lightning", lud16: "seller@zeuspay.com" },
    ],
  ])("routes to ecash payout when %s", async (_, profileContent) => {
    const { setCashuPaymentSent } = renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: { ...profileContent, shopstr_donation: 0 },
    });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      {
        timeout: 5000,
      }
    );
    expect(mockSafeMeltProofs).not.toHaveBeenCalled();
    const sentEcashToSeller = mockConstructGiftWrappedEvent.mock.calls.some(
      ([, recipient, , subject, options]) =>
        recipient === SELLER_PUBKEY &&
        subject === "order-payment" &&
        options?.paymentType === "ecash" &&
        options?.paymentReference === "cashuAmocktoken"
    );
    expect(sentEcashToSeller).toBe(true);
  });

  it("passes the complete ecash payment contract to the Nostr sending layer", async () => {
    const { setCashuPaymentSent } = renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse({ amount: 1000 }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 5000 }
    );
    const paymentCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, , subject]) =>
        recipient === SELLER_PUBKEY && subject === "order-payment"
    );

    expect(paymentCall).toBeDefined();
    expect(paymentCall![2]).toBe(
      "This is a Cashu token payment from npub1buyer for your Test Item listing on Shopstr: cashuAmocktoken"
    );
    expect(paymentCall![4]).toEqual(
      expect.objectContaining({
        isOrder: true,
        type: 2,
        orderAmount: 979,
        productData: expect.objectContaining({
          id: "prod1",
          pubkey: SELLER_PUBKEY,
          title: "Test Item",
        }),
        quantity: 1,
        paymentType: "ecash",
        paymentReference: "cashuAmocktoken",
        donationAmount: 21,
        donationPercentage: 2.1,
      })
    );
  });

  it.each([
    ["USA", "Metropolis", "NY", "12345", "Metropolis, NY, 12345, USA"],
    [
      "United Arab Emirates",
      "Dubai",
      "Dubai",
      "",
      "Dubai, Dubai, United Arab Emirates",
    ],
  ])(
    "sends the seller the shipping address for %s",
    async (country, city, region, postcode, formatted) => {
      mockGetLocalStorageData.mockReturnValue({
        ...DEFAULT_LOCAL_STORAGE_DATA,
        tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
      });
      const { setCashuPaymentSent } = renderProductInvoiceCard({
        shippingType: "Added Cost",
        shippingCost: 100,
      });
      const quote = makeShippingQuote(500, 500, 0);
      mockFetchJsonOnce(quote);
      selectShipping();
      fillShippingForm({
        Name: "Ada Lovelace",
        Address: "123 Main St",
        City: city,
        "Postal Code": postcode,
        "State/Province": region,
        Country: country,
      });
      mockFetchJsonOnce(quote);

      const payButton = screen.getByRole("button", { name: /Pay with Cashu/ });
      await waitFor(() => expect(payButton).toBeEnabled());
      fireEvent.click(payButton);

      await waitFor(
        () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
        {
          timeout: 5000,
        }
      );
      const shippingCall = mockConstructGiftWrappedEvent.mock.calls.find(
        ([, recipient, , subject]) =>
          recipient === SELLER_PUBKEY && subject === "order-info"
      );

      expect(shippingCall).toBeDefined();
      expect(shippingCall![2]).toBe(
        `Please ship the product to Ada Lovelace at 123 Main St, ${formatted}.`
      );
      expect(shippingCall![4]).toEqual(
        expect.objectContaining({
          quantity: 1,
          address: `Ada Lovelace, 123 Main St, ${formatted}`,
          donationAmount: 11,
          donationPercentage: 2.1,
        })
      );
    }
  );

  it("includes pickup and excludes shipping address when formType is 'contact'", async () => {
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
    });
    const { setCashuPaymentSent } = renderProductInvoiceCard({
      shippingType: "Pickup",
      pickupLocations: ["Downtown Store"],
    });
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    fireEvent.change(screen.getByLabelText("Pickup Location"), {
      target: { value: "Downtown Store" },
    });
    mockFetchJsonOnce(makeMintQuoteResponse());

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      {
        timeout: 5000,
      }
    );
    const paymentCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, , subject]) =>
        recipient === SELLER_PUBKEY && subject === "order-payment"
    );

    expect(paymentCall).toBeDefined();
    expect(paymentCall![2]).toBe(
      "This is a Cashu token payment from npub1buyer for your Test Item listing (pickup at: Downtown Store) on Shopstr: cashuAmocktoken"
    );
    expect(paymentCall![4]).toEqual(
      expect.objectContaining({
        quantity: 1,
        pickup: "Downtown Store",
        address: undefined,
        donationAmount: 11,
        donationPercentage: 2.1,
      })
    );
  });
});

describe("handleNWCPayment", () => {
  function renderNwcReadyToPay() {
    const rendered = renderProductInvoiceCard(
      makeDigitalProduct(),
      {},
      { nwc: connectedNWCContextValue() }
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("pays via NostrWebLNProvider and calls setInvoiceIsPaid(true) on success", async () => {
    const { setInvoiceIsPaid } = renderNwcReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest
        .fn()
        .mockResolvedValue([{ id: "ks1", amount: 1000, secret: "s1" }]),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with MyWallet/ }));

    await waitFor(() => expect(mockNostrWebLNProvider).toHaveBeenCalled());
    await waitFor(() => expect(setInvoiceIsPaid).toHaveBeenCalledWith(true), {
      timeout: 8000,
    });
  }, 10000);

  const nwcErrorCases: Array<[string, RegExp]> = [
    ["INSUFFICIENT_BALANCE", /insufficient balance/i],
    ["QUOTA_EXCEEDED", /spending quota/i],
    ["PAYMENT_FAILED", /check your wallet and try again/i],
    ["RATE_LIMITED", /too quickly/i],
  ];

  it.each(nwcErrorCases)(
    "maps %s to a distinct FailureModal message",
    async (code, expectedText) => {
      renderNwcReadyToPay();
      mockFetchJsonOnce(makeMintQuoteResponse());
      mockNostrWebLNProvider.mockImplementation(() => ({
        enable: jest.fn().mockResolvedValue(undefined),
        sendPayment: jest.fn().mockRejectedValue({ code }),
        close: jest.fn(),
      }));

      fireEvent.click(
        screen.getByRole("button", { name: /Pay with MyWallet/ })
      );

      expect(await screen.findByText(expectedText)).toBeInTheDocument();
    }
  );

  it("shows FailureModal directly for NWC failures (unlike Lightning/Cashu, which delegate to parent callbacks)", async () => {
    const { setInvoiceGenerationFailed, setCashuPaymentFailed } =
      renderNwcReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    mockNostrWebLNProvider.mockImplementation(() => ({
      enable: jest.fn().mockResolvedValue(undefined),
      sendPayment: jest.fn().mockRejectedValue(new Error("boom")),
      close: jest.fn(),
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with MyWallet/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "NWC Error: boom"
    );
    expect(setInvoiceGenerationFailed).not.toHaveBeenCalled();
    expect(setCashuPaymentFailed).not.toHaveBeenCalled();
  });
});

describe("payment-confirmed session summary", () => {
  function renderLightningReadyToPay() {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const rendered = renderProductInvoiceCard(makeDigitalProduct());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  function stubPaidWallet() {
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest
        .fn()
        .mockResolvedValue([{ id: "ks1", amount: 1000, secret: "s1" }]),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));
  }

  it("persists an order summary to sessionStorage['orderSummary'] once paymentConfirmed becomes true", async () => {
    const { productData, setInvoiceIsPaid } = renderLightningReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());
    stubPaidWallet();

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() => expect(setInvoiceIsPaid).toHaveBeenCalledWith(true), {
      timeout: 8000,
    });
    // The summary is written by an effect after the paymentConfirmed render
    // commits, which can land after setInvoiceIsPaid is observed.
    await waitFor(() =>
      expect(sessionStorage.getItem("orderSummary")).not.toBeNull()
    );

    const summary = JSON.parse(sessionStorage.getItem("orderSummary")!);
    expect(summary.productTitle).toBe(productData.title);
    expect(summary.paymentMethod).toBe("lightning");
    expect(summary.orderId).toBeTruthy();
  }, 10000);

  it.each([
    ["the shipping cost of a sats listing", "SATS", 1000, 100, 1100, "100"],
    ["a USD shipping cost in sats", "USD", 10, 2, 12000, "2000"],
    ["no shipping cost when it was waived", "USD", 10, 0, 10000, undefined],
  ])(
    "saves %s in the order summary",
    async (_case, currency, price, shippingCost, amount, expected) => {
      const { setInvoiceIsPaid } = renderProductInvoiceCard({
        shippingType: "Added Cost",
        currency,
        price,
        shippingCost: shippingCost || 2,
      });
      const quote = makeMintQuoteResponse({
        amount,
        pricing: {
          currency,
          unitPrice: price,
          subtotal: price,
          shippingCost,
          total: price + shippingCost,
        },
      });
      mockFetchJsonOnce(quote);
      selectShipping();
      fillShippingForm({
        Name: "Ada Lovelace",
        Address: "123 Main St",
        City: "Metropolis",
        "Postal Code": "12345",
        "State/Province": "NY",
        Country: "USA",
      });
      const payButton = screen.getByRole("button", {
        name: /Pay with Lightning/,
      });
      await waitFor(() => expect(payButton).toBeEnabled());

      mockGetSatoshiValue.mockResolvedValue(amount);
      mockFetchJsonOnce(quote);
      stubPaidWallet();
      fireEvent.click(payButton);

      await waitFor(() => expect(setInvoiceIsPaid).toHaveBeenCalledWith(true), {
        timeout: 8000,
      });
      await waitFor(() =>
        expect(sessionStorage.getItem("orderSummary")).not.toBeNull()
      );

      const summary = JSON.parse(sessionStorage.getItem("orderSummary")!);
      expect(summary.amount).toBe(String(amount));
      expect(summary.currency).toBe("sats");
      expect(summary.shippingCost).toBe(expected);
    },
    10000
  );

  it("sends the order/contact message via ChatsContext.addNewlyCreatedMessageEvent", async () => {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const addNewlyCreatedMessageEvent = jest.fn();
    const { setInvoiceIsPaid } = renderProductInvoiceCard(
      makeDigitalProduct(),
      {},
      { chats: { addNewlyCreatedMessageEvent } }
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockFetchJsonOnce(makeMintQuoteResponse());
    stubPaidWallet();

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() => expect(setInvoiceIsPaid).toHaveBeenCalledWith(true), {
      timeout: 8000,
    });
    expect(addNewlyCreatedMessageEvent).toHaveBeenCalled();
  }, 10000);
});

describe("buyer receipt filing into chat history (checkout path)", () => {
  function renderCashuReadyToPay() {
    const addNewlyCreatedMessageEvent = jest.fn();
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
    });
    const rendered = renderProductInvoiceCard(
      makeDigitalProduct(),
      {},
      { chats: { addNewlyCreatedMessageEvent } }
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return { ...rendered, addNewlyCreatedMessageEvent };
  }

  it("files the order receipt rumor into chatsContext after a successful checkout message send", async () => {
    const { setCashuPaymentSent, addNewlyCreatedMessageEvent } =
      renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 5000 }
    );
    await waitFor(
      () =>
        expect(addNewlyCreatedMessageEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            sig: "",
            read: false,
            tags: expect.arrayContaining([
              ["p", BUYER_PUBKEY],
              ["subject", "order-receipt"],
            ]),
          }),
          true
        ),
      { timeout: 9000 }
    );
  }, 15000);

  it("delivers checkout order messages non-strictly (no durable-cache or relay-delivery requirements)", async () => {
    const { setCashuPaymentSent } = renderCashuReadyToPay();
    mockFetchJsonOnce(makeMintQuoteResponse());

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 5000 }
    );
    expect(mockSendGiftWrappedMessageEvent).toHaveBeenCalled();
    for (const call of mockSendGiftWrappedMessageEvent.mock.calls) {
      expect(call[3]).toBeUndefined();
    }
  }, 15000);

  it("never files a phantom order-receipt rumor into chatsContext when every send attempt fails", async () => {
    // sendGiftWrappedMessageEvent rejects on every attempt, so the inquiry
    // and receipt sends each exhaust their retries (1s + 2s backoff). The
    // payment itself still succeeds, and the buyer's chat history must not
    // gain a receipt for a message that never went out.
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    mockSendGiftWrappedMessageEvent.mockRejectedValue(
      new Error("relays unreachable")
    );

    try {
      const { setCashuPaymentSent, addNewlyCreatedMessageEvent } =
        renderCashuReadyToPay();
      mockFetchJsonOnce(makeMintQuoteResponse());

      fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

      // The receipt send is awaited inside the checkout flow before
      // setCashuPaymentSent(true) fires, so reaching it means every receipt
      // retry has already failed.
      await waitFor(
        () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
        { timeout: 20000 }
      );
      expect(mockSendGiftWrappedMessageEvent).toHaveBeenCalled();

      const receiptFilings = addNewlyCreatedMessageEvent.mock.calls.filter(
        ([event]) =>
          (event as { tags?: string[][] }).tags?.some(
            (tag) => tag[0] === "subject" && tag[1] === "order-receipt"
          )
      );
      expect(receiptFilings).toHaveLength(0);
    } finally {
      consoleErrorSpy.mockRestore();
      mockSendGiftWrappedMessageEvent.mockResolvedValue(undefined);
    }
  }, 30000);

  it("recovers live keep and unsent seller proofs (not spent original proofs) when donation swap fails", async () => {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    renderProductInvoiceCard(makeDigitalProduct());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockFetchJsonOnce(makeMintQuoteResponse());

    const originalProof = {
      id: "ks1",
      amount: 1000,
      secret: "original-spent-secret",
      C: "C_orig",
    };
    const keepProof = {
      id: "ks1",
      amount: 21,
      secret: "keep-after-seller-swap",
      C: "C_keep",
    };
    const sellerSend = {
      id: "ks1",
      amount: 979,
      secret: "unsent-seller-send",
      C: "C_send",
    };

    const checkProofsStates = jest
      .fn()
      .mockResolvedValue([{ state: "UNSPENT" }, { state: "UNSPENT" }]);
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest.fn().mockResolvedValue([originalProof]),
      checkProofsStates,
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));

    mockResolveSellerCheckoutProfile.mockResolvedValueOnce({
      content: { payment_preference: "ecash", shopstr_donation: 2.1 },
    });

    mockSafeSwap
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [keepProof],
        send: [sellerSend],
      })
      .mockResolvedValueOnce({
        status: "unswapped",
        keep: [],
        send: [],
        errorMessage: "donation swap failed",
      });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(
      await screen.findByText(
        /couldn't be delivered to the seller/i,
        {},
        { timeout: 8000 }
      )
    ).toBeInTheDocument();

    expect(checkProofsStates).toHaveBeenCalledWith([keepProof, sellerSend]);
    expect(recoverProofsToBuyerWallet).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.any(String),
      [keepProof, sellerSend],
      1000
    );
  }, 15000);
});

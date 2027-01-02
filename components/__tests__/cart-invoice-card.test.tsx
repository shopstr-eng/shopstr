import {
  act,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import "@testing-library/jest-dom";

import CartInvoiceCard from "../cart-invoice-card";
import CartPage from "@/pages/cart";
import {
  makeProductData,
  renderWithCheckoutContext,
  installFetchMock,
  mockFetchJsonOnce,
  connectedNWCContextValue,
  type CheckoutContextOverrides,
} from "@/test-utils/checkout-test-helpers";
import { getLocalStorageData } from "@/utils/nostr/nostr-helper-functions";
import { storage, STORAGE_KEY_PREFIXES } from "@/utils/storage";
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
import {
  recoverProofsToBuyerWallet,
  withDeadline,
} from "@/utils/cashu/wallet-recovery";
import {
  markMintQuoteClaimed,
  updatePendingMintQuote,
} from "@/utils/cashu/pending-mint-operations";
import { getPendingSellerLightningPayouts } from "@/utils/payments/pending-lightning-payouts";
import {
  isHodlEscrowFeatureEnabled,
  quoteHodlCheckout,
} from "@/utils/lightning/hodl-order-client";
import { NostrWebLNProvider } from "@getalby/sdk";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import type { ProductTotalsInSats } from "@/utils/cart-totals";
import type { NostrEvent, ShopProfile } from "@/utils/types/types";

// ── Module mocks ──────────────────────────────────────────────────────────────

jest.mock("next/router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/components/storefront/storefront-theme-wrapper", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/components/utility-components/protected-route", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));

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
    value,
    selectedKeys,
    isRequired,
  }: any) => {
    const id = React.useId();
    return (
      <div>
        <label htmlFor={id}>{label}</label>
        <select
          id={id}
          value={value ?? selectedKeys?.[0] ?? ""}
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

  const Checkbox = ({ isSelected, onValueChange, children }: any) =>
    React.createElement(
      "label",
      null,
      React.createElement("input", {
        type: "checkbox",
        checked: !!isSelected,
        onChange: (e: any) => onValueChange?.(e.target.checked),
      }),
      children
    );

  return {
    Button: ({
      children,
      onClick,
      onPress,
      isDisabled,
      disabled,
      isLoading,
    }: any) =>
      React.createElement(
        "button",
        {
          type: "button",
          onClick: onClick ?? onPress,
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
    Checkbox,
    Card: ({ children }: any) => React.createElement("div", null, children),
    CardHeader: ({ children }: any) =>
      React.createElement("div", null, children),
    CardBody: ({ children }: any) => React.createElement("div", null, children),
    Divider: () => React.createElement("hr"),
  };
});

jest.mock("@/utils/lightning/hodl-order-client", () => ({
  ...jest.requireActual("@/utils/lightning/hodl-order-client"),
  isHodlEscrowFeatureEnabled: jest.fn().mockReturnValue(false),
  quoteHodlCheckout: jest.fn(),
}));

jest.mock("@heroicons/react/24/outline", () => ({
  BanknotesIcon: () => null,
  BoltIcon: () => null,
  CheckIcon: () => null,
  ClipboardIcon: () => null,
  MinusIcon: () => null,
  PlusIcon: () => null,
  ShoppingBagIcon: () => null,
  TruckIcon: () => null,
  WalletIcon: () => null,
  XCircleIcon: () => null,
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

jest.mock("@/utils/lightning/hodl-order-client", () => ({
  ...jest.requireActual("@/utils/lightning/hodl-order-client"),
  isHodlEscrowFeatureEnabled: jest.fn().mockReturnValue(false),
  quoteHodlCheckout: jest.fn(),
}));

jest.mock("@/utils/cashu/wallet-recovery", () => ({
  ...jest.requireActual("@/utils/cashu/wallet-recovery"),
  recoverProofsToBuyerWallet: jest.fn().mockResolvedValue(undefined),
  withDeadline: jest.fn((fn: () => Promise<unknown>) => fn()),
}));

jest.mock("@/utils/cashu/p2pk-escrow-records", () => ({
  createBuyerP2pkEscrowRecord: jest.fn().mockReturnValue({}),
  persistBuyerP2pkEscrowRecord: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/nostr/key-utilities", () => ({
  generateKeys: jest
    .fn()
    .mockResolvedValue({ nsec: "nsec1mock", npub: "npub1mock" }),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  ...require("@/test-utils/checkout-test-helpers").mockNostrHelperFunctionsModule(),
  saveAddress: jest.fn(),
}));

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

// ── Fixtures & render helper ─────────────────────────────────────────────────

const BUYER_PUBKEY = "buyer_pubkey";
const encryptToken = jest.fn().mockResolvedValue("encrypted-seller-token");

function quarantinedPayments() {
  return Object.keys(localStorage)
    .filter((key) =>
      key.startsWith(STORAGE_KEY_PREFIXES.QUARANTINED_CART_PAYMENT)
    )
    .map((key) => JSON.parse(localStorage.getItem(key)!));
}

const DEFAULT_LOCAL_STORAGE_DATA = {
  mints: ["https://mint.example.com"],
  tokens: [] as { id: string; amount: number; secret: string }[],
  history: [] as unknown[],
};

function makeCartProduct(
  overrides: Partial<Omit<ProductData, "shippingType">> & {
    shippingType?: string;
  } = {}
) {
  return makeProductData({
    shippingType: "N/A",
    price: 1000,
    totalCost: 1000,
    ...overrides,
  } as Partial<ProductData>);
}

interface RenderCartOptions {
  quantities?: Record<string, number>;
  shippingTypes?: Record<string, string>;
  appliedDiscounts?: Record<string, number>;
  discountCodes?: Record<string, string>;
  onBackToCart?: () => void;
  onListingsChanged?: React.ComponentProps<
    typeof CartInvoiceCard
  >["onListingsChanged"];
  shopProfiles?: Map<string, ShopProfile>;
}

function renderCartInvoiceCard(
  products: ProductData[],
  options: RenderCartOptions = {},
  contextOverrides: CheckoutContextOverrides = {}
) {
  const quantities =
    options.quantities ?? Object.fromEntries(products.map((p) => [p.id, 1]));
  const shippingTypes =
    options.shippingTypes ??
    Object.fromEntries(products.map((p) => [p.id, p.shippingType || "N/A"]));
  const productTotalsInSats: ProductTotalsInSats = Object.fromEntries(
    products.map((p) => [p.id, (p.price ?? 0) * (quantities[p.id] || 1)])
  );
  const subtotalCost = Object.values(productTotalsInSats).reduce(
    (a, b) => a + b,
    0
  );

  const setInvoiceIsPaid = jest.fn();
  const setInvoiceGenerationFailed = jest.fn();
  const setCashuPaymentSent = jest.fn();
  const setCashuPaymentFailed = jest.fn();
  const onBackToCart = options.onBackToCart ?? jest.fn();

  const rendered = renderWithCheckoutContext(
    <CartInvoiceCard
      products={products}
      quantities={quantities}
      shippingTypes={shippingTypes}
      productTotalsInSats={productTotalsInSats}
      subtotalCost={subtotalCost}
      appliedDiscounts={options.appliedDiscounts}
      discountCodes={options.discountCodes}
      onBackToCart={onBackToCart}
      onListingsChanged={options.onListingsChanged}
      shopProfiles={options.shopProfiles}
      setInvoiceIsPaid={setInvoiceIsPaid}
      setInvoiceGenerationFailed={setInvoiceGenerationFailed}
      setCashuPaymentSent={setCashuPaymentSent}
      setCashuPaymentFailed={setCashuPaymentFailed}
    />,
    {
      signer: {
        pubkey: BUYER_PUBKEY,
        isLoggedIn: true,
        signer: { encrypt: encryptToken },
      },
      ...contextOverrides,
    }
  );

  return {
    products,
    quantities,
    shippingTypes,
    productTotalsInSats,
    subtotalCost,
    setInvoiceIsPaid,
    setInvoiceGenerationFailed,
    setCashuPaymentSent,
    setCashuPaymentFailed,
    onBackToCart,
    ...rendered,
  };
}

function makeDigitalCart(): [ProductData, ProductData] {
  return [
    makeCartProduct({ id: "prod-a", pubkey: "seller_a", price: 1000 }),
    makeCartProduct({ id: "prod-b", pubkey: "seller_b", price: 500 }),
  ];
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
    const accessibleName =
      label === "Country" ? /^Select Country$/i : new RegExp(`^${label}`, "i");
    fireEvent.change(screen.getByRole("textbox", { name: accessibleName }), {
      target: { value },
    });
  });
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

describe("order-type button visibility (uniqueShippingTypes branching)", () => {
  it("shows only a single 'Mixed delivery' button when the cart has multiple distinct shippingTypes", () => {
    renderCartInvoiceCard([
      makeCartProduct({ id: "prod-a", shippingType: "Free/Pickup" }),
      makeCartProduct({ id: "prod-b", shippingType: "Added Cost" }),
    ]);

    expect(
      screen.getByRole("button", { name: /^Mixed delivery/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Free shipping/ })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Pickup/ })
    ).not.toBeInTheDocument();
  });

  it("reveals the free-pickup preference sub-screen after choosing 'Mixed delivery' when the mix includes a pickup-capable type", () => {
    renderCartInvoiceCard([
      makeCartProduct({ id: "prod-a", shippingType: "Free/Pickup" }),
      makeCartProduct({ id: "prod-b", shippingType: "Added Cost" }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Mixed delivery/ }));

    expect(
      screen.getByText("Shipping/Pickup Products Preference")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Free shipping/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Pickup/ })).toBeInTheDocument();
  });

  it("shows only a shipping button when every item's shippingType is the single type 'Added Cost'", () => {
    renderCartInvoiceCard([
      makeCartProduct({ id: "prod-a", shippingType: "Added Cost" }),
      makeCartProduct({ id: "prod-b", shippingType: "Added Cost" }),
    ]);

    expect(
      screen.getByRole("button", { name: /^Online order with shipping/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Mixed delivery/ })
    ).not.toBeInTheDocument();
  });

  it("shows shipping and pickup buttons directly when every item shares the single type 'Free/Pickup'", () => {
    renderCartInvoiceCard([
      makeCartProduct({ id: "prod-a", shippingType: "Free/Pickup" }),
      makeCartProduct({ id: "prod-b", shippingType: "Free/Pickup" }),
    ]);

    expect(
      screen.getByRole("button", { name: /^Free shipping/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Pickup/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Mixed delivery/ })
    ).not.toBeInTheDocument();
  });
});

describe("cart pickup locations", () => {
  it.each([
    { shippingType: "Pickup", orderType: /^Online order/ },
    { shippingType: "Free/Pickup", orderType: /^Pickup/ },
  ])(
    "requires a location for $shippingType in a pickup order",
    ({ shippingType, orderType }) => {
      renderCartInvoiceCard([
        makeCartProduct({
          title: "Coffee",
          shippingType,
          pickupLocations: ["Downtown", "Uptown"],
        }),
      ]);

      fireEvent.click(screen.getByRole("button", { name: orderType }));

      const location = screen.getByRole("combobox", {
        name: /Coffee - Pickup Location/,
      });
      const pay = screen.getByRole("button", { name: /Pay with Lightning/ });
      expect(pay).toBeDisabled();
      fireEvent.change(location, { target: { value: "Uptown" } });
      expect(pay).toBeEnabled();
      fireEvent.change(location, { target: { value: "" } });
      expect(pay).toBeDisabled();
    }
  );

  it("preselects the only pickup location and enables payment", () => {
    renderCartInvoiceCard([
      makeCartProduct({
        title: "Coffee",
        shippingType: "Pickup",
        pickupLocations: ["Market"],
      }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Online order/ }));

    expect(
      screen.getByRole("combobox", { name: /Coffee - Pickup Location/ })
    ).toHaveValue("Market");
    expect(
      screen.getByRole("button", { name: /Pay with Lightning/ })
    ).toBeEnabled();
  });

  it("explains how to coordinate pickup when no locations are configured", () => {
    renderCartInvoiceCard([makeCartProduct({ shippingType: "Pickup" })]);

    fireEvent.click(screen.getByRole("button", { name: /^Online order/ }));

    expect(
      screen.queryByRole("combobox", { name: /Pickup Location/ })
    ).toBeNull();
    expect(
      screen.getByText(
        /coordinate pickup details with the seller after payment/i
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Pay with Lightning/ })
    ).toBeEnabled();
  });

  it("requires pickup only for the pickup item when the flexible item ships", () => {
    renderCartInvoiceCard([
      makeCartProduct({
        id: "pickup",
        title: "Coffee",
        shippingType: "Pickup",
        pickupLocations: ["Downtown", "Uptown"],
      }),
      makeCartProduct({
        id: "flexible",
        title: "Tea",
        shippingType: "Free/Pickup",
        pickupLocations: ["Market"],
      }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Mixed delivery/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Free shipping/ }));

    const location = screen.getByRole("combobox", {
      name: /Coffee - Pickup Location/,
    });
    expect(
      screen.queryByRole("combobox", { name: /Tea - Pickup Location/ })
    ).toBeNull();
    const pay = screen.getByRole("button", { name: /Pay with Lightning/ });
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Arlington",
      "Postal Code": "22201",
      "State/Province": "VA",
      Country: "USA",
    });
    expect(pay).toBeDisabled();
    fireEvent.change(location, { target: { value: "Downtown" } });
    expect(pay).toBeEnabled();
  });

  it("includes the chosen location in the pickup item's payment and order summary", async () => {
    const pickup = makeCartProduct({
      id: "pickup",
      pubkey: "seller_pickup",
      title: "Coffee",
      shippingType: "Pickup",
      pickupLocations: ["Downtown", "Uptown"],
    });
    const shipped = makeCartProduct({
      id: "shipped",
      pubkey: "seller_shipped",
      title: "Tea",
      shippingType: "Added Cost",
    });
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 4000, secret: "s1" }],
    });
    const { products, setCashuPaymentSent } = renderCartInvoiceCard([
      pickup,
      shipped,
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Mixed delivery/ }));
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Arlington",
      "Postal Code": "22201",
      "State/Province": "VA",
      Country: "USA",
    });
    const pay = screen.getByRole("button", { name: /Pay with Cashu/ });
    expect(pay).toBeDisabled();
    fireEvent.change(
      screen.getByRole("combobox", { name: /Coffee - Pickup Location/ }),
      {
        target: { value: "Uptown" },
      }
    );
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    fireEvent.click(pay);

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 9000 }
    );
    const paymentFor = (seller: string) =>
      mockConstructGiftWrappedEvent.mock.calls.find(
        ([, recipient, , subject]) =>
          recipient === seller && subject === "order-payment"
      )?.[4];
    expect(paymentFor("seller_pickup")).toEqual(
      expect.objectContaining({ pickup: "Uptown" })
    );
    expect(paymentFor("seller_shipped")).toBeDefined();
    expect(paymentFor("seller_shipped")?.pickup).toBeUndefined();
    expect(
      JSON.parse(sessionStorage.getItem("orderSummary") ?? "{}").cartItems
    ).toEqual([
      expect.objectContaining({ title: "Coffee", pickupLocation: "Uptown" }),
      expect.objectContaining({ title: "Tea" }),
    ]);
  }, 12000);

  it("quotes escrow as pickup with the selected location", async () => {
    jest.mocked(isHodlEscrowFeatureEnabled).mockReturnValue(true);
    jest.mocked(quoteHodlCheckout).mockResolvedValue(1000);
    try {
      renderCartInvoiceCard([
        makeCartProduct({
          id: "flexible",
          title: "Tea",
          shippingType: "Free/Pickup",
          pickupLocations: ["Market", "Warehouse"],
        }),
      ]);

      fireEvent.click(screen.getByRole("button", { name: /^Pickup/ }));
      const review = screen.getByRole("button", {
        name: /Review Lightning Escrow/,
      });
      expect(review).toBeDisabled();
      fireEvent.change(
        screen.getByRole("combobox", { name: /Tea - Pickup Location/ }),
        {
          target: { value: "Market" },
        }
      );
      fireEvent.click(review);
      fireEvent.click(
        await screen.findByRole("button", { name: /Review escrow prices/ })
      );

      await waitFor(() =>
        expect(quoteHodlCheckout).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            productId: "flexible",
            formType: "contact",
            fulfillment: expect.objectContaining({
              pickupLocation: "Market",
              address: undefined,
            }),
          })
        )
      );
    } finally {
      jest.mocked(isHodlEscrowFeatureEnabled).mockReturnValue(false);
    }
  });
});

describe("handleOrderTypeSelection", () => {
  it("'shipping' applies shipping-adjusted totals via buildShippingAdjustedProductTotals/getCartShippingPredicate", async () => {
    renderCartInvoiceCard([
      makeCartProduct({
        id: "prod-a",
        shippingType: "Added Cost",
        price: 1000,
        shippingCost: 100,
        currency: "SATS",
      }),
      makeCartProduct({
        id: "prod-b",
        shippingType: "Added Cost",
        price: 500,
        shippingCost: 50,
        currency: "SATS",
      }),
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: /^Online order with shipping/ })
    );

    const totalRow = await screen.findByText("Total:");
    await waitFor(() =>
      expect(
        within(totalRow.closest("div")!).getByText("1,650 sats")
      ).toBeInTheDocument()
    );
  });

  it("'contact' sets isFormValid true and resets totals to the no-shipping subtotal", async () => {
    renderCartInvoiceCard([
      makeCartProduct({
        id: "prod-a",
        shippingType: "Free/Pickup",
        price: 1000,
        shippingCost: 100,
        currency: "SATS",
      }),
      makeCartProduct({
        id: "prod-b",
        shippingType: "Free/Pickup",
        price: 500,
        shippingCost: 50,
        currency: "SATS",
      }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Pickup/ }));

    const totalRow = screen.getByText("Total:").closest("div")!;
    expect(within(totalRow).getByText("1,500 sats")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Pay with Lightning/ })
    ).toBeEnabled();
  });

  it("'combined' prices immediately when there's no mixed shipping/pickup, else defers to the pickup-preference sub-screen", async () => {
    renderCartInvoiceCard([
      makeCartProduct({
        id: "prod-a",
        shippingType: "Added Cost",
        price: 1000,
        shippingCost: 100,
        currency: "SATS",
      }),
      makeCartProduct({
        id: "prod-b",
        shippingType: "Free",
        price: 500,
        shippingCost: 50,
        currency: "SATS",
      }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Mixed delivery/ }));

    expect(
      screen.queryByText("Shipping/Pickup Products Preference")
    ).not.toBeInTheDocument();
    // prod-a: 1000 + 100 shipping; prod-b is "Free", so its tagged 50 is
    // never charged: 1000 + 100 + 500 = 1600
    const totalRow = await screen.findByText("Total:");
    await waitFor(() =>
      expect(
        within(totalRow.closest("div")!).getByText("1,600 sats")
      ).toBeInTheDocument()
    );
  });
});

describe("buildShippingCostsInSats / convertShippingToSats", () => {
  it("converts each non-sats-currency product's shippingCost to sats via getSatoshiValue, without converting sats-currency products", async () => {
    renderCartInvoiceCard([
      makeCartProduct({
        id: "prod-a",
        shippingType: "Added Cost",
        shippingCost: 10,
        currency: "USD",
      }),
      makeCartProduct({
        id: "prod-b",
        shippingType: "Added Cost",
        shippingCost: 5,
        currency: "EUR",
      }),
      makeCartProduct({
        id: "prod-c",
        shippingType: "Added Cost",
        shippingCost: 100,
        currency: "SATS",
      }),
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: /^Online order with shipping/ })
    );

    await waitFor(() => expect(mockGetSatoshiValue).toHaveBeenCalledTimes(2));
    expect(mockGetSatoshiValue).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 10, currency: "USD" })
    );
    expect(mockGetSatoshiValue).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 5, currency: "EUR" })
    );
  });

  it("rolls back to the previous totals via handleShippingConversionError when an FX lookup fails", async () => {
    renderCartInvoiceCard([
      makeCartProduct({
        id: "prod-a",
        shippingType: "Added Cost",
        price: 1000,
        shippingCost: 10,
        currency: "USD",
      }),
    ]);
    mockGetSatoshiValue.mockRejectedValueOnce(new Error("FX lookup down"));

    fireEvent.click(
      screen.getByRole("button", { name: /^Online order with shipping/ })
    );

    expect(
      await screen.findByText(/Could not look up the current USD/)
    ).toBeInTheDocument();
    const totalRow = screen.getByText("Total:").closest("div")!;
    expect(within(totalRow).getByText("1,000 sats")).toBeInTheDocument();
  });
});

interface CartQuoteFixtureOverrides {
  request?: string;
  quote?: string;
  amount?: number;
  mintUrl?: string;
  breakdown?: Record<string, number>;
}

function makeCartQuoteResponse(
  products: ProductData[],
  overrides: CartQuoteFixtureOverrides = {}
) {
  const breakdown =
    overrides.breakdown ??
    Object.fromEntries(products.map((p) => [p.id, p.price ?? 0]));
  const amount =
    overrides.amount ??
    Object.values(breakdown).reduce((a, b) => (a ?? 0) + (b ?? 0), 0);
  return {
    request: overrides.request ?? "lnbc5000n1mockinvoice",
    quote: overrides.quote ?? "quote_id_123",
    amount,
    mintUrl: overrides.mintUrl ?? "https://mint.example.com",
    breakdown,
  };
}

describe("discount display (seller-keyed)", () => {
  it("reads appliedDiscounts/discountCodes by product.pubkey (seller), not product id", () => {
    renderCartInvoiceCard(makeDigitalCart(), {
      appliedDiscounts: { seller_a: 20 },
      discountCodes: { seller_a: "SAVE20" },
    });

    expect(screen.getByText(/SAVE20 \(20%\):/)).toBeInTheDocument();
    expect(screen.getAllByText("Discounted price:")).toHaveLength(1);
  });

  it("shows the whole sats the cart charges, not fractions of a sat", () => {
    // 10% off 999 sats is 899.1, which the cart charges as 900.
    renderCartInvoiceCard(
      [makeCartProduct({ id: "prod-a", pubkey: "seller_a", price: 999 })],
      { appliedDiscounts: { seller_a: 10 } }
    );

    expect(
      screen.getByText("Discounted price:").closest("div")
    ).toHaveTextContent("900 SATS");
    expect(screen.getByText(/\(10%\):/).closest("div")).toHaveTextContent(
      "-99 SATS"
    );
    expect(screen.queryByText(/899\.1|99\.9/)).not.toBeInTheDocument();
  });

  it("forwards discountCodes verbatim into requestCartQuote's body for server re-validation", async () => {
    const products = makeDigitalCart();
    renderCartInvoiceCard(products, {
      appliedDiscounts: { seller_a: 20 },
      discountCodes: { seller_a: "SAVE20" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockFetchJsonOnce(makeCartQuoteResponse(products));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0];
    const body = JSON.parse(requestInit.body);
    expect(body.discountCodes).toEqual({ seller_a: "SAVE20" });
  });
});

describe("onFormSubmit — payment dispatch", () => {
  function renderDigitalReadyToPay(
    extraLocalStorage: Partial<typeof DEFAULT_LOCAL_STORAGE_DATA> = {},
    contextOverrides: CheckoutContextOverrides = {}
  ) {
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      ...extraLocalStorage,
    });
    const rendered = renderCartInvoiceCard(
      makeDigitalCart(),
      {},
      contextOverrides
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("dispatches to handleLightningPayment for any other/undefined paymentType", async () => {
    const { products } = renderDigitalReadyToPay();
    mockFetchJsonOnce(makeCartQuoteResponse(products));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(await screen.findByText("Lightning Invoice")).toBeInTheDocument();
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(requestInit.body).priceOnly).toBe(false);
  });

  it("dispatches to handleCashuPayment when paymentType is 'cashu'", async () => {
    const { products, setCashuPaymentSent, setCashuPaymentFailed } =
      renderDigitalReadyToPay({
        tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
      });
    mockFetchJsonOnce(makeCartQuoteResponse(products));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(requestInit.body).priceOnly).toBe(true);
    expect(screen.queryByText("Lightning Invoice")).not.toBeInTheDocument();
    expect(mockNostrWebLNProvider).not.toHaveBeenCalled();
    // Let the Cashu payment finish here; otherwise it keeps running and calls
    // safeSwap during a later test.
    await waitFor(
      () =>
        expect(
          setCashuPaymentSent.mock.calls.length > 0 ||
            setCashuPaymentFailed.mock.calls.length > 0
        ).toBe(true),
      { timeout: 9000 }
    );
  });

  it("dispatches to handleNWCPayment when paymentType is 'nwc'", async () => {
    const { products } = renderDigitalReadyToPay(
      {},
      {
        nwc: connectedNWCContextValue(),
      }
    );
    mockFetchJsonOnce(makeCartQuoteResponse(products));

    fireEvent.click(screen.getByRole("button", { name: /Pay with MyWallet/ }));

    await waitFor(() => expect(mockNostrWebLNProvider).toHaveBeenCalled());
  });

  it("blocks submission when totalCost < 1 sat", async () => {
    const zeroPriceProduct = makeCartProduct({
      id: "prod-free",
      pubkey: "seller_free",
      price: 0,
      totalCost: 0,
    });
    renderCartInvoiceCard([zeroPriceProduct]);
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(
      await screen.findByText("Payment failed. Please try again.")
    ).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe("requestCartQuote / applyServerPricing", () => {
  function renderDigitalReadyToPay() {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const rendered = renderCartInvoiceCard(makeDigitalCart());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("applies the server-computed per-item breakdown to currentProductTotalsInSats/totalCost", async () => {
    const { products } = renderDigitalReadyToPay();
    mockFetchJsonOnce(
      makeCartQuoteResponse(products, {
        breakdown: { "prod-a": 900, "prod-b": 450 },
      })
    );
    // Stall right after applyServerPricing runs so the assertion below is
    // deterministic (no need to drive the whole polling loop to completion).
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: () => new Promise(() => {}),
      checkMintQuoteBolt11: jest.fn(),
      mintProofsBolt11: jest.fn(),
      keyChain: { getKeysets: jest.fn() },
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    const totalRow = await screen.findByText("Total:");
    await waitFor(() =>
      expect(
        within(totalRow.closest("div")!).getByText("1,350 sats")
      ).toBeInTheDocument()
    );
  });

  it("rejects a server total outside tolerance (max(2, ceil(totalCost*0.01)))", async () => {
    const products = makeDigitalCart();
    renderCartInvoiceCard(
      products,
      {},
      {
        nwc: connectedNWCContextValue(),
      }
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockFetchJsonOnce(
      makeCartQuoteResponse(products, {
        breakdown: { "prod-a": 5000, "prod-b": 5000 },
        amount: 10000,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with MyWallet/ }));

    expect(await screen.findByText(/verified cart total/)).toBeInTheDocument();
  });
});

describe("reviewing edited cart listings", () => {
  const updatedListing: NostrEvent = {
    id: "prod-a-v2",
    pubkey: "seller_a",
    kind: 30402,
    created_at: 2,
    content: "New description",
    sig: "signature",
    tags: [
      ["d", "d-a"],
      ["title", "Updated mug"],
      ["price", "1100", "sats"],
      ["shipping", "Added Cost", "10", "sats"],
      ["quantity", "4"],
      ["size", "M", "3"],
      ["volume", "500ml", "1200"],
    ],
  };
  const updates = [{ productId: "prod-a", event: updatedListing }];

  function mockChangedListing() {
    mockFetchJsonOnce(
      { code: "cart_listings_changed", updates },
      { ok: false, status: 409 }
    );
  }

  it.each(["Lightning", "Cashu", "MyWallet"])(
    "stops %s checkout before opening a wallet",
    async (method) => {
      mockGetLocalStorageData.mockReturnValue({
        ...DEFAULT_LOCAL_STORAGE_DATA,
        tokens: [{ id: "ks1", amount: 1500, secret: "s1" }],
      });
      const onListingsChanged = jest.fn();
      const { setInvoiceGenerationFailed, setCashuPaymentFailed } =
        renderCartInvoiceCard(
          makeDigitalCart(),
          { onListingsChanged },
          { nwc: connectedNWCContextValue() }
        );
      const sendPayment = jest.fn();
      Object.defineProperty(window, "webln", {
        configurable: true,
        value: {
          enable: jest.fn().mockResolvedValue(undefined),
          isEnabled: jest.fn().mockResolvedValue(true),
          sendPayment,
        },
      });
      try {
        mockChangedListing();
        fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
        fireEvent.click(
          screen.getByRole("button", {
            name: new RegExp(`^Pay with ${method}`),
          })
        );

        await waitFor(() =>
          expect(onListingsChanged).toHaveBeenCalledWith(updates)
        );
        expect(mockCashuWalletCtor).not.toHaveBeenCalled();
        expect(mockNostrWebLNProvider).not.toHaveBeenCalled();
        expect(mockSafeSwap).not.toHaveBeenCalled();
        expect(sendPayment).not.toHaveBeenCalled();
        expect(setInvoiceGenerationFailed).not.toHaveBeenCalled();
        expect(setCashuPaymentFailed).not.toHaveBeenCalled();
      } finally {
        Reflect.deleteProperty(window, "webln");
      }
    }
  );

  async function enterCartCheckout(products: ProductData[]) {
    localStorage.setItem("cart", JSON.stringify(products));
    renderWithCheckoutContext(<CartPage />);
    await screen.findByText(/Subtotal \(2 items\): 2500 sats/);
    fireEvent.click(
      screen.getByRole("button", { name: /proceed to checkout/i })
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockChangedListing();
    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));
    return screen.findByRole("button", { name: /Review listing updates/i });
  }

  it("refreshes the edited line, preserves the cart, and requests a new quote on retry", async () => {
    const untouched = makeCartProduct({
      id: "prod-b",
      pubkey: "seller_b",
      price: 500,
      title: "Another item",
      images: ["/no-image-placeholder.png"],
    });
    const review = await enterCartCheckout([
      makeCartProduct({
        id: "prod-a",
        pubkey: "seller_a",
        d: "d-a",
        selectedQuantity: 2,
        selectedSize: "M",
        selectedVolume: "500ml",
        volumePrice: 1000,
        title: "Original mug",
      }),
      untouched,
    ]);
    expect(
      screen.getByRole("button", { name: /proceed to checkout/i })
    ).toBeDisabled();
    expect(JSON.parse(localStorage.getItem("cart")!)[0].id).toBe("prod-a");

    fireEvent.click(review);
    expect(await screen.findByText("Updated mug")).toBeInTheDocument();
    expect(screen.getByText("Another item")).toBeInTheDocument();
    expect(
      await screen.findByText(/Subtotal \(2 items\): 2900 sats/)
    ).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("cart")!)).toMatchObject([
      {
        id: "prod-a-v2",
        selectedQuantity: 2,
        selectedSize: "M",
        selectedVolume: "500ml",
        price: 1100,
        volumePrice: 1200,
        shippingType: "Added Cost",
        shippingCost: 10,
      },
      untouched,
    ]);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockCashuWalletCtor).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: /proceed to checkout/i })
    );
    fireEvent.click(screen.getByRole("button", { name: /Mixed delivery/i }));
    expect(screen.getByText("Shipping Information")).toBeInTheDocument();
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Arlington",
      "Postal Code": "22201",
      "State/Province": "VA",
      Country: "USA",
    });
    mockFetchJsonOnce(
      makeCartQuoteResponse([], {
        breakdown: { "prod-a-v2": 2420, "prod-b": 500 },
      })
    );
    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));
    await waitFor(() => expect(mockCashuWalletCtor).toHaveBeenCalledTimes(1));
    const [, request] = (global.fetch as jest.Mock).mock.calls[1];
    expect(JSON.parse(request.body)).toMatchObject({
      formType: "combined",
      items: [
        {
          productId: "prod-a-v2",
          quantity: 2,
          selectedSize: "M",
          selectedVolume: "500ml",
        },
        { productId: "prod-b", quantity: 1 },
      ],
    });
    expect(await screen.findByText("Lightning Invoice")).toBeInTheDocument();
  });

  it("keeps a removed variant visible and blocks checkout until the buyer removes it", async () => {
    const review = await enterCartCheckout([
      makeCartProduct({
        id: "prod-a",
        pubkey: "seller_a",
        d: "d-a",
        selectedQuantity: 2,
        selectedSize: "L",
        selectedVolume: "500ml",
        title: "Original mug",
      }),
      makeCartProduct({ id: "prod-b", pubkey: "seller_b", price: 500 }),
    ]);

    fireEvent.click(review);
    expect(
      screen.getByRole("link", { name: "View updated listing" })
    ).toHaveAttribute("href", "/listing/prod-a-v2");
    expect(screen.getByText(/Invalid size selection/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /proceed to checkout/i })
    ).toBeDisabled();

    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /proceed to checkout/i })
      ).toBeEnabled()
    );
    expect(JSON.parse(localStorage.getItem("cart")!)).toMatchObject([
      { id: "prod-b" },
    ]);
  });
});

describe("invoiceHasBeenPaid polling", () => {
  function renderDigitalReadyToPay() {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const rendered = renderCartInvoiceCard(makeDigitalCart());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("calls setInvoiceIsPaid(true) once the quote reports PAID", async () => {
    const { products, setInvoiceIsPaid } = renderDigitalReadyToPay();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest
        .fn()
        .mockResolvedValue([{ id: "ks1", amount: 1500, secret: "s1" }]),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() => expect(setInvoiceIsPaid).toHaveBeenCalledWith(true), {
      timeout: 8000,
    });
  }, 10000);

  it("retries on UNPAID up to maxRetries=30 (differs from product-invoice-card's 42) with the documented 2100ms delay", async () => {
    jest.useFakeTimers();
    try {
      const { products } = renderDigitalReadyToPay();
      mockFetchJsonOnce(makeCartQuoteResponse(products));
      mockCashuWalletCtor.mockImplementation(() => ({
        loadMint: jest.fn().mockResolvedValue(undefined),
        checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "UNPAID" }),
        mintProofsBolt11: jest.fn(),
        keyChain: { getKeysets: jest.fn() },
      }));

      fireEvent.click(
        screen.getByRole("button", { name: /Pay with Lightning/ })
      );

      await jest.advanceTimersByTimeAsync(0);
      const wallet = mockCashuWalletCtor.mock.results[0]!.value;
      expect(wallet.checkMintQuoteBolt11).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(2100 * 29);
      expect(wallet.checkMintQuoteBolt11).toHaveBeenCalledTimes(30);

      // maxRetries reached — loop exits without further polling.
      await jest.advanceTimersByTimeAsync(2100 * 5);
      expect(wallet.checkMintQuoteBolt11).toHaveBeenCalledTimes(30);
    } finally {
      jest.useRealTimers();
    }
  }, 15000);

  it("[regression] waits and counts retries when checkMintQuoteBolt11 returns an unknown state", async () => {
    jest.useFakeTimers();
    try {
      const { products } = renderDigitalReadyToPay();
      mockFetchJsonOnce(makeCartQuoteResponse(products));
      const checkMintQuoteBolt11 = jest
        .fn()
        .mockResolvedValue({ state: "WEIRD" });
      mockCashuWalletCtor.mockImplementation(() => ({
        loadMint: jest.fn().mockResolvedValue(undefined),
        checkMintQuoteBolt11,
        mintProofsBolt11: jest.fn(),
        keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
      }));

      fireEvent.click(
        screen.getByRole("button", { name: /Pay with Lightning/ })
      );

      await jest.advanceTimersByTimeAsync(0);
      expect(checkMintQuoteBolt11).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(2100);
      expect(checkMintQuoteBolt11).toHaveBeenCalledTimes(2);

      await jest.advanceTimersByTimeAsync(2100 * 28);
      expect(checkMintQuoteBolt11).toHaveBeenCalledTimes(30);

      await jest.advanceTimersByTimeAsync(2100 * 5);
      expect(checkMintQuoteBolt11).toHaveBeenCalledTimes(30);
    } finally {
      jest.useRealTimers();
    }
  }, 15000);
});

describe("sendTokens — per-product loop", () => {
  function renderDigitalReadyToPay() {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const rendered = renderCartInvoiceCard(makeDigitalCart());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  function stubPaidWallet() {
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest
        .fn()
        .mockResolvedValue([{ id: "ks1", amount: 1500, secret: "s1" }]),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));
  }

  function renderSingleSellerCashuCheckout() {
    const products = [
      makeCartProduct({ id: "prod-a", pubkey: "seller_a", price: 1000 }),
    ];
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
    });
    const rendered = renderCartInvoiceCard(products);
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return rendered;
  }

  it("calls safeSwap once per product in the cart (products loop individually, sellers are not consolidated)", async () => {
    const { products, setInvoiceIsPaid } = renderDigitalReadyToPay();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    // No donation swap, to keep the per-product safeSwap count exactly 1:1.
    mockResolveSellerCheckoutProfile.mockResolvedValue({
      content: { shopstr_donation: 0 },
    });
    stubPaidWallet();

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() => expect(setInvoiceIsPaid).toHaveBeenCalledWith(true), {
      timeout: 8000,
    });
    expect(mockSafeSwap).toHaveBeenCalledTimes(2);
  }, 10000);

  it("falls back to an ecash seller payment when Lightning cannot create a melt quote", async () => {
    const { products, setCashuPaymentSent, setCashuPaymentFailed } =
      renderSingleSellerCashuCheckout();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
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
          recipient === "seller_a" &&
          subject === "order-payment" &&
          options?.paymentType === "ecash" &&
          options?.paymentReference === "cashuAmocktoken"
      )
    ).toBe(true);
  });

  it("keeps the successful Lightning order-payment contract unchanged", async () => {
    const { products, setCashuPaymentSent } = renderSingleSellerCashuCheckout();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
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
          recipient === "seller_a" &&
          subject === "order-payment" &&
          options?.paymentType === "lightning" &&
          options?.paymentReference === "seller@getalby.com" &&
          options?.orderAmount === 978
      )
    ).toBe(true);
  });

  it("keeps the address out of a pending Lightning payout for a pickup-only item", async () => {
    const setItemSpy = jest.spyOn(Storage.prototype, "setItem");
    const products = [
      makeCartProduct({
        id: "prod-a",
        pubkey: "seller_a",
        shippingType: "Pickup",
      }),
      makeCartProduct({
        id: "prod-b",
        pubkey: "seller_b",
        shippingType: "Free",
      }),
    ];
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 2000, secret: "s1" }],
    });
    const { setCashuPaymentSent, setCashuPaymentFailed } =
      renderCartInvoiceCard(products);
    fireEvent.click(screen.getByRole("button", { name: /^Mixed delivery/ }));
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Arlington",
      "Postal Code": "22201",
      "State/Province": "VA",
      Country: "USA",
    });
    mockFetchJsonOnce(makeCartQuoteResponse(products));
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
        sellerPubkey: "seller_a",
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
    expect(getPendingSellerLightningPayouts()[0]?.address).toBeUndefined();
    expect(setItemSpy).toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([{ id: "ks1", amount: 17, secret: "keep" }])
    );
  });

  it("passes the complete cart payment contract to the Nostr sending layer", async () => {
    const coffee = makeCartProduct({
      id: "coffee",
      pubkey: "seller_coffee",
      title: "Coffee Beans",
      price: 1000,
      shippingType: "Free/Pickup",
      pickupLocations: ["Warehouse Counter"],
      selectedWeight: "1kg",
      selectedBulkOption: 3,
    });
    const download = makeCartProduct({
      id: "download",
      pubkey: "seller_download",
      title: "Digital Guide",
      price: 500,
      shippingType: "N/A",
    });
    const products = [coffee, download];
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 3500, secret: "s1" }],
    });
    const { setCashuPaymentSent } = renderCartInvoiceCard(products, {
      quantities: { coffee: 3, download: 1 },
    });

    fireEvent.click(screen.getByRole("button", { name: /^Mixed delivery/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Pickup/ }));
    expect(
      screen.getByLabelText(/Coffee Beans - Pickup Location/i)
    ).toHaveValue("Warehouse Counter");
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Arlington",
      "Postal Code": "22201",
      "State/Province": "VA",
      Country: "USA",
    });
    mockFetchJsonOnce(
      makeCartQuoteResponse(products, {
        amount: 3500,
        breakdown: { coffee: 3000, download: 500 },
      })
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 9000 }
    );
    const paymentCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, , subject, options]) =>
        recipient === "seller_coffee" &&
        subject === "order-payment" &&
        options?.productData?.id === "coffee"
    );

    expect(paymentCall).toBeDefined();
    expect(paymentCall![2]).toBe(
      "This is a Cashu token payment from npub1buyer for 3 of your Coffee Beans listing in 1kg (bulk: 3 units) (pickup at: Warehouse Counter) on Shopstr: cashuAmocktoken"
    );
    expect(paymentCall![4]).toEqual(
      expect.objectContaining({
        isOrder: true,
        type: 2,
        orderAmount: 2937,
        productData: expect.objectContaining({
          id: "coffee",
          pubkey: "seller_coffee",
          title: "Coffee Beans",
        }),
        quantity: 3,
        paymentType: "ecash",
        paymentReference: "cashuAmocktoken",
        address: undefined,
        pickup: "Warehouse Counter",
        donationAmount: 63,
        donationPercentage: 2.1,
      })
    );
    const receiptCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, , subject, options]) =>
        recipient === BUYER_PUBKEY &&
        subject === "order-receipt" &&
        options?.productData?.id === "coffee"
    );
    expect(receiptCall?.[4]).toEqual(
      expect.objectContaining({ quantity: 3, pickup: "Warehouse Counter" })
    );
    expect(receiptCall?.[4]?.address).toBeUndefined();
    // Each message carries its own item's total, not the whole cart's.
    const itemAmounts = mockConstructGiftWrappedEvent.mock.calls
      .filter(([, , , subject]) =>
        ["order-receipt", "order-info"].includes(subject)
      )
      .map(([, , , , options]) => [
        options.productData.id,
        options.orderAmount,
      ]);
    expect(itemAmounts).toEqual([
      ["coffee", 3000],
      ["download", 500],
    ]);
    const digitalPayment = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, , subject]) =>
        recipient === "seller_download" && subject === "order-payment"
    );
    expect(digitalPayment).toBeDefined();
    expect(digitalPayment?.[4]?.address).toBeUndefined();
  }, 12000);

  it("recovers the unspent remainder after a later seller swap fails", async () => {
    const { products, setInvoiceIsPaid } = renderDigitalReadyToPay();
    localStorage.setItem("cart", JSON.stringify(products));
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    mockResolveSellerCheckoutProfile.mockResolvedValue({
      content: { shopstr_donation: 0 },
    });
    mockSafeSwap
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [{ id: "ks1", amount: 500, secret: "remaining" }],
        send: [{ id: "ks1", amount: 1000, secret: "sellerA" }],
      })
      .mockResolvedValueOnce({ status: "unswapped", keep: [], send: [] });
    stubPaidWallet();

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() =>
      expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        "https://mint.example.com",
        [{ id: "ks1", amount: 500, secret: "remaining" }],
        500
      )
    );
    expect(setInvoiceIsPaid).not.toHaveBeenCalledWith(true);
    expect(JSON.parse(localStorage.getItem("cart")!)).toEqual([products[1]]);
    const sentForProductA = mockConstructGiftWrappedEvent.mock.calls.some(
      ([, , , subject, options]: any) =>
        subject === "order-payment" && options?.productData?.id === "prod-a"
    );
    expect(sentForProductA).toBe(true);
  }, 10000);

  it.each(["Lightning", "Cashu"])(
    "recovers a prior seller's change after a profile lookup fails during %s checkout",
    async (payment) => {
      const products = makeDigitalCart();
      const remainder = [{ id: "ks1", amount: 500, secret: "change" }];
      localStorage.setItem("cart", JSON.stringify(products));
      mockGetLocalStorageData.mockReturnValue({
        ...DEFAULT_LOCAL_STORAGE_DATA,
        tokens: [{ id: "ks1", amount: 1500, secret: "initial" }],
      });
      stubPaidWallet();
      if (payment === "Cashu") {
        mockCashuWalletCtor.mockImplementation(() => ({
          loadMint: jest.fn().mockResolvedValue(undefined),
          keyChain: {
            getKeysets: jest.fn().mockResolvedValue([{ id: "ks1" }]),
          },
        }));
      }
      renderCartInvoiceCard(products);
      fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
      mockFetchJsonOnce(makeCartQuoteResponse(products));
      mockResolveSellerCheckoutProfile
        .mockResolvedValueOnce({ content: { shopstr_donation: 0 } })
        .mockRejectedValueOnce(new Error("Profile lookup failed"));
      mockSafeSwap.mockResolvedValueOnce({
        status: "swapped",
        keep: remainder,
        send: [{ id: "ks1", amount: 1000, secret: "seller" }],
      });

      fireEvent.click(
        screen.getByRole("button", { name: new RegExp(`Pay with ${payment}`) })
      );
      await screen.findByText(/Some items were already paid/);
      expect(JSON.parse(localStorage.getItem("cart")!)).toEqual([products[1]]);
      if (payment === "Cashu") {
        expect(JSON.parse(localStorage.getItem("tokens")!)).toEqual(remainder);
      } else {
        expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          "https://mint.example.com",
          remainder,
          500
        );
      }
    }
  );

  it("returns the new outputs if the first donation swap fails before seller delivery", async () => {
    const { products } = renderDigitalReadyToPay();
    stubPaidWallet();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    const change = { id: "ks1", amount: 521, secret: "change" };
    const seller = { id: "ks1", amount: 979, secret: "undelivered" };
    mockSafeSwap
      .mockResolvedValueOnce({
        status: "swapped",
        keep: [change],
        send: [seller],
      })
      .mockResolvedValueOnce({ status: "unswapped", keep: [], send: [] });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));
    await screen.findByText(/Checkout stopped/);
    expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "https://mint.example.com",
      [change, seller],
      1500
    );
    expect(mockConstructGiftWrappedEvent).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "recovers seller proofs only if delivery never started (delivery attempted: %s)",
    async (deliveryAttempted) => {
      jest.useFakeTimers();
      try {
        const { products, setInvoiceIsPaid } = renderDigitalReadyToPay();
        localStorage.setItem("cart", JSON.stringify(products));
        stubPaidWallet();
        mockFetchJsonOnce(makeCartQuoteResponse(products));
        mockResolveSellerCheckoutProfile.mockResolvedValue({
          content: { shopstr_donation: 0 },
        });
        const change = { id: "ks1", amount: 500, secret: "change" };
        const seller = { id: "ks1", amount: 1000, secret: "seller" };
        mockSafeSwap.mockResolvedValueOnce({
          status: "swapped",
          keep: [change],
          send: [seller],
        });
        const buildError = new Error("Could not build seller message");
        if (deliveryAttempted) {
          mockConstructGiftWrappedEvent.mockImplementationOnce(
            mockConstructGiftWrappedEvent.getMockImplementation()!
          );
          mockSendGiftWrappedMessageEvent.mockRejectedValueOnce(
            new Error("Seller message delivery timed out")
          );
        } else {
          mockConstructGiftWrappedEvent.mockRejectedValueOnce(buildError);
        }
        mockConstructGiftWrappedEvent
          .mockRejectedValueOnce(buildError)
          .mockRejectedValueOnce(buildError);

        fireEvent.click(
          screen.getByRole("button", { name: /Pay with Lightning/ })
        );
        await act(async () => {
          await jest.advanceTimersByTimeAsync(3000);
        });
        await screen.findByText(
          deliveryAttempted
            ? /seller payment could not be confirmed/
            : /Checkout stopped/
        );
        expect(mockConstructGiftWrappedEvent).toHaveBeenCalledTimes(3);
        expect(mockSendGiftWrappedMessageEvent).toHaveBeenCalledTimes(
          deliveryAttempted ? 1 : 0
        );
        expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledTimes(1);
        expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          "https://mint.example.com",
          deliveryAttempted ? [change] : [change, seller],
          deliveryAttempted ? 500 : 1500
        );
        expect(JSON.parse(localStorage.getItem("cart")!)).toEqual(products);
        expect(setInvoiceIsPaid).not.toHaveBeenCalledWith(true);
        if (deliveryAttempted) {
          expect(updatePendingMintQuote).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({ status: "failed_terminal" })
          );
        } else {
          expect(markMintQuoteClaimed).toHaveBeenCalledWith(expect.any(String));
        }
      } finally {
        jest.useRealTimers();
      }
    }
  );

  it("keeps the seller token in quarantine across all failed sends and only returns the change", async () => {
    jest.useFakeTimers();
    try {
      const { products } = renderDigitalReadyToPay();
      stubPaidWallet();
      mockFetchJsonOnce(makeCartQuoteResponse(products));
      mockResolveSellerCheckoutProfile.mockResolvedValue({
        content: { shopstr_donation: 0 },
      });
      const change = { id: "ks1", amount: 500, secret: "change" };
      mockSafeSwap.mockResolvedValueOnce({
        status: "swapped",
        keep: [change],
        send: [{ id: "ks1", amount: 1000, secret: "seller" }],
      });
      const atDelivery: unknown[] = [];
      const failDelivery = async () => {
        atDelivery.push(quarantinedPayments());
        throw new Error("Delivery timed out");
      };
      mockSendGiftWrappedMessageEvent
        .mockImplementationOnce(failDelivery)
        .mockImplementationOnce(failDelivery)
        .mockImplementationOnce(failDelivery);

      fireEvent.click(
        screen.getByRole("button", { name: /Pay with Lightning/ })
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3000);
      });
      await screen.findByText(/seller payment could not be confirmed/);
      const saved = quarantinedPayments();
      expect(encryptToken).toHaveBeenCalledWith(
        BUYER_PUBKEY,
        "cashuAmocktoken"
      );
      expect(saved).toEqual([
        expect.objectContaining({
          orderId: expect.any(String),
          buyerPubkey: BUYER_PUBKEY,
          sellerPubkey: "seller_a",
          mintUrl: "https://mint.example.com",
          amountSats: 1000,
          encryptedToken: "encrypted-seller-token",
        }),
      ]);
      expect(atDelivery).toEqual([saved, saved, saved]);
      expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        "https://mint.example.com",
        [change],
        500
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("stops before sending and recovers the seller proofs if quarantine storage fails", async () => {
    jest.useFakeTimers();
    const write = jest.spyOn(storage, "setItem").mockImplementation(() => {
      throw new Error("Storage full");
    });
    try {
      const { products } = renderDigitalReadyToPay();
      stubPaidWallet();
      mockFetchJsonOnce(makeCartQuoteResponse(products));
      mockResolveSellerCheckoutProfile.mockResolvedValue({
        content: { shopstr_donation: 0 },
      });
      const seller = { id: "ks1", amount: 1000, secret: "seller" };
      mockSafeSwap.mockResolvedValueOnce({
        status: "swapped",
        keep: [],
        send: [seller],
      });
      fireEvent.click(
        screen.getByRole("button", { name: /Pay with Lightning/ })
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3000);
      });
      await screen.findByText(/Checkout stopped/);
      expect(mockSendGiftWrappedMessageEvent).not.toHaveBeenCalled();
      expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        "https://mint.example.com",
        [seller],
        1000
      );
    } finally {
      write.mockRestore();
      jest.useRealTimers();
    }
  });

  it("does not credit the inputs of a swap with an unknown outcome", async () => {
    const { products } = renderDigitalReadyToPay();
    stubPaidWallet();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    mockSafeSwap.mockResolvedValueOnce({
      status: "unknown",
      keep: [],
      send: [],
    });

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));
    await screen.findByText(/seller payment could not be confirmed/);
    expect(mockRecoverProofsToBuyerWallet).not.toHaveBeenCalled();
    expect(mockConstructGiftWrappedEvent).not.toHaveBeenCalled();
    expect(updatePendingMintQuote).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: "failed_terminal" })
    );
  });

  it("stops before paying the next seller after the 45-second deadline", async () => {
    jest.useFakeTimers();
    const actualDeadline = jest.requireActual(
      "@/utils/cashu/wallet-recovery"
    ).withDeadline;
    jest.mocked(withDeadline).mockImplementationOnce(actualDeadline);
    try {
      const { products, onBackToCart } = renderDigitalReadyToPay();
      stubPaidWallet();
      mockFetchJsonOnce(makeCartQuoteResponse(products));
      const profile = Promise.withResolvers<{
        content: { shopstr_donation: number };
      }>();
      mockResolveSellerCheckoutProfile
        .mockResolvedValueOnce({ content: { shopstr_donation: 0 } })
        .mockReturnValueOnce(profile.promise);
      const remainder = [{ id: "ks1", amount: 500, secret: "change" }];
      mockSafeSwap.mockResolvedValueOnce({
        status: "swapped",
        keep: remainder,
        send: [{ id: "ks1", amount: 1000, secret: "seller" }],
      });

      fireEvent.click(
        screen.getByRole("button", { name: /Pay with Lightning/ })
      );
      await waitFor(() =>
        expect(mockResolveSellerCheckoutProfile).toHaveBeenCalledTimes(2)
      );
      expect(withDeadline).toHaveBeenCalledWith(
        expect.any(Function),
        45000,
        "seller payment hand-off"
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(45000);
      });
      expect(
        screen.getByText(/checking the current seller payment/)
      ).toBeInTheDocument();
      expect(mockRecoverProofsToBuyerWallet).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: /Back to cart/i }));
      expect(onBackToCart).not.toHaveBeenCalled();
      await act(async () => {
        profile.resolve({ content: { shopstr_donation: 0 } });
      });
      await screen.findByText(/Some items were already paid/);
      expect(mockSafeSwap).toHaveBeenCalledTimes(1);
      expect(mockRecoverProofsToBuyerWallet).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        "https://mint.example.com",
        remainder,
        500
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("recovers only definitely unspent proofs after a PAID invoice when a seller melt is pending", async () => {
    const products = [
      makeCartProduct({ id: "prod-a", pubkey: "seller_a", price: 1000 }),
    ];
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    renderCartInvoiceCard(products);
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockFetchJsonOnce(makeCartQuoteResponse(products));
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
  }, 10000);
});

describe("shouldUseShipping / shouldUseContact — combined-mode routing", () => {
  it("starts a Lightning invoice for a shipping-only cart without a postcode", async () => {
    const products = [makeCartProduct({ shippingType: "Added Cost" })];
    renderCartInvoiceCard(products);
    fireEvent.click(
      screen.getByRole("button", { name: /^Online order with shipping/ })
    );
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Dubai",
      "State/Province": "Dubai",
      Country: "United Arab Emirates",
    });
    const payButton = screen.getByRole("button", {
      name: /Pay with Lightning/,
    });
    await waitFor(() => expect(payButton).toBeEnabled());
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    fireEvent.click(payButton);
    expect(await screen.findByText("Lightning Invoice")).toBeInTheDocument();
  });

  it("requires separate answers and sends each seller only their own answer", async () => {
    const products = [
      makeCartProduct({
        id: "print",
        title: "Print",
        pubkey: "artist",
        required: "Dedication",
      }),
      makeCartProduct({
        id: "book",
        title: "Book",
        pubkey: "author",
        required: "Email",
      }),
    ];
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 4000, secret: "s1" }],
    });
    const { setCashuPaymentSent } = renderCartInvoiceCard(products);
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    const pay = screen.getByRole("button", { name: /Pay with Cashu/ });
    expect(pay).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Print.*Dedication/), {
      target: { value: "For Sam" },
    });
    const email = screen.getByLabelText(/Book.*Email/);
    fireEvent.change(email, { target: { value: "  " } });
    expect(pay).toBeDisabled();
    fireEvent.change(email, { target: { value: "sam@example.com" } });
    expect(pay).toBeEnabled();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    fireEvent.click(pay);
    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 9000 }
    );
    const answers = mockConstructGiftWrappedEvent.mock.calls
      .filter(([, , message]) =>
        message.startsWith("Additional customer information:")
      )
      .map(([, recipient, message]) => [recipient, message]);
    expect(answers).toEqual([
      ["artist", "Additional customer information: For Sam"],
      ["author", "Additional customer information: sam@example.com"],
    ]);
  }, 12000);

  function renderMixedShippingAndPickupCart(
    pickupQuantity = 1,
    pickupLocations?: string[],
    required?: string
  ) {
    const shipped = makeCartProduct({
      id: "shipped-item",
      pubkey: "seller_shipped",
      title: "Poster",
      shippingType: "Added Cost",
      required,
    });
    const pickup = makeCartProduct({
      id: "pickup-item",
      pubkey: "seller_pickup",
      title: "Bakery Box",
      shippingType: "Free/Pickup",
      pickupLocations,
    });
    const products = [shipped, pickup];
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 4000, secret: "s1" }],
    });
    const rendered = renderCartInvoiceCard(
      products,
      { quantities: { [shipped.id]: 1, [pickup.id]: pickupQuantity } },
      {
        signer: {
          pubkey: BUYER_PUBKEY,
          isLoggedIn: true,
          signer: {
            getPubKey: jest.fn().mockResolvedValue(BUYER_PUBKEY),
            encrypt: encryptToken,
          },
        },
      }
    );

    fireEvent.click(screen.getByRole("button", { name: /^Mixed delivery/ }));

    return rendered;
  }

  it("routes a Free/Pickup item to the contact/pickup path (not shipping) when the buyer picks Pickup", async () => {
    const { products, setCashuPaymentSent } =
      renderMixedShippingAndPickupCart();

    fireEvent.click(screen.getByRole("button", { name: /^Pickup/ }));
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Arlington",
      "Postal Code": "22201",
      "State/Province": "VA",
      Country: "USA",
    });
    mockFetchJsonOnce(makeCartQuoteResponse(products));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 9000 }
    );

    const inquiryCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, , subject]: any) =>
        recipient === "seller_pickup" && subject === "listing-inquiry"
    );
    expect(inquiryCall).toBeDefined();

    const shipCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, message]: any) =>
        recipient === "seller_pickup" &&
        typeof message === "string" &&
        message.startsWith("Please ship the product")
    );
    expect(shipCall).toBeUndefined();

    const shippingPayment = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, , subject]) =>
        recipient === "seller_shipped" && subject === "order-payment"
    );
    expect(shippingPayment?.[4]?.address).toBe(
      "Grace Hopper, 456 Oak Ave, Arlington, VA, 22201, USA"
    );
  }, 12000);

  it("keeps the address and customer answer with the shipped HODL item", async () => {
    const mockHodlEnabled = jest.mocked(isHodlEscrowFeatureEnabled);
    const mockHodlQuote = jest.mocked(quoteHodlCheckout);
    mockHodlEnabled.mockReturnValue(true);
    mockHodlQuote.mockResolvedValue(1000);
    try {
      renderMixedShippingAndPickupCart(1, ["Bakery counter"], "Dedication");
      fireEvent.click(screen.getByRole("button", { name: /^Pickup/ }));
      fireEvent.change(screen.getByLabelText(/Dedication/), {
        target: { value: "For Sam" },
      });
      fireEvent.change(screen.getByLabelText(/Bakery Box - Pickup Location/i), {
        target: { value: "Bakery counter" },
      });
      fillShippingForm({
        Name: "Grace Hopper",
        Address: "456 Oak Ave",
        City: "Arlington",
        "Postal Code": "22201",
        "State/Province": "VA",
        Country: "USA",
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Review Lightning Escrow" })
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Review escrow prices" })
      );
      await screen.findByText("Escrow total: 2000 sats");
      expect(mockHodlQuote).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          productId: "shipped-item",
          formType: "shipping",
          fulfillment: expect.objectContaining({
            address: "Grace Hopper, 456 Oak Ave, Arlington, VA, 22201, USA",
            additionalInfo: "For Sam",
          }),
        })
      );
      const pickup = mockHodlQuote.mock.calls.find(
        ([, params]) => params.productId === "pickup-item"
      )?.[1];
      expect(pickup?.formType).toBe("contact");
      expect(pickup?.fulfillment?.address).toBeUndefined();
      expect(pickup?.fulfillment?.additionalInfo).toBeUndefined();
      expect(pickup?.fulfillment?.pickupLocation).toBe("Bakery counter");
    } finally {
      mockHodlEnabled.mockReturnValue(false);
    }
  });

  it("still routes a Free/Pickup item to the shipping path when the buyer picks Free shipping", async () => {
    const { products, productTotalsInSats, setCashuPaymentSent } =
      renderMixedShippingAndPickupCart(3);

    fireEvent.click(screen.getByRole("button", { name: /^Free shipping/ }));
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Arlington",
      "Postal Code": "22201",
      "State/Province": "VA",
      Country: "USA",
    });
    mockFetchJsonOnce(
      makeCartQuoteResponse(products, { breakdown: productTotalsInSats })
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 9000 }
    );

    const shipCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, message]: any) =>
        recipient === "seller_pickup" &&
        typeof message === "string" &&
        message.startsWith("Please ship the product")
    );
    expect(shipCall).toBeDefined();
    const receiptCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, , subject, options]) =>
        recipient === BUYER_PUBKEY &&
        subject === "order-receipt" &&
        options?.productData?.id === "pickup-item"
    );
    expect(receiptCall?.[4]).toEqual(expect.objectContaining({ quantity: 3 }));
  }, 12000);

  it("sends a shipping address without a postcode for a mixed cart", async () => {
    const { products, productTotalsInSats, setCashuPaymentSent } =
      renderMixedShippingAndPickupCart();

    fireEvent.click(screen.getByRole("button", { name: /^Free shipping/ }));
    fillShippingForm({
      Name: "Grace Hopper",
      Address: "456 Oak Ave",
      City: "Dubai",
      "State/Province": "Dubai",
      Country: "United Arab Emirates",
    });
    mockFetchJsonOnce(
      makeCartQuoteResponse(products, { breakdown: productTotalsInSats })
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 9000 }
    );

    const shipCall = mockConstructGiftWrappedEvent.mock.calls.find(
      ([, recipient, message]: any) =>
        recipient === "seller_pickup" &&
        typeof message === "string" &&
        message.startsWith("Please ship the product")
    );
    expect(shipCall?.[2]).toContain("Dubai, Dubai, United Arab Emirates.");
    expect(shipCall?.[4]).toEqual(
      expect.objectContaining({
        address:
          "Grace Hopper, 456 Oak Ave, Dubai, Dubai, United Arab Emirates",
      })
    );
  }, 12000);
});

describe("cart cleanup after payment", () => {
  const proofs = [{ id: "ks1", amount: 1500, secret: "s1" }];

  function openPaymentForm() {
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
  }

  function mockInvoice(
    state: "PAID" | "ISSUED" = "PAID",
    mintProofsBolt11 = jest.fn().mockResolvedValue(proofs)
  ) {
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state }),
      mintProofsBolt11,
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));
  }

  it("empties the cart when the order includes every saved item", async () => {
    const products = makeDigitalCart();
    localStorage.setItem("cart", JSON.stringify(products));
    const { setInvoiceIsPaid } = renderCartInvoiceCard(products);
    openPaymentForm();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    mockInvoice();

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() => expect(setInvoiceIsPaid).toHaveBeenCalledWith(true), {
      timeout: 8000,
    });
    expect(localStorage.getItem("cart")).toBe("[]");
  });

  it.each([
    ["Lightning", "Lightning"],
    ["Cashu", "Cashu"],
    ["Wallet Connect", "MyWallet"],
  ])("keeps other sellers' items after %s checkout", async (_, button) => {
    const [purchased, otherSellerItem] = makeDigitalCart();
    const products = [purchased];
    localStorage.setItem("cart", JSON.stringify([purchased, otherSellerItem]));
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: proofs,
    });
    const checkout = renderCartInvoiceCard(
      products,
      {},
      { nwc: connectedNWCContextValue() }
    );
    openPaymentForm();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    mockInvoice();

    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`^Pay with ${button}`) })
    );

    const onPaid =
      button === "Cashu"
        ? checkout.setCashuPaymentSent
        : checkout.setInvoiceIsPaid;
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(true), {
      timeout: 8000,
    });
    expect(JSON.parse(localStorage.getItem("cart")!)).toEqual([
      otherSellerItem,
    ]);
  });

  it("keeps items added while a storefront invoice is pending", async () => {
    const [purchased, otherSellerItem] = makeDigitalCart();
    const addedItem = makeCartProduct({
      id: "prod-a-new",
      pubkey: purchased.pubkey,
    });
    localStorage.setItem("cart", JSON.stringify([purchased, otherSellerItem]));
    sessionStorage.setItem("sf_seller_pubkey", purchased.pubkey);
    renderWithCheckoutContext(<CartPage />, {
      signer: { signer: { encrypt: encryptToken } },
    });
    await screen.findByText(/Subtotal \(1 item\): 1000 sats/);
    fireEvent.click(
      screen.getByRole("button", { name: /Proceed To Checkout/i })
    );
    openPaymentForm();
    mockFetchJsonOnce(makeCartQuoteResponse([purchased]));
    const mint = Promise.withResolvers<typeof proofs>();
    const mintProofs = jest.fn().mockReturnValue(mint.promise);
    mockInvoice("PAID", mintProofs);

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));
    await waitFor(() => expect(mintProofs).toHaveBeenCalled());
    localStorage.setItem(
      "cart",
      JSON.stringify([purchased, otherSellerItem, addedItem])
    );
    mint.resolve(proofs);

    await screen.findByText("Payment confirmed!", {}, { timeout: 8000 });
    expect(JSON.parse(localStorage.getItem("cart")!)).toEqual([
      otherSellerItem,
      addedItem,
    ]);
  });

  it.each(["Lightning", "MyWallet"])(
    "only quotes and pays the remaining item on a %s retry",
    async (button) => {
      const [paid, remaining] = makeDigitalCart();
      localStorage.setItem("cart", JSON.stringify([paid, remaining]));
      mockResolveSellerCheckoutProfile.mockResolvedValue({
        content: { shopstr_donation: 0 },
      });
      mockSafeSwap
        .mockResolvedValueOnce({
          status: "swapped",
          keep: [{ id: "ks1", amount: 500, secret: "remaining" }],
          send: [{ id: "ks1", amount: 1000, secret: "seller-a" }],
        })
        .mockResolvedValueOnce({ status: "unswapped", keep: [], send: [] });
      mockInvoice();
      renderWithCheckoutContext(<CartPage />, {
        signer: { signer: { encrypt: encryptToken } },
        nwc: connectedNWCContextValue(),
      });
      await screen.findByText(/Subtotal \(2 items\): 1500 sats/);

      const proceed = () =>
        fireEvent.click(
          screen.getByRole("button", { name: /Proceed To Checkout/i })
        );
      const pay = () =>
        fireEvent.click(
          screen.getByRole("button", {
            name: new RegExp(`^Pay with ${button}`),
          })
        );
      const quoteRequests = () =>
        (global.fetch as jest.Mock).mock.calls.filter(
          ([url]) => url === "/api/cart/mint-quote"
        );

      proceed();
      openPaymentForm();
      mockFetchJsonOnce(makeCartQuoteResponse([paid, remaining]));
      pay();
      await screen.findByText(/Some items were already paid/);
      expect(
        JSON.parse(localStorage.getItem("cart")!).map(
          ({ id }: ProductData) => id
        )
      ).toEqual([remaining.id]);
      pay();
      expect(quoteRequests()).toHaveLength(1);

      fireEvent.click(screen.getByRole("button", { name: /Back to cart/i }));
      await screen.findByText(/Subtotal \(1 item\): 500 sats/);
      proceed();
      openPaymentForm();
      mockFetchJsonOnce(makeCartQuoteResponse([remaining]));
      mockInvoice(
        "PAID",
        jest
          .fn()
          .mockResolvedValue([{ id: "ks1", amount: 500, secret: "retry" }])
      );
      pay();

      await waitFor(() =>
        expect(markMintQuoteClaimed).toHaveBeenCalledTimes(2)
      );
      expect(localStorage.getItem("cart")).toBe("[]");
      expect(JSON.parse(quoteRequests()[1]?.[1].body).items).toEqual([
        expect.objectContaining({ productId: remaining.id }),
      ]);
      const orderPayments = mockConstructGiftWrappedEvent.mock.calls
        .filter(([, , , subject]) => subject === "order-payment")
        .map(([, recipient]) => recipient);
      expect(orderPayments).toEqual([paid.pubkey, remaining.pubkey]);
    },
    12000
  );

  it("keeps only the spendable Cashu remainder after a partial payment", async () => {
    const [paid, unpaid] = makeDigitalCart();
    const remainder = [{ id: "ks1", amount: 500, secret: "remaining" }];
    localStorage.setItem("cart", JSON.stringify([paid, unpaid]));
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: proofs,
    });
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([{ id: "ks1" }]) },
    }));
    mockResolveSellerCheckoutProfile.mockResolvedValue({
      content: { shopstr_donation: 0 },
    });
    mockSafeSwap
      .mockResolvedValueOnce({
        status: "swapped",
        keep: remainder,
        send: [{ id: "ks1", amount: 1000, secret: "seller-a" }],
      })
      .mockResolvedValueOnce({ status: "unswapped", keep: [], send: [] });

    const { setCashuPaymentFailed } = renderCartInvoiceCard([paid, unpaid]);
    openPaymentForm();
    mockFetchJsonOnce(makeCartQuoteResponse([paid, unpaid]));
    fireEvent.click(screen.getByRole("button", { name: /^Pay with Cashu/ }));

    await waitFor(() =>
      expect(setCashuPaymentFailed).toHaveBeenCalledWith(true)
    );
    expect(JSON.parse(localStorage.getItem("cart")!)).toEqual([unpaid]);
    expect(JSON.parse(localStorage.getItem("tokens")!)).toEqual(remainder);
  });

  it.each(["ISSUED", "PAID"] as const)(
    "keeps unrelated items when an invoice is already issued (%s quote)",
    async (state) => {
      const [purchased, otherSellerItem] = makeDigitalCart();
      const products = [purchased];
      localStorage.setItem(
        "cart",
        JSON.stringify([purchased, otherSellerItem])
      );
      const { setInvoiceIsPaid } = renderCartInvoiceCard(products);
      openPaymentForm();
      mockFetchJsonOnce(makeCartQuoteResponse(products));
      mockInvoice(
        state,
        jest.fn().mockRejectedValue(new Error("Already issued"))
      );

      fireEvent.click(
        screen.getByRole("button", { name: /Pay with Lightning/ })
      );

      await screen.findByText("Payment confirmed!");
      expect(setInvoiceIsPaid).not.toHaveBeenCalled();
      expect(JSON.parse(localStorage.getItem("cart")!)).toEqual([
        otherSellerItem,
      ]);
    }
  );

  it("keeps the cart when a buyer backs out during invoice payment", async () => {
    const products = makeDigitalCart();
    const savedCart = JSON.stringify(products);
    localStorage.setItem("cart", savedCart);
    const { onBackToCart, setInvoiceIsPaid } = renderCartInvoiceCard(products);
    openPaymentForm();
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    const mint = Promise.withResolvers<typeof proofs>();
    const mintProofs = jest.fn().mockReturnValue(mint.promise);
    mockInvoice("PAID", mintProofs);

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));
    await waitFor(() => expect(mintProofs).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /Back to cart/i }));
    mint.resolve(proofs);

    await screen.findByText(/credited to your wallet.*no order was sent/);
    expect(onBackToCart).toHaveBeenCalled();
    expect(setInvoiceIsPaid).not.toHaveBeenCalled();
    expect(localStorage.getItem("cart")).toBe(savedCart);
  });

  it("keeps the cart when payment fails", async () => {
    const zeroPriceProduct = makeCartProduct({
      id: "prod-free",
      pubkey: "seller_free",
      price: 0,
      totalCost: 0,
    });
    const savedCart = JSON.stringify([zeroPriceProduct]);
    localStorage.setItem("cart", savedCart);
    renderCartInvoiceCard([zeroPriceProduct]);
    openPaymentForm();

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await screen.findByText("Payment failed. Please try again.");
    expect(localStorage.getItem("cart")).toBe(savedCart);
  });
});

describe("dual success UI states — paymentConfirmed vs orderConfirmed", () => {
  it("Lightning success sets paymentConfirmed and renders the 'Payment confirmed!' block inside the QR view", async () => {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const products = makeDigitalCart();
    renderCartInvoiceCard(products);
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockFetchJsonOnce(makeCartQuoteResponse(products));
    mockCashuWalletCtor.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest
        .fn()
        .mockResolvedValue([{ id: "ks1", amount: 1500, secret: "s1" }]),
      keyChain: { getKeysets: jest.fn().mockResolvedValue([]) },
    }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(
      await screen.findByText("Payment confirmed!", {}, { timeout: 9000 })
    ).toBeInTheDocument();
    expect(screen.queryByText("Order confirmed!")).not.toBeInTheDocument();
  }, 10000);

  it("Cashu success sets orderConfirmed (not the QR view) and renders the separate 'Order confirmed!' block outside the QR view", async () => {
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1500, secret: "s1" }],
    });
    const products = makeDigitalCart();
    renderCartInvoiceCard(products);
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    mockFetchJsonOnce(makeCartQuoteResponse(products));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    expect(
      await screen.findByText("Order confirmed!", {}, { timeout: 9000 })
    ).toBeInTheDocument();
    expect(screen.queryByText("Payment confirmed!")).not.toBeInTheDocument();
    expect(screen.queryByText("Lightning Invoice")).not.toBeInTheDocument();
  }, 10000);
});

describe("onFormSubmit catch", () => {
  it("shows a generic 'Payment failed. Please try again.' FailureModal (less specific than product-invoice-card's message-preserving catch)", async () => {
    const zeroPriceProduct = makeCartProduct({
      id: "prod-free",
      pubkey: "seller_free",
      price: 0,
      totalCost: 0,
    });
    renderCartInvoiceCard([zeroPriceProduct]);
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(
      await screen.findByText("Payment failed. Please try again.")
    ).toBeInTheDocument();

    expect(
      screen.queryByText(/Total price is less than 1 sat/)
    ).not.toBeInTheDocument();
  });
});

describe("buyer receipt filing into chat history (checkout path)", () => {
  function renderCashuReadyToPay(quantity = 1) {
    const addNewlyCreatedMessageEvent = jest.fn();
    const products = [
      makeCartProduct({ id: "prod-a", pubkey: "seller_a", price: 1000 }),
    ];
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1000 * quantity, secret: "s1" }],
    });
    const rendered = renderCartInvoiceCard(
      products,
      { quantities: { "prod-a": quantity } },
      { chats: { addNewlyCreatedMessageEvent } }
    );
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    return { ...rendered, products, addNewlyCreatedMessageEvent };
  }

  it.each([1, 3])(
    "files the cart receipt for %i units after a successful send",
    async (quantity) => {
      const {
        products,
        productTotalsInSats,
        setCashuPaymentSent,
        addNewlyCreatedMessageEvent,
      } = renderCashuReadyToPay(quantity);
      mockFetchJsonOnce(
        makeCartQuoteResponse(products, { breakdown: productTotalsInSats })
      );

      fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

      await waitFor(
        () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
        { timeout: 9000 }
      );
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
      );
      const receiptCall = mockConstructGiftWrappedEvent.mock.calls.find(
        ([, recipient, , subject]) =>
          recipient === BUYER_PUBKEY && subject === "order-receipt"
      );
      expect(receiptCall?.[4]).toEqual(expect.objectContaining({ quantity }));
    },
    20000
  );

  it("requires delivery for seller tokens and clears quarantine after success", async () => {
    const { products, setCashuPaymentSent } = renderCashuReadyToPay();
    mockFetchJsonOnce(makeCartQuoteResponse(products));

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(
      () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
      { timeout: 9000 }
    );
    expect(mockSendGiftWrappedMessageEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      { requireDurableCache: true, requireRelayDelivery: true }
    );
    expect(
      mockSendGiftWrappedMessageEvent.mock.calls.some(
        (call) => call[3] === undefined
      )
    ).toBe(true);
    expect(quarantinedPayments()).toEqual([]);
  }, 20000);

  it("still completes the buyer receipt and payment bookkeeping when the inquiry DM fails after payout", async () => {
    // Every inquiry attempt fails (seller + buyer copy, all retries). The
    // failure must stay contained in sendInquiryDM: the buyer's receipt must
    // still be filed into chats and checkout must still report success.
    const defaultImpl = mockConstructGiftWrappedEvent.getMockImplementation();
    mockConstructGiftWrappedEvent.mockImplementation(
      async (
        sender: unknown,
        receiver: unknown,
        message: unknown,
        subject: unknown,
        options: Record<string, unknown> = {}
      ) => {
        if (subject === "listing-inquiry") {
          throw new Error("relays unreachable");
        }
        return defaultImpl!(sender, receiver, message, subject, options);
      }
    );

    try {
      const { products, setCashuPaymentSent, addNewlyCreatedMessageEvent } =
        renderCashuReadyToPay();
      mockFetchJsonOnce(makeCartQuoteResponse(products));

      fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

      // Inquiry retries with backoff before the receipt send, so allow time.
      await waitFor(
        () => expect(setCashuPaymentSent).toHaveBeenCalledWith(true),
        { timeout: 20000 }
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
    } finally {
      mockConstructGiftWrappedEvent.mockImplementation(defaultImpl!);
    }
  }, 30000);

  it("never files a phantom order-receipt rumor into chatsContext when the receipt send fails", async () => {
    // sendGiftWrappedMessageEvent rejects for the receipt wrap. The cart
    // files its buyer receipt through the retrying order-message path, so the
    // receipt send is attempted maxAttempts (3) times with backoff before its
    // failure aborts the checkout (reported as a payment failure) — the
    // signal that the receipt send has run its course is
    // setCashuPaymentFailed(true).
    //
    // The rejection is scoped to order-receipt wraps: the seller payment
    // message goes out through the same retrying path earlier in the
    // flow, and failing it too would abort the checkout before the receipt
    // is ever attempted, which is not what this test exercises.
    // constructGiftWrappedEvent tags receipt rumors with a sentinel so the
    // send mock can recognize them inside the gift wrap.
    const defaultConstructImpl =
      mockConstructGiftWrappedEvent.getMockImplementation();
    mockConstructGiftWrappedEvent.mockImplementation(
      async (
        sender: unknown,
        receiver: unknown,
        message: unknown,
        subject: unknown,
        options: Record<string, unknown> = {}
      ) => {
        const rumor = await defaultConstructImpl!(
          sender,
          receiver,
          message,
          subject,
          options
        );
        if (subject === "order-receipt") {
          (rumor as Record<string, unknown>).__isReceipt = true;
        }
        return rumor;
      }
    );
    mockSendGiftWrappedMessageEvent.mockImplementation(
      async (_nostr: unknown, giftWrappedEvent: { content?: unknown }) => {
        if (String(giftWrappedEvent?.content ?? "").includes("__isReceipt")) {
          throw new Error("relays unreachable");
        }
        return undefined;
      }
    );

    try {
      const { products, setCashuPaymentFailed, addNewlyCreatedMessageEvent } =
        renderCashuReadyToPay();
      mockFetchJsonOnce(makeCartQuoteResponse(products));

      fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

      await waitFor(
        () => expect(setCashuPaymentFailed).toHaveBeenCalledWith(true),
        { timeout: 20000 }
      );
      // All 3 retry attempts run (and fail) before the checkout aborts.
      const receiptSendAttempts =
        mockSendGiftWrappedMessageEvent.mock.calls.filter(([, event]) =>
          String((event as { content?: unknown })?.content ?? "").includes(
            "__isReceipt"
          )
        );
      expect(receiptSendAttempts.length).toBe(3);

      const receiptFilings = addNewlyCreatedMessageEvent.mock.calls.filter(
        ([event]) =>
          (event as { tags?: string[][] }).tags?.some(
            (tag) => tag[0] === "subject" && tag[1] === "order-receipt"
          )
      );
      expect(receiptFilings).toHaveLength(0);
    } finally {
      mockConstructGiftWrappedEvent.mockImplementation(defaultConstructImpl!);
      mockSendGiftWrappedMessageEvent.mockResolvedValue(undefined);
    }
  }, 30000);
});

describe("failure callbacks (handleLightningPayment/handleCashuPayment catches)", () => {
  it("calls setInvoiceGenerationFailed(true) on Lightning payment failure, without showing FailureModal", async () => {
    mockGetLocalStorageData.mockReturnValue({ ...DEFAULT_LOCAL_STORAGE_DATA });
    const { setInvoiceGenerationFailed } =
      renderCartInvoiceCard(makeDigitalCart());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    (global.fetch as jest.Mock).mockRejectedValueOnce(
      new Error("network down")
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    await waitFor(() =>
      expect(setInvoiceGenerationFailed).toHaveBeenCalledWith(true)
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("calls setCashuPaymentFailed(true) on Cashu payment failure, without showing FailureModal", async () => {
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 1000, secret: "s1" }],
    });
    const { setCashuPaymentFailed } = renderCartInvoiceCard(makeDigitalCart());
    fireEvent.click(screen.getByRole("button", { name: /Online order/i }));
    (global.fetch as jest.Mock).mockRejectedValueOnce(
      new Error("network down")
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Cashu/ }));

    await waitFor(() =>
      expect(setCashuPaymentFailed).toHaveBeenCalledWith(true)
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("cost breakdown shipping display (pre-payment form and invoice screen)", () => {
  it("multiplies shipping cost by item quantity on the payment invoice screen", async () => {
    const product = makeCartProduct({
      id: "prod-qty-ship",
      title: "Handmade Mug",
      price: 1000,
      shippingCost: 50,
      shippingType: "Added Cost",
      currency: "sats",
    });

    renderCartInvoiceCard([product], { quantities: { "prod-qty-ship": 3 } });

    fireEvent.click(
      screen.getByRole("button", { name: /^Online order with shipping/ })
    );

    fillShippingForm({
      Name: "Alice Developer",
      Address: "123 Main St",
      City: "Austin",
      "Postal Code": "78701",
      "State/Province": "TX",
      Country: "USA",
    });

    // 3 * 1000 + 3 * 50 = 3150 sats
    mockFetchJsonOnce(
      makeCartQuoteResponse([product], {
        breakdown: { "prod-qty-ship": 3150 },
        amount: 3150,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(await screen.findByText("Lightning Invoice")).toBeInTheDocument();

    // On invoice screen, shipping cost must be 50 * 3 = 150 sats, not 50 sats
    expect(screen.getByText("150 sats")).toBeInTheDocument();
    expect(screen.queryByText("50 sats")).not.toBeInTheDocument();
  });

  it("hides shipping cost on the invoice screen when seller free shipping threshold is met", async () => {
    const sellerPubkey = "seller-free-ship-pubkey";
    const product = makeCartProduct({
      id: "prod-free-ship",
      pubkey: sellerPubkey,
      title: "Mechanical Keyboard",
      price: 2000,
      shippingCost: 100,
      shippingType: "Added Cost",
      currency: "sats",
    });

    const shopProfiles = new Map<string, ShopProfile>([
      [
        sellerPubkey,
        {
          pubkey: sellerPubkey,
          content: {
            name: "Free Ship Store",
            about: "",
            ui: { picture: "", banner: "", theme: "", darkMode: false },
            merchants: [],
            freeShippingThreshold: 1500,
            freeShippingCurrency: "sats",
          },
          created_at: 1000,
        },
      ],
    ]);

    renderCartInvoiceCard([product], { shopProfiles });

    fireEvent.click(
      screen.getByRole("button", { name: /^Online order with shipping/ })
    );

    // In pre-payment checkout form, shipping cost should be hidden because threshold (1500) is met (subtotal = 2000)
    expect(screen.queryByText(/Shipping cost:/i)).not.toBeInTheDocument();

    fillShippingForm({
      Name: "Bob Builder",
      Address: "456 Market St",
      City: "Denver",
      "Postal Code": "80202",
      "State/Province": "CO",
      Country: "USA",
    });

    // Free shipping waived: total is 2000 sats without shipping
    mockFetchJsonOnce(
      makeCartQuoteResponse([product], {
        breakdown: { "prod-free-ship": 2000 },
        amount: 2000,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(await screen.findByText("Lightning Invoice")).toBeInTheDocument();

    // On invoice screen, waived shipping cost must not reappear
    expect(screen.queryByText(/Shipping cost:/i)).not.toBeInTheDocument();
  });

  it("shows quantity-adjusted shipping for Added Cost items in a mixed cart when Pickup is chosen", async () => {
    const prodA = makeCartProduct({
      id: "prod-a",
      title: "Shipped Item",
      price: 1000,
      shippingCost: 50,
      shippingType: "Added Cost",
      currency: "sats",
    });
    const prodB = makeCartProduct({
      id: "prod-b",
      title: "Pickup Item",
      price: 500,
      shippingType: "Free/Pickup",
      currency: "sats",
    });
    const products = [prodA, prodB];

    renderCartInvoiceCard(products, {
      quantities: { "prod-a": 2, "prod-b": 1 },
      shippingTypes: {
        "prod-a": "Added Cost",
        "prod-b": "Free/Pickup",
      },
    });

    // Step 1: Mixed delivery button
    fireEvent.click(screen.getByRole("button", { name: /^Mixed delivery/ }));

    // Step 2: Choose Pickup for pickup-capable items
    fireEvent.click(screen.getByRole("button", { name: /^Pickup/ }));

    // On pre-payment checkout form screen:
    // prodA must show 50 * 2 = 100 sats shipping cost
    expect(screen.getByText("100 sats")).toBeInTheDocument();

    fillShippingForm({
      Name: "Alice Developer",
      Address: "123 Main St",
      City: "Austin",
      "Postal Code": "78701",
      "State/Province": "TX",
      Country: "USA",
    });

    // 2 * 1000 + 100 (shipping) = 2100 for prodA; 500 for prodB. Total = 2600 sats
    mockFetchJsonOnce(
      makeCartQuoteResponse(products, {
        breakdown: { "prod-a": 2100, "prod-b": 500 },
        amount: 2600,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: /Pay with Lightning/ }));

    expect(await screen.findByText("Lightning Invoice")).toBeInTheDocument();

    // On payment invoice screen:
    // prodA must still show 50 * 2 = 100 sats shipping cost
    expect(screen.getByText("100 sats")).toBeInTheDocument();
  });
});

describe("order summary shipping", () => {
  const SELLER_WITH_THRESHOLD = "seller_free_shipping";

  const checkOut = async (products: ProductData[], payButton: RegExp) => {
    const shopProfiles = new Map<string, ShopProfile>([
      [
        SELLER_WITH_THRESHOLD,
        {
          pubkey: SELLER_WITH_THRESHOLD,
          content: {
            name: "Free Ship Store",
            about: "",
            ui: { picture: "", banner: "", theme: "", darkMode: false },
            merchants: [],
            freeShippingThreshold: 1500,
            freeShippingCurrency: "sats",
          },
          created_at: 1000,
        },
      ],
    ]);
    mockGetLocalStorageData.mockReturnValue({
      ...DEFAULT_LOCAL_STORAGE_DATA,
      tokens: [{ id: "ks1", amount: 4000, secret: "s1" }],
    });
    renderCartInvoiceCard(products, { shopProfiles });

    fireEvent.click(
      screen.getByRole("button", { name: /^Online order with shipping/ })
    );
    fillShippingForm({
      Name: "Bob Builder",
      Address: "456 Market St",
      City: "Denver",
      "Postal Code": "80202",
      "State/Province": "CO",
      Country: "USA",
    });
    const pay = await screen.findByRole("button", { name: payButton });
    const breakdown = Object.fromEntries(
      products.map((product) => [
        product.id,
        (product.price ?? 0) +
          (product.pubkey === SELLER_WITH_THRESHOLD
            ? 0
            : (product.shippingCost ?? 0)),
      ])
    );
    mockFetchJsonOnce(makeCartQuoteResponse(products, { breakdown }));
    fireEvent.click(pay);
    await waitFor(
      () => expect(sessionStorage.getItem("orderSummary")).not.toBeNull(),
      { timeout: 9000 }
    );
    return JSON.parse(sessionStorage.getItem("orderSummary") ?? "{}");
  };

  const waived = makeCartProduct({
    id: "waived",
    pubkey: SELLER_WITH_THRESHOLD,
    price: 2000,
    shippingCost: 100,
    shippingType: "Added Cost",
    currency: "sats",
  });
  const charged = makeCartProduct({
    id: "charged",
    pubkey: "seller_charges_shipping",
    price: 1000,
    shippingCost: 500,
    shippingType: "Added Cost",
    currency: "sats",
  });

  it("does not call shipping free when another seller charged for it", async () => {
    const summary = await checkOut(
      [waived, charged],
      /Pay with Cashu.*3,500 sats/
    );

    expect(summary).toMatchObject({
      subtotal: "3000",
      amount: "3500",
      freeShippingApplied: false,
    });
    expect(summary.originalShippingCost).toBeUndefined();
  }, 12000);

  it("calls shipping free when every seller waived it", async () => {
    const summary = await checkOut([waived], /Pay with Cashu.*2,000 sats/);

    expect(summary).toMatchObject({
      subtotal: "2000",
      amount: "2000",
      freeShippingApplied: true,
      originalShippingCost: "100",
    });
  }, 12000);
});

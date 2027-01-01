import { useState } from "react";
import { act, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

import CheckoutCard from "../checkout-card";
import {
  makeProductData,
  renderWithCheckoutContext,
  installFetchMock,
  mockFetchJsonOnce,
  type CheckoutContextOverrides,
} from "@/test-utils/checkout-test-helpers";
import { isP2pkEscrowFeatureEnabled } from "@/utils/cashu/p2pk-checkout";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import { storage, STORAGE_KEYS } from "@/utils/storage";

// ── Module mocks ──────────────────────────────────────────────────────────────

jest.mock("@/utils/cashu/p2pk-checkout", () => ({
  isP2pkEscrowFeatureEnabled: jest.fn().mockReturnValue(false),
}));

jest.mock("next/router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

// The rating summary asks for verified reviewers; keep it pending so it never
// uses the fetch mock the discount tests rely on.
jest.mock("@/utils/db/verified-reviewers-client", () => ({
  fetchVerifiedReviewers: jest.fn(() => new Promise(() => {})),
}));

jest.mock("nostr-tools", () => ({
  nip19: { decode: jest.fn(), encode: jest.fn(), npubEncode: jest.fn() },
  Event: {},
}));

jest.mock("@heroui/react", () => {
  const React = require("react");
  return {
    Button: ({ children, onClick, isDisabled, disabled }: any) =>
      React.createElement(
        "button",
        { onClick, disabled: isDisabled ?? disabled },
        children
      ),
    Chip: ({ children, startContent }: any) =>
      React.createElement(
        "div",
        { "data-testid": "chip" },
        startContent,
        children
      ),
    Input: ({
      label,
      value,
      onChange,
      disabled,
      isInvalid,
      errorMessage,
    }: any) =>
      React.createElement(
        "div",
        null,
        React.createElement("input", {
          "aria-label": label,
          value: value ?? "",
          onChange,
          disabled,
        }),
        isInvalid && errorMessage
          ? React.createElement("span", { role: "alert" }, errorMessage)
          : null
      ),
    useDisclosure: () => {
      const [isOpen, setIsOpen] = React.useState(false);
      return {
        isOpen,
        onOpen: () => setIsOpen(true),
        onClose: () => setIsOpen(false),
      };
    },
    Modal: ({ isOpen, children }: any) =>
      isOpen ? React.createElement("div", { role: "dialog" }, children) : null,
    ModalContent: ({ children }: any) =>
      React.createElement("div", null, children),
    ModalBody: ({ children }: any) =>
      React.createElement("div", null, children),
    Dropdown: ({ children }: any) => React.createElement("div", null, children),
    DropdownTrigger: ({ children }: any) =>
      React.createElement("div", null, children),
    DropdownMenu: ({ children }: any) =>
      React.createElement("div", null, children),
    DropdownItem: ({ children }: any) =>
      React.createElement("div", null, children),
    Tooltip: ({ children, content }: any) =>
      React.createElement(
        React.Fragment,
        null,
        children,
        React.createElement("div", { role: "tooltip" }, content)
      ),
  };
});

jest.mock("@heroicons/react/24/outline", () => ({
  FaceFrownIcon: () => null,
  FaceSmileIcon: () => null,
  ArrowLongDownIcon: () => null,
  ArrowLongUpIcon: () => null,
  EllipsisVerticalIcon: () => null,
}));

jest.mock("@/utils/parsers/product-parser-functions", () => ({
  __esModule: true,
  default: jest.fn().mockReturnValue({}),
  ProductData: {},
}));

jest.mock("@/utils/url-slugs", () => ({
  getListingSlug: jest.fn().mockReturnValue("slug"),
}));

jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => null,
}));

const mockDisplayCheckoutCost = jest.fn((_props: any) => null);
jest.mock("@/components/utility-components/display-monetary-info", () => ({
  DisplayCheckoutCost: (props: any) => mockDisplayCheckoutCost(props),
}));

const mockProductInvoiceCard = jest.fn((_props: any) => null);
jest.mock("@/components/product-invoice-card", () => ({
  __esModule: true,
  default: (props: any) => mockProductInvoiceCard(props),
}));

jest.mock("@/components/free-shipping-notification", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("@/components/utility-components/failure-modal", () => ({
  __esModule: true,
  default: ({ bodyText, isOpen }: any) =>
    isOpen ? <div role="alert">{bodyText}</div> : null,
}));

jest.mock("@/components/utility-components/success-modal", () => ({
  __esModule: true,
  default: ({ bodyText, isOpen }: any) =>
    isOpen ? <div role="status">{bodyText}</div> : null,
}));

jest.mock("@/components/sign-in/SignInModal", () => ({
  __esModule: true,
  default: ({ isOpen }: any) =>
    isOpen ? <div data-testid="sign-in-modal" /> : null,
}));

jest.mock("@/components/utility-components/volume-selector", () => ({
  __esModule: true,
  default: ({ volumes, onVolumeChange }: any) => (
    <div>
      {volumes.map((volume: string) => (
        <button key={volume} onClick={() => onVolumeChange(volume)}>
          {volume}
        </button>
      ))}
    </div>
  ),
}));

jest.mock("@/components/utility-components/weight-selector", () => ({
  __esModule: true,
  default: ({ weights, onWeightChange }: any) => (
    <div>
      {weights.map((weight: string) => (
        <button key={weight} onClick={() => onWeightChange(weight)}>
          {weight}
        </button>
      ))}
    </div>
  ),
}));

jest.mock("@/components/utility-components/bulk-selector", () => ({
  __esModule: true,
  default: ({ bulkPrices, onBulkChange }: any) => (
    <div>
      {Array.from(bulkPrices.keys() as IterableIterator<number>).map(
        (units) => (
          <button key={units} onClick={() => onBulkChange(String(units))}>
            {`bulk-${units}`}
          </button>
        )
      )}
    </div>
  ),
}));

jest.mock("@/components/ZapsnagButton", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("@/components/utility-components/modals/event-modals", () => ({
  RawEventModal: () => null,
  EventIdModal: () => null,
}));

jest.mock("@/components/utility-components/use-report-event-flow", () => ({
  __esModule: true,
  default: jest
    .fn()
    .mockReturnValue({ openReportFlow: jest.fn(), reportFlowUi: null }),
}));

jest.mock(
  "@/components/utility-components/dropdowns/location-dropdown",
  () => ({
    locationAvatar: jest.fn().mockReturnValue(null),
  })
);

// ── Typed mock handles ────────────────────────────────────────────────────────

const mockIsP2pkEscrowFeatureEnabled = isP2pkEscrowFeatureEnabled as jest.Mock;

// ── Fixtures & render helper ─────────────────────────────────────────────────

const BUYER_PUBKEY = "buyer_pubkey";
const SELLER_PUBKEY = "seller_pubkey";

function renderCheckoutCard(
  overrides: Partial<ProductData> = {},
  contextOverrides: CheckoutContextOverrides = {}
) {
  const productData = makeProductData({ pubkey: SELLER_PUBKEY, ...overrides });
  const rendered = renderWithCheckoutContext(
    <CheckoutCard
      productData={productData}
      setInvoiceIsPaid={jest.fn()}
      setInvoiceGenerationFailed={jest.fn()}
      setCashuPaymentSent={jest.fn()}
      setCashuPaymentFailed={jest.fn()}
    />,
    {
      signer: { pubkey: BUYER_PUBKEY, isLoggedIn: true },
      ...contextOverrides,
    }
  );
  return { productData, ...rendered };
}

function makeVariantProduct(overrides: Partial<ProductData> = {}) {
  return {
    price: 1000,
    sizes: ["S", "M"],
    sizeQuantities: new Map([
      ["S", 3],
      ["M", 0],
    ]),
    volumes: ["500ml"],
    volumePrices: new Map([["500ml", 700]]),
    weights: ["1kg"],
    weightPrices: new Map([["1kg", 800]]),
    bulkPrices: new Map([[5, 2000]]),
    ...overrides,
  };
}

function latestCallProps(mockFn: jest.Mock) {
  return mockFn.mock.calls[mockFn.mock.calls.length - 1][0];
}

beforeEach(() => {
  jest.clearAllMocks();
  mockIsP2pkEscrowFeatureEnabled.mockReturnValue(false);
  installFetchMock();
  localStorage.clear();
  jest.spyOn(Storage.prototype, "setItem");
  delete (navigator as any).share;
  delete (navigator as any).clipboard;
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("discount code — handleApplyDiscount / handleRemoveDiscount", () => {
  it("applies a valid discount code and reflects appliedDiscount/discountedTotal in the displayed price", async () => {
    const { productData } = renderCheckoutCard({
      price: 1000,
      shippingCost: 100,
      currency: "SATS",
    });

    fireEvent.change(screen.getByLabelText("Discount Code"), {
      target: { value: "save20" },
    });
    mockFetchJsonOnce({ valid: true, discount_percentage: 20 });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await screen.findByRole("button", { name: "Remove" });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining(`pubkey=${productData.pubkey}`)
    );

    const props = latestCallProps(mockDisplayCheckoutCost);
    expect(props.monetaryInfo.price).toBe(800);
    expect(props.monetaryInfo.totalCost).toBe(900);
    expect(props.monetaryInfo.discountPercentage).toBe(20);
  });

  it.each([
    // 20% of 1000 sats
    ["SATS", 1000, 20, 800, "You save 200 SATS"],
    // 10% off 999 sats leaves 899.1, which is charged as 900
    ["SATS", 999, 10, 900, "You save 99 SATS"],
    ["USD", 100, 10, 90, "You save 10 USD"],
  ])(
    "shows the saving for a %s listing priced %d at %d%% off",
    async (currency, price, percent, shownPrice, message) => {
      renderCheckoutCard({ price, currency });

      fireEvent.change(screen.getByLabelText("Discount Code"), {
        target: { value: "code" },
      });
      mockFetchJsonOnce({ valid: true, discount_percentage: percent });
      fireEvent.click(screen.getByRole("button", { name: "Apply" }));
      await screen.findByRole("button", { name: "Remove" });

      expect(screen.getByText(/You save/)).toHaveTextContent(message);
      expect(latestCallProps(mockDisplayCheckoutCost).monetaryInfo.price).toBe(
        shownPrice
      );
    }
  );

  it("shows discountError and leaves appliedDiscount at 0 when the API responds non-OK", async () => {
    renderCheckoutCard();

    fireEvent.change(screen.getByLabelText("Discount Code"), {
      target: { value: "badcode" },
    });
    mockFetchJsonOnce({}, { ok: false, status: 500 });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(
      await screen.findByText("Failed to validate discount code")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove" })
    ).not.toBeInTheDocument();
  });

  it("shows discountError and leaves appliedDiscount at 0 when the fetch call rejects", async () => {
    renderCheckoutCard();

    fireEvent.change(screen.getByLabelText("Discount Code"), {
      target: { value: "badcode" },
    });
    (global.fetch as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(
      await screen.findByText("Failed to apply discount code")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove" })
    ).not.toBeInTheDocument();
  });

  it("clears discountCode/appliedDiscount/discountError on handleRemoveDiscount", async () => {
    renderCheckoutCard();

    fireEvent.change(screen.getByLabelText("Discount Code"), {
      target: { value: "save20" },
    });
    mockFetchJsonOnce({ valid: true, discount_percentage: 20 });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByRole("button", { name: "Remove" });

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    expect(
      screen.queryByRole("button", { name: "Remove" })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
    expect(
      (screen.getByLabelText("Discount Code") as HTMLInputElement).value
    ).toBe("");
  });

  it("scopes the validation request to this product's pubkey (not a hardcoded value)", async () => {
    const { productData } = renderCheckoutCard({ pubkey: "unique_seller_123" });

    fireEvent.change(screen.getByLabelText("Discount Code"), {
      target: { value: "save20" },
    });
    mockFetchJsonOnce({ valid: true, discount_percentage: 20 });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await screen.findByRole("button", { name: "Remove" });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining(`pubkey=${productData.pubkey}`)
    );
  });
});

describe("pricing passthrough to ProductInvoiceCard", () => {
  it("passes the pre-discount price through as originalPrice, leaving discount re-derivation to the child", async () => {
    renderCheckoutCard({ price: 1000, shippingCost: 100, currency: "SATS" });

    fireEvent.change(screen.getByLabelText("Discount Code"), {
      target: { value: "save20" },
    });
    mockFetchJsonOnce({ valid: true, discount_percentage: 20 });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByRole("button", { name: "Remove" });

    fireEvent.click(screen.getByRole("button", { name: "Buy Now" }));

    expect(mockProductInvoiceCard).toHaveBeenCalled();
    const props = latestCallProps(mockProductInvoiceCard);
    expect(props.originalPrice).toBe(1000);
    expect(props.discountCode).toBe("SAVE20");
    expect(props.discountPercentage).toBe(20);
    expect(props.productData.price).toBe(800);
  });

  it("does not mark a Buy Now order as a bundle when no bundle is selected", () => {
    renderCheckoutCard({ price: 1000, currency: "SATS" });

    fireEvent.click(screen.getByRole("button", { name: "Buy Now" }));

    const props = latestCallProps(mockProductInvoiceCard);
    expect(props.selectedBulkOption).toBeUndefined();
  });

  it("resolves volumePrice/weightPrice/bulkPrice from the matching productData map when a selection is active", () => {
    renderCheckoutCard(
      makeVariantProduct({
        sizeQuantities: new Map([
          ["S", 5],
          ["M", 0],
        ]),
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "S" }));
    fireEvent.click(screen.getByRole("button", { name: "500ml" }));
    fireEvent.click(screen.getByRole("button", { name: "1kg" }));
    fireEvent.click(screen.getByRole("button", { name: "bulk-5" }));

    fireEvent.click(screen.getByRole("button", { name: "Buy Now" }));

    expect(mockProductInvoiceCard).toHaveBeenCalled();
    const props = latestCallProps(mockProductInvoiceCard);
    expect(props.productData.volumePrice).toBe(700);
    expect(props.productData.weightPrice).toBe(800);
    expect(props.productData.bulkPrice).toBe(2000);
    expect(props.productData.selectedBulkOption).toBe(5);
  });

  it("drops a bundle with more units than the selected size's stock", () => {
    renderCheckoutCard(makeVariantProduct());

    fireEvent.click(screen.getByRole("button", { name: "S" }));
    fireEvent.click(screen.getByRole("button", { name: "500ml" }));
    fireEvent.click(screen.getByRole("button", { name: "1kg" }));
    fireEvent.click(screen.getByRole("button", { name: "bulk-5" }));

    fireEvent.click(screen.getByRole("button", { name: "Buy Now" }));

    const props = latestCallProps(mockProductInvoiceCard);
    expect(props.productData.selectedBulkOption).toBeUndefined();
    expect(props.productData.bulkPrice).toBeUndefined();
  });

  it("drops a bundle with more units than the listing's Gamma stock tag", () => {
    renderCheckoutCard(
      makeVariantProduct({
        sizes: [],
        sizeQuantities: new Map(),
        stock: 2,
        quantity: 10,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "500ml" }));
    fireEvent.click(screen.getByRole("button", { name: "1kg" }));
    fireEvent.click(screen.getByRole("button", { name: "bulk-5" }));

    fireEvent.click(screen.getByRole("button", { name: "Buy Now" }));

    const props = latestCallProps(mockProductInvoiceCard);
    expect(props.productData.selectedBulkOption).toBeUndefined();
    expect(props.productData.bulkPrice).toBeUndefined();
  });

  it("keeps the bundle during checkout when the listing updates with less stock", () => {
    const listing = (stock: number) =>
      makeProductData({
        pubkey: SELLER_PUBKEY,
        ...makeVariantProduct({ sizeQuantities: new Map([["S", stock]]) }),
      });
    function LiveListing() {
      const [productData, setProductData] = useState(listing(5));
      return (
        <>
          <button onClick={() => setProductData(listing(3))}>Update</button>
          <CheckoutCard
            productData={productData}
            setInvoiceIsPaid={jest.fn()}
            setInvoiceGenerationFailed={jest.fn()}
            setCashuPaymentSent={jest.fn()}
            setCashuPaymentFailed={jest.fn()}
          />
        </>
      );
    }
    renderWithCheckoutContext(<LiveListing />, {
      signer: { pubkey: BUYER_PUBKEY, isLoggedIn: true },
    });

    fireEvent.click(screen.getByRole("button", { name: "S" }));
    fireEvent.click(screen.getByRole("button", { name: "500ml" }));
    fireEvent.click(screen.getByRole("button", { name: "1kg" }));
    fireEvent.click(screen.getByRole("button", { name: "bulk-5" }));
    fireEvent.click(screen.getByRole("button", { name: "Buy Now" }));
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    const props = latestCallProps(mockProductInvoiceCard);
    expect(props.productData.sizeQuantities.get("S")).toBe(3);
    expect(props.selectedBulkOption).toBe(5);
    expect(props.productData.selectedBulkOption).toBe(5);
    expect(props.productData.bulkPrice).toBe(2000);

    // Leaving checkout checks the bundle against the new stock again.
    act(() => props.setIsBeingPaid(false));
    fireEvent.click(screen.getByRole("button", { name: "Buy Now" }));
    expect(
      latestCallProps(mockProductInvoiceCard).productData.selectedBulkOption
    ).toBeUndefined();
  });
});

describe("handleAddToCart", () => {
  it("preserves a cart item added after the listing opened", () => {
    const { productData } = renderCheckoutCard();
    const otherItem = makeProductData({
      id: "other-listing",
      selectedSize: "M",
      selectedQuantity: 2,
    });
    localStorage.setItem(STORAGE_KEYS.CART, JSON.stringify([otherItem]));

    const addButton = screen.getByRole("button", { name: "Add To Cart" });
    fireEvent.click(addButton);

    expect(storage.getJson(STORAGE_KEYS.CART, [])).toEqual([
      otherItem,
      productData,
    ]);
    expect(addButton).toBeDisabled();
  });

  it("does not restore a cart item removed after the listing opened", () => {
    const otherItem = makeProductData({ id: "other-listing" });
    localStorage.setItem(STORAGE_KEYS.CART, JSON.stringify([otherItem]));
    const { productData } = renderCheckoutCard();
    localStorage.removeItem(STORAGE_KEYS.CART);

    fireEvent.click(screen.getByRole("button", { name: "Add To Cart" }));

    expect(storage.getJson(STORAGE_KEYS.CART, [])).toEqual([productData]);
  });

  it("keeps the saved item when the other tab's storage event has not arrived", () => {
    const { productData } = renderCheckoutCard();
    const savedCart = [{ ...productData, selectedSize: "M" }];
    localStorage.setItem(STORAGE_KEYS.CART, JSON.stringify(savedCart));

    fireEvent.click(screen.getByRole("button", { name: "Add To Cart" }));

    expect(storage.getJson(STORAGE_KEYS.CART, [])).toEqual(savedCart);
  });

  it("shows FailureModal instead of adding to cart when totalCost < 1", () => {
    renderCheckoutCard({ totalCost: 0, currency: "SATS" });

    fireEvent.click(screen.getByRole("button", { name: "Add To Cart" }));

    expect(
      screen.getByText(
        "The price and/or currency set for this listing was invalid."
      )
    ).toBeInTheDocument();
    expect(Storage.prototype.setItem).not.toHaveBeenCalledWith(
      "cart",
      expect.anything()
    );
  });

  it("shows FailureModal for an invalid currency", () => {
    renderCheckoutCard({ currency: "FAKECUR", totalCost: 500 });

    fireEvent.click(screen.getByRole("button", { name: "Add To Cart" }));

    expect(
      screen.getByText(
        "The price and/or currency set for this listing was invalid."
      )
    ).toBeInTheDocument();
  });

  it("persists {code: discountCode} into localStorage cartDiscounts keyed by productData.pubkey, guarded by isCartDiscountsMap", async () => {
    const { productData } = renderCheckoutCard({
      currency: "SATS",
      totalCost: 900,
    });

    fireEvent.change(screen.getByLabelText("Discount Code"), {
      target: { value: "save15" },
    });
    mockFetchJsonOnce({ valid: true, discount_percentage: 15 });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByRole("button", { name: "Remove" });

    fireEvent.click(screen.getByRole("button", { name: "Add To Cart" }));

    expect(Storage.prototype.setItem).toHaveBeenCalledWith(
      "cartDiscounts",
      JSON.stringify({ [productData.pubkey]: { code: "SAVE15" } })
    );
  });

  it("does not corrupt existing cartDiscounts entries for other products when adding this one", async () => {
    localStorage.setItem(
      "cartDiscounts",
      JSON.stringify({ other_seller_pubkey: { code: "OLD10" } })
    );
    const { productData } = renderCheckoutCard({
      currency: "SATS",
      totalCost: 900,
    });

    fireEvent.change(screen.getByLabelText("Discount Code"), {
      target: { value: "save15" },
    });
    mockFetchJsonOnce({ valid: true, discount_percentage: 15 });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByRole("button", { name: "Remove" });

    fireEvent.click(screen.getByRole("button", { name: "Add To Cart" }));

    expect(Storage.prototype.setItem).toHaveBeenCalledWith(
      "cartDiscounts",
      JSON.stringify({
        other_seller_pubkey: { code: "OLD10" },
        [productData.pubkey]: { code: "SAVE15" },
      })
    );
  });
});

describe("handleShare", () => {
  it("calls navigator.share when available", async () => {
    const shareMock = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", {
      value: shareMock,
      configurable: true,
    });
    const { productData } = renderCheckoutCard();

    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    await waitFor(() =>
      expect(shareMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: productData.title,
          url: expect.stringContaining("/listing/"),
        })
      )
    );
  });

  it("falls back to clipboard + SuccessModal when navigator.share is undefined", async () => {
    const writeTextMock = jest.fn();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });
    renderCheckoutCard();

    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    expect(writeTextMock).toHaveBeenCalledWith(
      expect.stringContaining("/listing/")
    );
    expect(
      await screen.findByText("Listing URL copied to clipboard!")
    ).toBeInTheDocument();
  });
});

describe("Buy Now / Add to Cart gating", () => {
  it("disables both buttons when a required size/volume/weight selection is missing", () => {
    renderCheckoutCard(makeVariantProduct());

    expect(screen.getByRole("button", { name: "Buy Now" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add To Cart" })).toBeDisabled();
  });

  it("enables both buttons once all required selections are made", () => {
    renderCheckoutCard(makeVariantProduct());

    fireEvent.click(screen.getByRole("button", { name: "S" }));
    fireEvent.click(screen.getByRole("button", { name: "500ml" }));
    fireEvent.click(screen.getByRole("button", { name: "1kg" }));

    expect(screen.getByRole("button", { name: "Buy Now" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Add To Cart" })).toBeEnabled();
  });

  it("opens SignInModal instead of toggling isBeingPaid when toggleBuyNow is clicked while logged out", () => {
    renderCheckoutCard({}, { signer: { pubkey: "", isLoggedIn: false } });

    fireEvent.click(screen.getByRole("button", { name: "Buy Now" }));

    expect(screen.getByTestId("sign-in-modal")).toBeInTheDocument();
    expect(mockProductInvoiceCard).not.toHaveBeenCalled();
  });
});

describe("cart hydration on mount", () => {
  it("hydrates cart state from the storage manager", () => {
    localStorage.setItem("cart", JSON.stringify([{ id: "prod1" }]));

    renderCheckoutCard({ id: "prod1" });

    expect(screen.getByRole("button", { name: "Add To Cart" })).toBeDisabled();
  });

  it("defaults to an empty cart when storage is empty", () => {
    renderCheckoutCard({ id: "prod1" });

    expect(screen.getByRole("button", { name: "Add To Cart" })).toBeEnabled();
  });

  it("updates the add button when another tab adds or removes the listing", () => {
    const { productData } = renderCheckoutCard();
    const addButton = screen.getByRole("button", { name: "Add To Cart" });
    const savedCart = JSON.stringify([productData]);

    localStorage.setItem(STORAGE_KEYS.CART, savedCart);
    fireEvent(
      window,
      new StorageEvent("storage", {
        key: STORAGE_KEYS.CART,
        newValue: savedCart,
        storageArea: localStorage,
      })
    );
    expect(addButton).toBeDisabled();

    localStorage.removeItem(STORAGE_KEYS.CART);
    fireEvent(
      window,
      new StorageEvent("storage", {
        key: STORAGE_KEYS.CART,
        oldValue: savedCart,
        storageArea: localStorage,
      })
    );
    expect(addButton).toBeEnabled();
  });
});

describe("merchant-quality badge thresholds", () => {
  function renderWithMerchantReview(score: number) {
    return renderCheckoutCard(
      {},
      {
        reviews: {
          merchantReviewsData: new Map([[SELLER_PUBKEY, [score]]]),
          productReviewsData: new Map([[SELLER_PUBKEY, new Map()]]),
        },
      }
    );
  }

  it("shows no badge at all when the seller has no review data", () => {
    renderCheckoutCard();

    expect(screen.queryByText("Trustworthy seller")).not.toBeInTheDocument();
    expect(screen.queryByText("Solid seller")).not.toBeInTheDocument();
    expect(screen.queryByText("Questionable seller")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Don't trust, don't bother verifying")
    ).not.toBeInTheDocument();
  });

  it("labels a score of exactly 0.75 'Trustworthy seller'", () => {
    renderWithMerchantReview(0.75);
    expect(screen.getByText("Trustworthy seller")).toBeInTheDocument();
  });

  it("labels a score just below 0.75 'Solid seller', not 'Trustworthy seller'", () => {
    renderWithMerchantReview(0.74);
    expect(screen.getByText("Solid seller")).toBeInTheDocument();
    expect(screen.queryByText("Trustworthy seller")).not.toBeInTheDocument();
  });

  it("labels a score of exactly 0.5 'Solid seller'", () => {
    renderWithMerchantReview(0.5);
    expect(screen.getByText("Solid seller")).toBeInTheDocument();
  });

  it("labels a score just below 0.5 'Questionable seller', not 'Solid seller'", () => {
    renderWithMerchantReview(0.49);
    expect(screen.getByText("Questionable seller")).toBeInTheDocument();
    expect(screen.queryByText("Solid seller")).not.toBeInTheDocument();
  });

  it("labels a score of exactly 0.25 'Questionable seller'", () => {
    renderWithMerchantReview(0.25);
    expect(screen.getByText("Questionable seller")).toBeInTheDocument();
  });

  it("labels a score just below 0.25 'Don't trust, don't bother verifying', not 'Questionable seller'", () => {
    renderWithMerchantReview(0.24);
    expect(
      screen.getByText("Don't trust, don't bother verifying")
    ).toBeInTheDocument();
    expect(screen.queryByText("Questionable seller")).not.toBeInTheDocument();
  });

  it("explains in a tooltip that the badge covers all the seller's products", () => {
    renderCheckoutCard(
      {},
      {
        reviews: {
          merchantReviewsData: new Map([[SELLER_PUBKEY, [1, 0.5, 1]]]),
          productReviewsData: new Map([[SELLER_PUBKEY, new Map()]]),
        },
      }
    );

    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "Based on 3 reviews across this seller's products"
    );
    // Keyboard and screen reader users get the same text.
    expect(
      screen.getByLabelText(
        "Trustworthy seller. Based on 3 reviews across this seller's products"
      )
    ).toHaveAttribute("tabindex", "0");
  });

  it("uses the singular for one review", () => {
    renderWithMerchantReview(0.6);
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "Based on 1 review across this seller's products"
    );
  });
});

describe("product reviews", () => {
  it("no longer renders the reviews of the listing", () => {
    renderCheckoutCard(
      { d: "listing-d" },
      {
        reviews: {
          merchantReviewsData: new Map([[SELLER_PUBKEY, [1]]]),
          productReviewsData: new Map([
            [
              SELLER_PUBKEY,
              new Map([
                [
                  "listing-d",
                  new Map([
                    [
                      "reviewer_pubkey",
                      [
                        ["comment", "Lovely listing"],
                        ["rating", "1", "thumb"],
                      ],
                    ],
                  ]),
                ],
              ]),
            ],
          ]),
        },
      }
    );

    // The seller badge still uses the review data.
    expect(screen.getByText("Trustworthy seller")).toBeInTheDocument();
    expect(screen.queryByText("Product Reviews")).not.toBeInTheDocument();
    expect(screen.queryByText(/Lovely listing/)).not.toBeInTheDocument();
  });
});

describe("rating summary near the title", () => {
  const reviewsFor = (dTag: string) => ({
    reviews: {
      productReviewsData: new Map([
        [
          SELLER_PUBKEY,
          new Map([
            [
              dTag,
              new Map([
                ["reviewer_a", [["rating", "1", "thumb"]]],
                ["reviewer_b", [["rating", "0", "thumb"]]],
              ]),
            ],
          ]),
        ],
      ]),
    },
  });

  it("shows the average rating right after the title", () => {
    renderCheckoutCard({ d: "listing-d" }, reviewsFor("listing-d"));

    const summary = screen.getByRole("button", {
      name: "Rated 2.5 out of 5 from 2 reviews. Go to reviews",
    });
    const title = screen.getByRole("heading", { name: "Test Item" });
    expect(
      title.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("shows nothing when the listing has no reviews", () => {
    renderCheckoutCard({ d: "listing-d" });

    expect(
      screen.queryByRole("button", { name: /Go to reviews/ })
    ).not.toBeInTheDocument();
  });

  it("is not shown for a zapsnag listing", () => {
    renderCheckoutCard({ d: "zapsnag" }, reviewsFor("zapsnag"));

    expect(
      screen.queryByRole("button", { name: /Go to reviews/ })
    ).not.toBeInTheDocument();
  });
});

describe("product image lightbox", () => {
  it("opens uncropped lightbox when clicking the main image and navigates multi-image galleries", () => {
    renderCheckoutCard({
      title: "Cardigan lana vintage",
      images: ["front.jpg", "label.jpg", "detail.jpg"],
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Enlarge product image" })
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    const lightboxImg = screen.getByAltText("Cardigan lana vintage image 1");
    expect(lightboxImg).toHaveAttribute("src", "front.jpg");
    expect(lightboxImg).toHaveClass("object-contain");

    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(
      screen.getByAltText("Cardigan lana vintage image 2")
    ).toHaveAttribute("src", "label.jpg");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("3 / 3")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByText("2 / 3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View image 1" }));
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
  });

  it("advances cleanly through galleries with duplicate image URLs", () => {
    renderCheckoutCard({
      title: "Duplicate Photos Item",
      images: ["a.jpg", "b.jpg", "a.jpg", "c.jpg"],
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Enlarge product image" })
    );
    expect(screen.getByText("1 / 4")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    expect(screen.getByText("2 / 4")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    expect(screen.getByText("3 / 4")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    expect(screen.getByText("4 / 4")).toBeInTheDocument();
    expect(
      screen.getByAltText("Duplicate Photos Item image 4")
    ).toHaveAttribute("src", "c.jpg");
  });

  it("does not render zoom controls or open an empty lightbox when a listing has no images", () => {
    renderCheckoutCard({
      title: "No Photos Item",
      images: [],
    });

    expect(
      screen.queryByRole("button", { name: "Enlarge product image" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open full-size image view" })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByAltText("Selected product image"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

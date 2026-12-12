import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import CartInvoiceCard from "@/components/cart-invoice-card";
import CartPage from "@/pages/cart";
import { parseTags } from "@/utils/parsers/product-parser-functions";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import type { NostrEvent } from "@/utils/types/types";

jest.mock("next/router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

jest.mock("@heroui/react", () => ({
  Button: ({
    children,
    isDisabled,
    onClick,
  }: {
    children: ReactNode;
    isDisabled?: boolean;
    onClick?: () => void;
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {children}
    </button>
  ),
  Input: () => null,
  Modal: () => null,
  ModalContent: () => null,
  ModalHeader: () => null,
  ModalBody: () => null,
}));

jest.mock("@/components/utility-components/protected-route", () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));

jest.mock("@/components/storefront/storefront-theme-wrapper", () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));

jest.mock("@/components/cart-invoice-card", () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));

const mockInvoiceCard = jest.mocked(CartInvoiceCard);

function listing(stockTags: string[][]): NostrEvent {
  return {
    id: "shirt",
    pubkey: "a".repeat(64),
    kind: 30402,
    content: "A cotton shirt",
    created_at: 1,
    sig: "",
    tags: [
      ["d", "shirt"],
      ["title", "Shirt"],
      ["price", "100", "SAT"],
      ...stockTags,
    ],
  };
}

function storeListing(stockTags: string[][], selectedSize?: string) {
  const product = parseTags(listing(stockTags))!;
  storage.setJson(STORAGE_KEYS.CART, [{ ...product, selectedSize }]);
  return product;
}

async function openCheckout() {
  const button = screen.getByRole("button", { name: "Proceed To Checkout" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  return mockInvoiceCard.mock.lastCall![0];
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mockInvoiceCard.mockClear();
});

it("lets a buyer order two shirts when only the selected size has a stock count", async () => {
  storeListing([["size", "M", "2"]], "M");
  render(<CartPage />);

  const quantity = await screen.findByRole("spinbutton");
  expect(quantity).toHaveAttribute("max", "2");
  expect(screen.getByText("Size M")).toBeInTheDocument();
  expect(screen.getByText("2 in stock")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Increase quantity" }));
  expect(quantity).toHaveValue(2);
  expect(
    screen.getByRole("button", { name: "Increase quantity" })
  ).toBeDisabled();

  const checkout = await openCheckout();
  expect(checkout.products[0]?.selectedSize).toBe("M");
  expect(checkout.quantities.shirt).toBe(2);
});

it("caps a storefront cart quantity at the selected size's stock", async () => {
  const product = storeListing(
    [
      ["quantity", "10"],
      ["size", "M", "2"],
      ["size", "L", "8"],
    ],
    "M"
  );
  storage.setSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY, product.pubkey);
  render(<CartPage />);

  const quantity = await screen.findByRole("spinbutton");
  expect(quantity).toHaveAttribute("max", "2");
  fireEvent.change(quantity, { target: { value: "3" } });
  expect(quantity).toHaveValue(2);
  expect((await openCheckout()).quantities.shirt).toBe(2);
});

it.each([
  ["the selected size", "10", "0"],
  ["the entire listing", "0", "2"],
])("shows out of stock when %s is sold out", async (_, total, medium) => {
  storeListing(
    [
      ["quantity", total],
      ["size", "M", medium],
      ["size", "L", "10"],
    ],
    "M"
  );
  render(<CartPage />);

  expect(await screen.findByText("Out of stock")).toBeInTheDocument();
  expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
});

it("uses the listing quantity for items without a selected size", async () => {
  storeListing([["quantity", "4"]]);
  render(<CartPage />);

  expect(await screen.findByRole("spinbutton")).toHaveAttribute("max", "4");
  expect(screen.getByText("4 in stock")).toBeInTheDocument();
});

it("treats size stock as unknown when an older cart has no listing event", async () => {
  const product = parseTags(
    listing([
      ["quantity", "10"],
      ["size", "M", "2"],
    ])
  )!;
  storage.setJson(STORAGE_KEYS.CART, [
    { ...product, rawEvent: undefined, selectedSize: "M" },
  ]);
  render(<CartPage />);

  expect(await screen.findByText("Shirt")).toBeInTheDocument();
  expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
  expect((await openCheckout()).products[0]?.selectedSize).toBe("M");
});

it("refreshes the size stock when the buyer reviews a new listing version", async () => {
  storeListing(
    [
      ["quantity", "10"],
      ["size", "M", "2"],
    ],
    "M"
  );
  render(<CartPage />);
  await screen.findByText("Shirt");
  const checkout = await openCheckout();
  const updated = {
    ...listing([
      ["quantity", "10"],
      ["size", "M", "4"],
    ]),
    id: "updated-shirt",
    created_at: 2,
  };
  act(() =>
    checkout.onListingsChanged?.([{ productId: "shirt", event: updated }])
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Review listing updates" })
  );

  expect(await screen.findByRole("spinbutton")).toHaveAttribute("max", "4");
  expect(screen.getByText("4 in stock")).toBeInTheDocument();
  expect((await openCheckout()).products[0]?.id).toBe("updated-shirt");
});

it("scopes the cart to the storefront a custom domain sent the shopper from", async () => {
  const shirt = parseTags(listing([]))!;
  const mug = parseTags({
    ...listing([]),
    id: "mug",
    pubkey: "b".repeat(64),
    tags: [
      ["d", "mug"],
      ["title", "Mug"],
      ["price", "50", "SAT"],
    ],
  })!;
  storage.setJson(STORAGE_KEYS.CART, [shirt, mug]);
  storage.setItem(STORAGE_KEYS.SF_SELLER_PUBKEY, mug.pubkey);
  storage.setItem(STORAGE_KEYS.SF_SHOP_SLUG, "mugs");
  window.history.pushState({}, "", `/cart?storefront=${shirt.pubkey}`);

  try {
    render(<CartPage />);

    expect(await screen.findByText("Shirt")).toBeInTheDocument();
    expect(screen.queryByText("Mug")).not.toBeInTheDocument();
    expect(storage.getItem(STORAGE_KEYS.SF_SELLER_PUBKEY)).toBe(shirt.pubkey);
    expect(storage.getItem(STORAGE_KEYS.SF_SHOP_SLUG)).toBeNull();
  } finally {
    window.history.pushState({}, "", "/");
  }
});

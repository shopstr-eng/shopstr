import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InputHTMLAttributes, ReactNode } from "react";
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
  Input: ({
    label,
    value,
    onChange,
  }: InputHTMLAttributes<HTMLInputElement> & { label: string }) => (
    <input aria-label={label} value={value} onChange={onChange} />
  ),
  Modal: ({ isOpen, children }: { isOpen?: boolean; children?: ReactNode }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
  ModalContent: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  ModalHeader: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  ModalBody: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ModalFooter: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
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

it("remembers the last committed quantity and subtotal after reopening the cart", async () => {
  storeListing([["quantity", "10"]]);
  const cart = render(<CartPage />);
  const input = await screen.findByRole("spinbutton");
  fireEvent.change(input, { target: { value: "5" } });
  fireEvent.blur(input);
  cart.unmount();

  render(<CartPage />);
  expect(await screen.findByRole("spinbutton")).toHaveValue(5);
  const checkout = await openCheckout();
  expect(checkout.quantities.shirt).toBe(5);
  expect(checkout.subtotalCost).toBe(500);
});

it("updates only the selected storefront item in the latest stored cart", async () => {
  const shirt = storeListing([["size", "M", "3"]], "M");
  storage.setSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY, shirt.pubkey);
  render(<CartPage />);
  const increase = await screen.findByRole("button", {
    name: "Increase quantity",
  });
  const other = { id: "hat", pubkey: "another-seller", selectedQuantity: 4 };
  const saved = storage.getJson(STORAGE_KEYS.CART, []);
  storage.setJson(STORAGE_KEYS.CART, [...saved, other]);
  fireEvent.click(increase);
  expect(storage.getJson(STORAGE_KEYS.CART, [])).toEqual([
    expect.objectContaining({
      id: "shirt",
      selectedSize: "M",
      selectedQuantity: 2,
    }),
    other,
  ]);

  // Another tab removed the shirt while this page was open.
  storage.setJson(STORAGE_KEYS.CART, [other]);
  fireEvent.click(screen.getByRole("button", { name: "Decrease quantity" }));
  expect(storage.getJson(STORAGE_KEYS.CART, [])).toEqual([other]);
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
  fireEvent.blur(quantity);
  expect(quantity).toHaveValue(2);
  expect((await openCheckout()).quantities.shirt).toBe(2);
});

it("caps the quantity at the listing's stock when the size has no stock count", async () => {
  storeListing(
    [
      ["quantity", "4"],
      ["size", "M"],
    ],
    "M"
  );
  render(<CartPage />);

  expect(await screen.findByRole("spinbutton")).toHaveAttribute("max", "4");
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

it("lets a buyer clear the quantity and type a new one", async () => {
  storeListing([["quantity", "20"]]);
  render(<CartPage />);

  const quantity = await screen.findByRole("spinbutton");
  await userEvent.clear(quantity);
  expect(quantity).toHaveValue(null);
  await userEvent.type(quantity, "3");
  expect(quantity).toHaveValue(3);

  // Clicking checkout leaves the field first, so the typed number is used.
  const checkout = screen.getByRole("button", { name: "Proceed To Checkout" });
  await waitFor(() => expect(checkout).toBeEnabled());
  await userEvent.click(checkout);
  expect(mockInvoiceCard.mock.lastCall![0].quantities.shirt).toBe(3);
});

it("keeps a typed 05 as 5 without a note", async () => {
  storeListing([["quantity", "20"]]);
  render(<CartPage />);

  const quantity = await screen.findByRole("spinbutton");
  await userEvent.clear(quantity);
  await userEvent.type(quantity, "05");
  await userEvent.tab();
  expect(quantity).toHaveValue(5);
  expect(quantity).toHaveDisplayValue("5");
  expect(screen.queryByText(/quantity set to/i)).not.toBeInTheDocument();
});

it.each([
  ["0", "0"],
  ["empty", ""],
])("sets a quantity of %s to 1 and tells the buyer", async (_, typed) => {
  storeListing([["quantity", "20"]]);
  render(<CartPage />);

  const quantity = await screen.findByRole("spinbutton");
  await userEvent.clear(quantity);
  if (typed) await userEvent.type(quantity, typed);
  await userEvent.tab();
  expect(quantity).toHaveValue(1);
  expect(screen.getByText("Quantity set to 1")).toBeInTheDocument();

  await userEvent.type(quantity, "2");
  expect(screen.queryByText("Quantity set to 1")).not.toBeInTheDocument();
});

it("sets a quantity above the stock to the stock and tells the buyer", async () => {
  storeListing([["quantity", "20"]]);
  render(<CartPage />);

  const quantity = await screen.findByRole("spinbutton");
  await userEvent.clear(quantity);
  await userEvent.type(quantity, "25");
  await userEvent.tab();
  expect(quantity).toHaveValue(20);
  expect(
    screen.getByText("Only 20 in stock, quantity set to 20")
  ).toBeInTheDocument();
  expect((await openCheckout()).quantities.shirt).toBe(20);
});

it.each([
  ["1e1", 10, null],
  ["1e2", 20, "Only 20 in stock, quantity set to 20"],
  ["2.5", 2, "Quantity set to 2"],
])(
  "reads a pasted %s as the whole number when the buyer leaves the field",
  async (pasted, expected, note) => {
    storeListing([["quantity", "20"]]);
    render(<CartPage />);

    const quantity = await screen.findByRole("spinbutton");
    // userEvent.paste turns 1e1 into 10 itself, but a browser keeps the
    // pasted text as the value, so set it directly.
    fireEvent.change(quantity, { target: { value: pasted } });
    fireEvent.blur(quantity);
    expect(quantity).toHaveDisplayValue(String(expected));
    if (note) {
      expect(screen.getByText(note)).toBeInTheDocument();
    } else {
      expect(screen.queryByText(/quantity set to/i)).not.toBeInTheDocument();
    }
    expect((await openCheckout()).quantities.shirt).toBe(expected);
  }
);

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

it.each([
  ["25", "2", "2 bundles in stock"],
  ["10", "1", "1 bundle in stock"],
])(
  "counts a bundle's units against a stock of %s",
  async (stock, max, text) => {
    const product = parseTags(
      listing([
        ["quantity", stock],
        ["bulk", "10", "900"],
      ])
    )!;
    storage.setJson(STORAGE_KEYS.CART, [
      { ...product, selectedBulkOption: 10, bulkPrice: 900 },
    ]);
    render(<CartPage />);

    expect(await screen.findByRole("spinbutton")).toHaveAttribute("max", max);
    expect(screen.getByText(text)).toBeInTheDocument();
  }
);

it.each([
  ["25", "Cart updated. Review the new details before paying."],
  ["15", "Check the items marked below before continuing."],
])(
  "checks two bundles of 10 against a new listing version with %s in stock",
  async (stock, message) => {
    const product = parseTags(
      listing([
        ["quantity", "30"],
        ["bulk", "10", "900"],
      ])
    )!;
    storage.setJson(STORAGE_KEYS.CART, [
      { ...product, selectedBulkOption: 10, bulkPrice: 900 },
    ]);
    render(<CartPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Increase quantity" })
    );
    expect(screen.getByRole("spinbutton")).toHaveValue(2);
    const checkout = await openCheckout();
    const updated = {
      ...listing([
        ["quantity", stock],
        ["bulk", "10", "900"],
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

    expect(await screen.findByText(message)).toBeInTheDocument();
  }
);

it("shows a bundle with more units than the stock as out of stock", async () => {
  const product = parseTags(
    listing([
      ["quantity", "5"],
      ["bulk", "10", "900"],
    ])
  )!;
  storage.setJson(STORAGE_KEYS.CART, [
    { ...product, selectedBulkOption: 10, bulkPrice: 900 },
  ]);
  render(<CartPage />);

  expect(await screen.findByText("Out of stock")).toBeInTheDocument();
  expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
});

it.each([
  ["leaves out a rejected discount code", { valid: false }, undefined],
  [
    "sends an applied discount code",
    { valid: true, discount_percentage: 10 },
    "SAVE10",
  ],
  ["leaves out a discount code that was never applied", null, undefined],
])("%s at checkout", async (_, codeCheck, expected) => {
  const { pubkey } = storeListing([]);
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => codeCheck,
  });
  render(<CartPage />);

  fireEvent.change(await screen.findByLabelText("Discount Code"), {
    target: { value: "SAVE10" },
  });
  if (codeCheck) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    });
  }

  expect((await openCheckout()).discountCodes?.[pubkey]).toBe(expected);
});

it("shows stock limits and out-of-stock state for listings using Gamma stock tags", async () => {
  storeListing([
    ["stock", "0"],
    ["quantity", "5"],
  ]);
  const soldOutView = render(<CartPage />);
  expect(await screen.findByText("Out of stock")).toBeInTheDocument();
  soldOutView.unmount();

  localStorage.clear();
  storeListing([["stock", "2"]]);
  render(<CartPage />);
  expect(await screen.findByText("2 in stock")).toBeInTheDocument();
});

it("flags a cart item for review when a listing revision drops its Gamma stock below cart quantity", async () => {
  storeListing([["stock", "5"]]);
  render(<CartPage />);

  const input = await screen.findByRole("spinbutton");
  fireEvent.change(input, { target: { value: "3" } });
  fireEvent.blur(input);

  const checkout = await openCheckout();
  const updated = {
    ...listing([["stock", "2"]]),
    id: "updated-shirt",
    created_at: 2,
  };
  act(() =>
    checkout.onListingsChanged?.([{ productId: "shirt", event: updated }])
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Review listing updates" })
  );

  expect(
    await screen.findByText(/The quantity is no longer available/i)
  ).toBeInTheDocument();
});

it("renders per-seller headers with subtotals and clears cart only after confirmation", async () => {
  const sellerAEvent = listing([]);
  const sellerBEvent: NostrEvent = {
    ...listing([]),
    id: "mug",
    pubkey: "b".repeat(64),
    tags: [
      ["d", "mug"],
      ["title", "Mug"],
      ["price", "250", "SAT"],
    ],
  };

  storage.setJson(STORAGE_KEYS.CART, [
    parseTags(sellerAEvent)!,
    parseTags(sellerBEvent)!,
  ]);
  storage.setJson(STORAGE_KEYS.CART_DISCOUNTS, {
    ["a".repeat(64)]: { code: "SAVE10" },
  });

  render(<CartPage />);

  expect(await screen.findByText("1 item · 100 sats")).toBeInTheDocument();
  expect(screen.getByText("1 item · 250 sats")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Clear Cart" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Clear shopping cart?")).toBeInTheDocument();

  // Cancelling preserves the cart
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep Items" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(storage.getJson(STORAGE_KEYS.CART, [])).toHaveLength(2);

  // Confirming clears cart items and discounts
  fireEvent.click(screen.getByRole("button", { name: "Clear Cart" }));
  const confirmDialog = screen.getByRole("dialog");
  fireEvent.click(
    within(confirmDialog).getByRole("button", { name: "Clear Cart" })
  );

  expect(
    await screen.findByText("Your cart is empty . . .")
  ).toBeInTheDocument();
  expect(storage.getJson(STORAGE_KEYS.CART, [])).toEqual([]);
  expect(storage.getItem(STORAGE_KEYS.CART_DISCOUNTS)).toBeNull();
});

it("shows itemCount rather than unitCount in the per-seller header", async () => {
  const product = parseTags(listing([["quantity", "10"]]))!;
  storage.setJson(STORAGE_KEYS.CART, [{ ...product, selectedQuantity: 3 }]);

  render(<CartPage />);

  expect(await screen.findByText("1 item · 300 sats")).toBeInTheDocument();
  expect(screen.getByText("Subtotal (1 item): 300 sats")).toBeInTheDocument();
});

it("does not restore cleared discounts when loadCart or handleApplyDiscount finishes after Clear Cart", async () => {
  const sellerA = "a".repeat(64);
  let resolveLoadValidation!: (res: {
    ok: boolean;
    json: () => Promise<unknown>;
  }) => void;
  let resolveApplyValidation!: (res: {
    ok: boolean;
    json: () => Promise<unknown>;
  }) => void;

  global.fetch = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLoadValidation = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveApplyValidation = resolve;
        })
    );

  storage.setJson(STORAGE_KEYS.CART, [parseTags(listing([]))!]);
  storage.setJson(STORAGE_KEYS.CART_DISCOUNTS, {
    [sellerA]: { code: "SAVED10" },
  });

  render(<CartPage />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));

  // Clear while loadCart's discount validation is still in-flight
  fireEvent.click(screen.getByRole("button", { name: "Clear Cart" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Clear Cart",
    })
  );

  await act(async () => {
    resolveLoadValidation({
      ok: true,
      json: async () => ({ valid: true, discount_percentage: 10 }),
    });
  });

  expect(storage.getItem(STORAGE_KEYS.CART_DISCOUNTS)).toBeNull();

  // Re-add item, click Apply, then clear before Apply resolves
  localStorage.clear();
  storage.setJson(STORAGE_KEYS.CART, [parseTags(listing([]))!]);
  const secondCart = render(<CartPage />);

  fireEvent.change(await screen.findByLabelText("Discount Code"), {
    target: { value: "LIVE20" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));

  fireEvent.click(screen.getByRole("button", { name: "Clear Cart" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Clear Cart",
    })
  );

  await act(async () => {
    resolveApplyValidation({
      ok: true,
      json: async () => ({ valid: true, discount_percentage: 20 }),
    });
  });

  expect(storage.getItem(STORAGE_KEYS.CART_DISCOUNTS)).toBeNull();
  secondCart.unmount();
});

it("warns and clears only the active storefront seller's items and discount", async () => {
  const storefrontSeller = "a".repeat(64);
  const otherSeller = "b".repeat(64);

  const storefrontItem = parseTags(listing([]))!;
  const otherItem = parseTags({
    ...listing([]),
    id: "mug",
    pubkey: otherSeller,
    tags: [
      ["d", "mug"],
      ["title", "Mug"],
      ["price", "250", "SAT"],
    ],
  })!;

  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ valid: true, discount_percentage: 10 }),
  });

  storage.setItem(STORAGE_KEYS.SF_SELLER_PUBKEY, storefrontSeller);
  storage.setJson(STORAGE_KEYS.CART, [storefrontItem, otherItem]);
  storage.setJson(STORAGE_KEYS.CART_DISCOUNTS, {
    [storefrontSeller]: { code: "SF10" },
    [otherSeller]: { code: "OTHER10" },
  });

  render(<CartPage />);

  expect(await screen.findByText("1 item · 100 sats")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Clear Cart" }));
  const dialog = screen.getByRole("dialog");
  expect(
    within(dialog).getByText(/Items from other shops will be kept\./i)
  ).toBeInTheDocument();

  fireEvent.click(within(dialog).getByRole("button", { name: "Clear Cart" }));

  expect(
    await screen.findByText("Your cart is empty . . .")
  ).toBeInTheDocument();

  const remainingCart = storage.getJson(STORAGE_KEYS.CART, []) as Array<{
    id: string;
  }>;
  expect(remainingCart.map((p) => p.id)).toEqual(["mug"]);
  expect(storage.getJson(STORAGE_KEYS.CART_DISCOUNTS, {})).toEqual({
    [otherSeller]: { code: "OTHER10" },
  });
});

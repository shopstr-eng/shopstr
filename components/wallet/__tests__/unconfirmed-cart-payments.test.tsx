import { fireEvent, render, screen } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { STORAGE_KEY_PREFIXES } from "@/utils/storage";
import UnconfirmedCartPayments from "../unconfirmed-cart-payments";

const buyer = "a".repeat(64);
const other = "b".repeat(64);
const seller = "c".repeat(64);
const prefix = STORAGE_KEY_PREFIXES.QUARANTINED_CART_PAYMENT;

function seed(orderId = "order-1", overrides: Record<string, unknown> = {}) {
  localStorage.setItem(
    prefix + orderId,
    JSON.stringify({
      orderId,
      buyerPubkey: buyer,
      sellerPubkey: seller,
      productId: "coffee",
      mintUrl: "https://mint.example/Bitcoin",
      encryptedToken: "private-token",
      amountSats: 1000,
      createdAt: 1700000000000,
      ...overrides,
    })
  );
}

function view(pubkey = buyer, isLoggedIn = true) {
  return (
    <SignerContext.Provider value={{ pubkey, isLoggedIn }}>
      <UnconfirmedCartPayments />
    </SignerContext.Provider>
  );
}

beforeEach(() => localStorage.clear());

it("shows only the active buyer's payments, newest first, with a seller inquiry link", () => {
  seed();
  seed("order-2", { createdAt: 1700000010000 });
  seed("other", { buyerPubkey: other });
  seed("unbound", { buyerPubkey: undefined });
  const { rerender, container } = render(view());
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent("Order order-2");
  expect(rows[1]).toHaveTextContent("Mint https://mint.example/Bitcoin");
  expect(rows[1]).toHaveTextContent(`${(1000).toLocaleString()} sats`);
  expect(
    screen.getAllByRole("link", { name: "Contact seller" })[0]
  ).toHaveAttribute(
    "href",
    `/orders?pk=${nip19.npubEncode(seller)}&isInquiry=true`
  );
  expect(container.innerHTML).not.toContain("private-token");
  rerender(view(other));
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByText("Order other")).toBeInTheDocument();
  rerender(view(other, false));
  expect(container).toBeEmptyDOMElement();
});

it("keeps malformed records out of the view without deleting them", () => {
  localStorage.setItem(prefix + "bad", "{");
  seed("mismatch", { orderId: "different" });
  seed("bad-seller", { sellerPubkey: "broken" });
  seed("bad-amount", { amountSats: -2 });
  seed("bad-mint", { mintUrl: "https://user:pass@mint.example" });
  seed("missing", { encryptedToken: "" });
  seed();
  const { container } = render(view());
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(localStorage.length).toBe(7);
  localStorage.removeItem(prefix + "order-1");
  fireEvent(window, new StorageEvent("storage", { key: prefix + "order-1" }));
  expect(container).toBeEmptyDOMElement();
});

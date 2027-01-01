import { fireEvent, render, screen } from "@testing-library/react";
import MarketplacePage from "../marketplace";
import { ProductContext } from "@/utils/context/context";
import type { NostrEvent } from "@/utils/types/types";

jest.mock("@heroui/react", () => ({
  ...jest.requireActual("@heroui/react"),
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
}));
jest.mock("next/router", () => {
  const router = {
    push: jest.fn(),
    replace: jest.fn(),
    query: {},
    pathname: "/marketplace",
    asPath: "/marketplace",
  };
  return { __esModule: true, useRouter: () => router };
});

const mockProductCard = jest.fn();
jest.mock(
  "../../utility-components/product-card",
  () =>
    function MockProductCard({
      productData,
    }: {
      productData: { title: string };
    }) {
      mockProductCard();
      return <div>{productData.title}</div>;
    }
);
jest.mock("../../display-product-modal", () => () => null);
jest.mock("../../sign-in/SignInModal", () => () => null);

const listing: NostrEvent = {
  id: "listing-1",
  pubkey: "a".repeat(64),
  created_at: 1,
  kind: 30402,
  content: "A mug",
  sig: "sig",
  tags: [
    ["d", "mug"],
    ["title", "Mug"],
    ["price", "10", "USD"],
    ["image", "https://example.com/mug.png"],
  ],
};

const productContext = {
  productEvents: [listing],
  isLoading: false,
  addNewlyCreatedProductEvent: jest.fn(),
  removeDeletedProductEvent: jest.fn(),
};

it("does not re-render the product grid while typing in the search bar", async () => {
  render(
    <ProductContext.Provider value={productContext}>
      <MarketplacePage
        focusedPubkey=""
        setFocusedPubkey={jest.fn()}
        selectedSection=""
        setSelectedSection={jest.fn()}
      />
    </ProductContext.Provider>
  );
  await screen.findByText("Mug");
  mockProductCard.mockClear();

  const searchBar = screen.getByPlaceholderText(
    "Search by name, price, or seller"
  );
  fireEvent.change(searchBar, { target: { value: "m" } });

  expect(searchBar).toHaveValue("m");
  expect(mockProductCard).not.toHaveBeenCalled();
});

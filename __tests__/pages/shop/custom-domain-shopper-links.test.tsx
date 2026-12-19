import { render, screen } from "@testing-library/react";
import { useRouter } from "next/router";
import { nip19 } from "nostr-tools";
import type { NostrEvent } from "nostr-tools";
import CustomDomainPage from "@/pages/shop/_custom-domain";
import StorefrontLayout from "@/components/storefront/storefront-layout";
import { ProductContext } from "@/utils/context/context";
import type { ShopProfile, StorefrontConfig } from "@/utils/types/types";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
jest.mock("@heroui/react", () => ({
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
  Pagination: () => null,
}));
jest.mock("@/components/sign-in/SignInModal", () => () => null);
jest.mock("@/components/utility-components/shopstr-spinner", () => () => (
  <p role="status">Loading</p>
));
jest.mock("@/components/utility-components/product-card", () => ({
  __esModule: true,
  default: ({
    productData,
    href,
  }: {
    productData: { title: string };
    href: string;
  }) => <a href={href}>{productData.title}</a>,
}));
jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => null,
}));

const mockUseRouter = jest.mocked(useRouter);
const mockPush = jest.fn();
const originalFetch = global.fetch;
const seller = "a".repeat(64);
const sellerNpub = nip19.npubEncode(seller);
const shopstr = "https://shopstr.market";

const storefront: StorefrontConfig = {
  shopSlug: "farm",
  navLinks: [
    { label: "Shop", href: "" },
    { label: "FAQ", href: "faq", isPage: true },
  ],
  pages: [
    {
      id: "faq",
      slug: "faq",
      title: "FAQ",
      sections: [{ id: "faq", type: "text", heading: "Shipping FAQ" }],
    },
  ],
  footer: {
    policies: { returnPolicy: { enabled: true, content: "# Returns" } },
  },
};

function shopConfig(
  config: StorefrontConfig = storefront
): ShopProfile["content"] {
  return {
    name: "Farm",
    about: "",
    ui: { picture: "", banner: "", theme: "", darkMode: false },
    merchants: [seller],
    storefront: config,
  };
}

const apples: NostrEvent = {
  id: "apples",
  pubkey: seller,
  kind: 30402,
  content: "Fresh apples",
  created_at: 1,
  sig: "",
  tags: [
    ["d", "apples"],
    ["title", "Apples"],
    ["price", "100", "SAT"],
  ],
};

const productContext = {
  productEvents: [apples],
  isLoading: false,
  addNewlyCreatedProductEvent: jest.fn(),
  removeDeletedProductEvent: jest.fn(),
};

function renderCustomDomain(config = storefront, path = "/") {
  mockUseRouter.mockReturnValue({
    push: mockPush,
    query: { domain: "farm.example", path },
  } as unknown as ReturnType<typeof useRouter>);
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      pubkey: seller,
      shopConfig: shopConfig(config),
      createdAt: 1,
    }),
  });
  return render(
    <ProductContext.Provider value={productContext}>
      <CustomDomainPage />
    </ProductContext.Provider>
  );
}

function hrefOf(name: string) {
  return screen.getByRole("link", { name }).getAttribute("href");
}

describe("shopper links on a custom storefront domain", () => {
  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("sends product, cart, orders and contact links to the shop on Shopstr", async () => {
    renderCustomDomain();
    await screen.findByRole("link", { name: "FAQ" });

    expect(hrefOf("Apples")).toBe(
      `${shopstr}/listing/Apples?storefront=${seller}`
    );
    expect(hrefOf("Cart")).toBe(`${shopstr}/cart?storefront=${seller}`);
    expect(hrefOf("Orders")).toBe(`${shopstr}/shop/farm/orders`);
    expect(hrefOf("Contact")).toBe(
      `${shopstr}/shop/farm/orders?pk=${sellerNpub}&isInquiry=true`
    );
    expect(hrefOf("Shopstr")).toBe(shopstr);
  });

  it("opens Shopstr links in the same tab", async () => {
    renderCustomDomain();
    await screen.findByRole("link", { name: "FAQ" });

    for (const name of ["Cart", "Orders", "Contact"]) {
      expect(screen.getByRole("link", { name })).not.toHaveAttribute("target");
    }
  });

  it("keeps the homepage, merchant pages and policies on the custom domain", async () => {
    renderCustomDomain();
    await screen.findByRole("link", { name: "FAQ" });

    expect(document.querySelector("nav a")).toHaveAttribute("href", "/");
    expect(hrefOf("FAQ")).toBe("/shop/farm/faq");
    expect(hrefOf("Return & Refund Policy")).toBe("/shop/farm/return-policy");
  });

  it("keeps the Shopstr links on a merchant page", async () => {
    renderCustomDomain(storefront, "/faq");
    await screen.findByRole("heading", { name: "Shipping FAQ" });

    expect(hrefOf("Orders")).toBe(`${shopstr}/shop/farm/orders`);
    expect(hrefOf("Cart")).toBe(`${shopstr}/cart?storefront=${seller}`);
  });

  it("handles a shop that has no slug", async () => {
    renderCustomDomain({ ...storefront, shopSlug: undefined });
    await screen.findByRole("link", { name: "FAQ" });

    expect(hrefOf("Orders")).toBe(`${shopstr}/orders`);
    expect(hrefOf("Contact")).toBe(
      `${shopstr}/orders?pk=${sellerNpub}&isInquiry=true`
    );
    expect(hrefOf("Cart")).toBe(`${shopstr}/cart?storefront=${seller}`);
    expect(hrefOf("Return & Refund Policy")).toBe("/return-policy");
  });
});

describe("shopper links on a Shopstr storefront", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("keeps links relative and uses client-side navigation for the cart", () => {
    mockUseRouter.mockReturnValue({
      push: mockPush,
      query: {},
    } as unknown as ReturnType<typeof useRouter>);
    render(
      <ProductContext.Provider value={productContext}>
        <StorefrontLayout
          shopPubkey={seller}
          initialSlug="farm"
          initialShopConfig={shopConfig()}
        />
      </ProductContext.Provider>
    );

    expect(hrefOf("Apples")).toBe("/listing/Apples");
    expect(hrefOf("Orders")).toBe("/shop/farm/orders");
    expect(hrefOf("Contact")).toBe(
      `/shop/farm/orders?pk=${sellerNpub}&isInquiry=true`
    );
    expect(hrefOf("Return & Refund Policy")).toBe("/shop/farm/return-policy");
    expect(hrefOf("Shopstr")).toBe("/");

    screen.getByRole("button", { name: "Cart" }).click();
    expect(mockPush).toHaveBeenCalledWith("/cart");
  });
});

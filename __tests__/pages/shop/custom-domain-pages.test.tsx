import { fireEvent, render, screen } from "@testing-library/react";
import { useRouter } from "next/router";
import type { ComponentProps } from "react";
import CustomDomainPage from "@/pages/shop/_custom-domain";
import { ShopMapContext } from "@/utils/context/context";
import { sanitizeStorefrontConfigLinks } from "@/utils/storefront-links";
import type { ShopProfile, StorefrontConfig } from "@/utils/types/types";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
jest.mock("next/link", () => {
  const Link =
    jest.requireActual<typeof import("next/link")>("next/link").default;
  return (props: ComponentProps<typeof Link>) => (
    <Link
      {...props}
      onClick={(event) => {
        event.preventDefault();
        mockSetRoute(event.currentTarget.pathname);
      }}
    />
  );
});
jest.mock("@heroui/react", () => ({
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
}));
jest.mock("@/components/sign-in/SignInModal", () => () => null);
jest.mock("@/components/utility-components/shopstr-spinner", () => () => (
  <p role="status">Loading</p>
));
jest.mock("@/components/storefront/storefront-orders", () => () => (
  <p>Orders dashboard</p>
));
jest.mock("@/components/storefront/storefront-wallet", () => () => null);
jest.mock("@/components/storefront/storefront-my-listings", () => () => null);
jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => null,
}));

const mockUseRouter = jest.mocked(useRouter);
const originalFetch = global.fetch;
const seller = "a".repeat(64);
const storefront: StorefrontConfig = {
  shopSlug: "farm",
  sections: [{ id: "home", type: "text", heading: "Farm homepage" }],
  pages: [
    {
      id: "faq",
      slug: "faq",
      title: "FAQ",
      sections: [{ id: "shipping", type: "text", heading: "Shipping FAQ" }],
    },
  ],
  footer: {
    policies: {
      returnPolicy: { enabled: true, content: "# Farm returns" },
      privacyPolicy: { enabled: false, content: "# Farm privacy" },
    },
  },
};
const shopConfig: ShopProfile["content"] = {
  name: "Farm",
  about: "",
  ui: { picture: "", banner: "", theme: "", darkMode: false },
  merchants: [seller],
  storefront,
};
const loadingShopContext = {
  isLoading: true,
  shopData: new Map<string, ShopProfile>(),
  updateShopData: jest.fn(),
};

function mockSetRoute(path: string) {
  mockUseRouter.mockReturnValue({
    ...mockUseRouter(),
    query: { domain: "farm.example", path },
  });
}

function mockLookup(config: ShopProfile["content"] | null = shopConfig) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ pubkey: seller, shopConfig: config, createdAt: 1 }),
  });
}

describe("public pages on a custom storefront domain", () => {
  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("opens the policy linked from the homepage footer", async () => {
    mockLookup();
    mockSetRoute("/");
    const view = render(<CustomDomainPage />);
    expect(
      await screen.findByRole("heading", { name: "Farm homepage" })
    ).toBeInTheDocument();

    const link = screen.getByRole("link", { name: "Return & Refund Policy" });
    expect(link).toHaveAttribute("href", "/shop/farm/return-policy");
    fireEvent.click(link);
    view.rerender(<CustomDomainPage />);

    expect(
      await screen.findByRole("heading", { name: "Farm returns" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Farm homepage")).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("opens a short policy URL directly", async () => {
    mockLookup();
    mockSetRoute("/return-policy");
    render(<CustomDomainPage />);

    expect(
      await screen.findByRole("heading", { name: "Farm returns" })
    ).toBeInTheDocument();
  });

  it("opens a custom page even if the homepage has no custom sections", async () => {
    mockLookup({ ...shopConfig, storefront: { ...storefront, sections: [] } });
    mockSetRoute("/faq");
    render(<CustomDomainPage />);

    expect(
      await screen.findByRole("heading", { name: "Shipping FAQ" })
    ).toBeInTheDocument();
  });

  it("opens a custom page from a saved page link in the storefront navigation", async () => {
    mockLookup({
      ...shopConfig,
      storefront: sanitizeStorefrontConfigLinks({
        ...storefront,
        navLinks: [{ label: "FAQ", href: "faq", isPage: true }],
      }),
    });
    mockSetRoute("/");
    const view = render(<CustomDomainPage />);

    const link = await screen.findByRole("link", { name: "FAQ" });
    expect(link).toHaveAttribute("href", "/shop/farm/faq");
    fireEvent.click(link);
    view.rerender(<CustomDomainPage />);

    expect(
      await screen.findByRole("heading", { name: "Shipping FAQ" })
    ).toBeInTheDocument();
  });

  it.each(["/missing", "/privacy-policy", "/shop/other/faq", "/orders"])(
    "shows a missing page for %s",
    async (path) => {
      mockLookup();
      mockSetRoute(path);
      render(<CustomDomainPage />);

      expect(
        await screen.findByRole("heading", { name: "Page Not Found" })
      ).toBeInTheDocument();
      expect(screen.queryByText("Farm homepage")).not.toBeInTheDocument();
      expect(screen.queryByText("Orders dashboard")).not.toBeInTheDocument();
    }
  );

  it("waits for relay data when the lookup has no cached profile", async () => {
    mockLookup(null);
    mockSetRoute("/shop/farm/faq");
    const view = render(
      <ShopMapContext.Provider value={loadingShopContext}>
        <CustomDomainPage />
      </ShopMapContext.Provider>
    );
    await screen.findByRole("link", { name: "Shopstr" });
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(screen.queryByText("Page Not Found")).not.toBeInTheDocument();

    view.rerender(
      <ShopMapContext.Provider
        value={{
          ...loadingShopContext,
          isLoading: false,
          shopData: new Map([
            [seller, { content: shopConfig, pubkey: seller, created_at: 2 }],
          ]),
        }}
      >
        <CustomDomainPage />
      </ShopMapContext.Provider>
    );

    expect(
      await screen.findByRole("heading", { name: "Shipping FAQ" })
    ).toBeInTheDocument();
  });
});

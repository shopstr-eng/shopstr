import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { nip19 } from "nostr-tools";
import TopNav from "@/components/nav-top";
import { ChatsContext, ShopMapContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import type { ShopProfile } from "@/utils/types/types";

let mockRouter = {
  pathname: "/marketplace/[[...npub]]",
  asPath: "/marketplace/barattolo",
  push: jest.fn(),
};

jest.mock("next/router", () => ({
  useRouter: () => mockRouter,
}));

jest.mock("@/components/hooks/use-navigation", () => () => ({
  isHomeActive: true,
  isProfileActive: false,
  isCommunitiesActive: false,
  isMessagesActive: false,
  isWalletActive: false,
  isMyListingsActive: false,
  isCartActive: false,
}));

jest.mock("@/utils/messages/utils", () => ({
  countNumberOfUnreadMessagesFromChatsContext: jest.fn().mockResolvedValue(0),
}));

jest.mock("@/components/sign-in/SignInModal", () => () => null);

jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => <div data-testid="profile-dropdown" />,
}));

jest.mock("@heroui/react", () => ({
  Button: ({ children, onClick, className }: any) => (
    <button onClick={onClick} className={className}>
      {children}
    </button>
  ),
  Image: ({ alt, src, className }: any) => (
    <img alt={alt} src={src} className={className} />
  ),
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
}));

const SELLER_PUBKEY = "a".repeat(64);
const SELLER_NPUB = nip19.npubEncode(SELLER_PUBKEY);

function renderTopNav({
  focusedPubkey = "",
  pathname = "/marketplace/[[...npub]]",
  asPath = "/marketplace/barattolo",
  shopEntries = [],
}: {
  focusedPubkey?: string;
  pathname?: string;
  asPath?: string;
  shopEntries?: [string, ShopProfile][];
}) {
  mockRouter = { pathname, asPath, push: jest.fn() };

  return render(
    <SignerContext.Provider
      value={{ isLoggedIn: false, pubkey: undefined } as any}
    >
      <ChatsContext.Provider value={{ chatsMap: new Map() } as any}>
        <ShopMapContext.Provider
          value={{ shopData: new Map(shopEntries) } as any}
        >
          <TopNav
            focusedPubkey={focusedPubkey}
            setFocusedPubkey={jest.fn()}
            setSelectedSection={jest.fn()}
          />
        </ShopMapContext.Provider>
      </ChatsContext.Provider>
    </SignerContext.Provider>
  );
}

const barattoloShop: ShopProfile = {
  pubkey: SELLER_PUBKEY,
  created_at: 1,
  content: {
    name: "barattolo",
    about: "Vintage shop",
    ui: {
      picture: "https://example.com/barattolo-logo.png",
      banner: "",
      theme: "",
      darkMode: false,
    },
    merchants: [SELLER_PUBKEY],
    freeShippingThreshold: 0,
    freeShippingCurrency: "USD",
  },
  event: {} as any,
};

describe("TopNav shop branding on shop routes", () => {
  it("shows seller shop logo and name when focusedPubkey resolves on a slug URL", () => {
    renderTopNav({
      focusedPubkey: SELLER_PUBKEY,
      pathname: "/marketplace/[[...npub]]",
      asPath: "/marketplace/barattolo",
      shopEntries: [[SELLER_PUBKEY, barattoloShop]],
    });

    expect(screen.getByText("barattolo")).toBeInTheDocument();
    expect(screen.getByAltText("barattolo logo")).toHaveAttribute(
      "src",
      "https://example.com/barattolo-logo.png"
    );
  });

  it("decodes npub1 from router.asPath when focusedPubkey is not yet set", () => {
    renderTopNav({
      focusedPubkey: "",
      pathname: "/marketplace/[[...npub]]",
      asPath: `/marketplace/${SELLER_NPUB}`,
      shopEntries: [[SELLER_PUBKEY, barattoloShop]],
    });

    expect(screen.getByText("barattolo")).toBeInTheDocument();
    expect(screen.getByAltText("barattolo logo")).toHaveAttribute(
      "src",
      "https://example.com/barattolo-logo.png"
    );
  });

  it("reverts to default Shopstr branding off marketplace routes even if focusedPubkey is non-empty", () => {
    renderTopNav({
      focusedPubkey: SELLER_PUBKEY,
      pathname: "/orders",
      asPath: "/orders",
      shopEntries: [[SELLER_PUBKEY, barattoloShop]],
    });

    expect(screen.getByText("Shopstr")).toBeInTheDocument();
    expect(screen.getByAltText("Shopstr logo")).toHaveAttribute(
      "src",
      "/shopstr-2000x2000.png"
    );
  });
  it("allows long shop names to shrink and truncate without pushing mobile controls off-screen", () => {
    const longName =
      "Very Long Artisan Bitcoin Shop Name Exceeding Fifty Chars";
    const longNameShop: ShopProfile = {
      ...barattoloShop,
      content: {
        ...barattoloShop.content,
        name: longName,
      },
    };

    const { container } = renderTopNav({
      focusedPubkey: SELLER_PUBKEY,
      pathname: "/marketplace/[[...npub]]",
      asPath: "/marketplace/long-shop",
      shopEntries: [[SELLER_PUBKEY, longNameShop]],
    });

    const title = screen.getByText(longName);
    expect(title).toHaveClass("min-w-0", "truncate");
    expect(screen.getByAltText(`${longName} logo`)).toHaveClass("shrink-0");
    expect(title.closest("div.min-w-0")).toBeInTheDocument();
    expect(container.querySelector("div.ml-auto.shrink-0")).toBeInTheDocument();
  });

  it("ignores non-string name and picture fields from malformed shop JSON", () => {
    const malformedShop = {
      ...barattoloShop,
      content: {
        ...barattoloShop.content,
        name: { nested: "object" },
        ui: {
          ...barattoloShop.content.ui,
          picture: { url: "https://example.com/bad.png" },
        },
      },
    } as unknown as ShopProfile;

    renderTopNav({
      focusedPubkey: SELLER_PUBKEY,
      pathname: "/marketplace/[[...npub]]",
      asPath: "/marketplace/malformed",
      shopEntries: [[SELLER_PUBKEY, malformedShop]],
    });

    expect(screen.getByText("Shopstr")).toBeInTheDocument();
    expect(screen.getByAltText("Shopstr logo")).toHaveAttribute(
      "src",
      "/shopstr-2000x2000.png"
    );
  });
});

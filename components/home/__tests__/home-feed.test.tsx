import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

import HomeFeed from "../home-feed";
import { ShopContextInterface, ShopMapContext } from "@/utils/context/context";
import { ShopProfile } from "@/utils/types/types";

jest.mock("../marketplace", () => {
  return ({ focusedPubkey }: { focusedPubkey: string }) => (
    <div data-testid="mock-marketplace">Marketplace for: {focusedPubkey}</div>
  );
});

jest.mock("next/router", () => ({
  useRouter: () => ({
    pathname: "/",
  }),
}));

jest.mock("@braintree/sanitize-url", () => ({
  sanitizeUrl: (url: string) => url,
}));

const createMockContextValue = (
  shopData: Map<string, ShopProfile>
): ShopContextInterface => ({
  shopData,
  isLoading: false,
  updateShopData: jest.fn(),
});

describe("HomeFeed Component", () => {
  const mockSetFocusedPubkey = jest.fn();
  const mockSetSelectedSection = jest.fn();

  afterEach(() => {
    jest.clearAllMocks();
  });

  const mockShopProfile: ShopProfile = {
    pubkey: "valid-pubkey",
    content: {
      name: "Test Shop",
      about: "",
      ui: {
        banner: "https://example.com/banner.jpg",
        picture: "https://example.com/logo.png",
        theme: "",
        darkMode: false,
      },
      merchants: [],
    },
    created_at: 0,
  };

  it("should render MarketplacePage without a banner when focusedPubkey is empty", () => {
    const mockContextValue = createMockContextValue(new Map());

    render(
      <ShopMapContext.Provider value={mockContextValue}>
        <HomeFeed
          focusedPubkey=""
          setFocusedPubkey={mockSetFocusedPubkey}
          selectedSection="all"
          setSelectedSection={mockSetSelectedSection}
        />
      </ShopMapContext.Provider>
    );

    // Check that MarketplacePage is rendered
    expect(screen.getByTestId("mock-marketplace")).toBeInTheDocument();
    expect(screen.getByText("Marketplace for:")).toBeInTheDocument();

    // Check that the shop banner is not rendered
    expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();
  });

  it("should render the banner when a valid focusedPubkey is provided and data exists in context", async () => {
    const pubkey = "valid-pubkey";
    const shopData = new Map<string, ShopProfile>();
    shopData.set(pubkey, mockShopProfile);
    const mockContextValue = createMockContextValue(shopData);

    render(
      <ShopMapContext.Provider value={mockContextValue}>
        <HomeFeed
          focusedPubkey={pubkey}
          setFocusedPubkey={mockSetFocusedPubkey}
          selectedSection="all"
          setSelectedSection={mockSetSelectedSection}
        />
      </ShopMapContext.Provider>
    );

    // The banner should appear after the useEffect hook runs
    await waitFor(() => {
      const bannerImage = screen.getByAltText("Shop Banner");
      expect(bannerImage).toBeInTheDocument();
      expect(bannerImage).toHaveAttribute(
        "src",
        mockShopProfile.content.ui.banner
      );
    });

    // MarketplacePage should be rendered with the correct pubkey
    expect(screen.getByTestId("mock-marketplace")).toBeInTheDocument();
    expect(screen.getByText(`Marketplace for: ${pubkey}`)).toBeInTheDocument();
  });

  it("should not render the banner if focusedPubkey is provided but not found in context", () => {
    const pubkey = "invalid-pubkey";
    const mockContextValue = createMockContextValue(new Map()); // Empty map

    render(
      <ShopMapContext.Provider value={mockContextValue}>
        <HomeFeed
          focusedPubkey={pubkey}
          setFocusedPubkey={mockSetFocusedPubkey}
          selectedSection="all"
          setSelectedSection={mockSetSelectedSection}
        />
      </ShopMapContext.Provider>
    );

    // The banner should not be rendered
    expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();

    // MarketplacePage should still be rendered
    expect(screen.getByTestId("mock-marketplace")).toBeInTheDocument();
    expect(screen.getByText(`Marketplace for: ${pubkey}`)).toBeInTheDocument();
  });

  it("should hide the banner when the banner image fails to load and reset on pubkey change", async () => {
    const pubkey1 = "valid-pubkey";
    const pubkey2 = "second-pubkey";
    const secondProfile: ShopProfile = {
      ...mockShopProfile,
      pubkey: pubkey2,
      content: {
        ...mockShopProfile.content,
        ui: {
          ...mockShopProfile.content.ui,
          banner: "https://example.com/banner-2.jpg",
        },
      },
    };
    const shopData = new Map<string, ShopProfile>([
      [pubkey1, mockShopProfile],
      [pubkey2, secondProfile],
    ]);
    const mockContextValue = createMockContextValue(shopData);

    const { rerender } = render(
      <ShopMapContext.Provider value={mockContextValue}>
        <HomeFeed
          focusedPubkey={pubkey1}
          setFocusedPubkey={mockSetFocusedPubkey}
          selectedSection="all"
          setSelectedSection={mockSetSelectedSection}
        />
      </ShopMapContext.Provider>
    );

    const bannerImage = await screen.findByAltText("Shop Banner");
    fireEvent.error(bannerImage);

    await waitFor(() => {
      expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();
    });

    rerender(
      <ShopMapContext.Provider value={mockContextValue}>
        <HomeFeed
          focusedPubkey={pubkey2}
          setFocusedPubkey={mockSetFocusedPubkey}
          selectedSection="all"
          setSelectedSection={mockSetSelectedSection}
        />
      </ShopMapContext.Provider>
    );

    await waitFor(() => {
      const nextBanner = screen.getByAltText("Shop Banner");
      expect(nextBanner).toBeInTheDocument();
      expect(nextBanner).toHaveAttribute(
        "src",
        "https://example.com/banner-2.jpg"
      );
    });
  });
});

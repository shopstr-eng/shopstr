import { act, render, screen, fireEvent, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { ComponentProps } from "react";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { ShopMapContext } from "@/utils/context/context";
import { ShopProfile } from "@/utils/types/types";

jest.mock("next/router", () => ({
  __esModule: true,
  default: {
    push: jest.fn(),
  },
}));

import router from "next/router";
const mockRouterPush = router.push as jest.Mock;

const mockOnOpen = jest.fn();
jest.mock("@heroui/react", () => ({
  ...jest.requireActual("@heroui/react"),
  useDisclosure: () => ({
    isOpen: false,
    onOpen: mockOnOpen,
    onClose: jest.fn(),
  }),
}));

jest.mock(
  "../../display-products",
  () =>
    function MockDisplayProducts({
      selectedSearch,
      statusFilter,
      onClearFilters,
    }: {
      selectedSearch?: string;
      statusFilter?: string;
      onClearFilters?: () => void;
    }) {
      return (
        <div
          data-testid="display-products-mock"
          data-search={selectedSearch}
          data-status-filter={statusFilter}
        >
          {onClearFilters && (
            <button type="button" onClick={onClearFilters}>
              Trigger clear
            </button>
          )}
        </div>
      );
    }
);
jest.mock(
  "../../sign-in/SignInModal",
  () =>
    function MockSignInModal() {
      return <div data-testid="signin-modal-mock" />;
    }
);
jest.mock(
  "../../home/side-shop-nav",
  () =>
    function MockSideShopNav() {
      return <div data-testid="side-shop-nav-mock" />;
    }
);
jest.mock("@braintree/sanitize-url", () => ({
  sanitizeUrl: (url: string) => url,
}));
jest.mock("@heroicons/react/24/outline", () => ({
  Bars3Icon: () => <div data-testid="bars3-icon-mock">Open Menu</div>,
  MagnifyingGlassIcon: () => <div data-testid="search-icon-mock" />,
}));

import MyListingsPage from "../my-listings";

const loggedInUser = { pubkey: "user-pubkey-123" };
const loggedOutUser = { pubkey: undefined };
const shopProfile: ShopProfile = {
  pubkey: loggedInUser.pubkey,
  content: {
    name: "Test Shop",
    about: "This is the test shop about section.",
    ui: {
      picture: "",
      banner: "http://example.com/banner.jpg",
      theme: "",
      darkMode: false,
    },
    merchants: [],
  },
  created_at: 0,
};
const mockShopDataContextWithProfile = {
  shopData: new Map([[loggedInUser.pubkey, shopProfile]]),
  isLoading: false,
  updateShopData: jest.fn(),
};
const mockShopDataContextEmpty = {
  shopData: new Map(),
  isLoading: false,
  updateShopData: jest.fn(),
};

type SignerContextValue = ComponentProps<
  typeof SignerContext.Provider
>["value"];
type ShopContextValue = ComponentProps<typeof ShopMapContext.Provider>["value"];

const renderComponent = (
  signerContextValue: SignerContextValue,
  shopContextValue: ShopContextValue
) => {
  return render(
    <SignerContext.Provider value={signerContextValue}>
      <ShopMapContext.Provider value={shopContextValue}>
        <MyListingsPage />
      </ShopMapContext.Provider>
    </SignerContext.Provider>
  );
};

describe("MyListingsPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("When user is logged out", () => {
    beforeEach(() => {
      renderComponent(loggedOutUser, mockShopDataContextEmpty);
    });

    test("does not render user-specific content", () => {
      expect(
        screen.queryByTestId("display-products-mock")
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("side-shop-nav-mock")
      ).not.toBeInTheDocument();
      expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();
    });

    test('opens sign-in modal when trying to "Add Listing"', () => {
      fireEvent.click(screen.getAllByText("Add Listing")[0]!);
      expect(mockOnOpen).toHaveBeenCalledTimes(1);
      expect(mockRouterPush).not.toHaveBeenCalled();
    });

    test('opens sign-in modal when trying to "Edit Shop"', () => {
      fireEvent.click(screen.getAllByText("Edit Shop")[0]!);
      expect(mockOnOpen).toHaveBeenCalledTimes(1);
      expect(mockRouterPush).not.toHaveBeenCalled();
    });

    test('opens sign-in modal when trying to view "Orders"', () => {
      const desktopOrdersButton = screen.getAllByRole("button", {
        name: "Orders",
      })[0]!;
      fireEvent.click(desktopOrdersButton);
      expect(mockOnOpen).toHaveBeenCalledTimes(1);
      expect(mockRouterPush).not.toHaveBeenCalled();
    });
  });

  describe("When user is logged in", () => {
    describe("and has a shop profile", () => {
      beforeEach(() => {
        renderComponent(loggedInUser, mockShopDataContextWithProfile);
      });

      test("fetches and displays shop banner and about info", () => {
        expect(screen.getByAltText("Shop Banner")).toBeInTheDocument();
        expect(screen.getByAltText("Shop Banner")).toHaveAttribute(
          "src",
          shopProfile.content.ui.banner
        );

        fireEvent.click(screen.getAllByRole("button", { name: "About" })[0]!);
        expect(
          screen.getByRole("heading", { name: /about/i, level: 2 })
        ).toBeInTheDocument();
        expect(screen.getByText(shopProfile.content.about)).toBeInTheDocument();
      });

      test("renders Listings section by default", () => {
        expect(screen.getByTestId("display-products-mock")).toBeInTheDocument();
        expect(screen.getByTestId("side-shop-nav-mock")).toBeInTheDocument();
      });

      test("updates the About section when the shop profile changes but the banner stays the same", () => {
        const sharedBanner = "http://example.com/banner.jpg";
        const initialShopContext = {
          ...mockShopDataContextWithProfile,
          shopData: new Map([
            [
              loggedInUser.pubkey,
              {
                ...shopProfile,
                content: {
                  ...shopProfile.content,
                  about: "Initial about text",
                  ui: {
                    ...shopProfile.content.ui,
                    banner: sharedBanner,
                  },
                },
              },
            ],
          ]),
        };

        const { container, rerender } = renderComponent(
          loggedInUser,
          initialShopContext
        );
        const currentView = within(container);

        fireEvent.click(
          currentView.getAllByRole("button", { name: "About" })[0]!
        );
        expect(currentView.getByText("Initial about text")).toBeInTheDocument();

        const updatedShopContext = {
          ...initialShopContext,
          shopData: new Map([
            [
              loggedInUser.pubkey,
              {
                ...shopProfile,
                content: {
                  ...shopProfile.content,
                  about: "Updated about text",
                  ui: {
                    ...shopProfile.content.ui,
                    banner: sharedBanner,
                  },
                },
              },
            ],
          ]),
        };

        rerender(
          <SignerContext.Provider value={loggedInUser}>
            <ShopMapContext.Provider value={updatedShopContext}>
              <MyListingsPage />
            </ShopMapContext.Provider>
          </SignerContext.Provider>
        );

        expect(currentView.getByText("Updated about text")).toBeInTheDocument();
        expect(
          currentView.queryByText("Initial about text")
        ).not.toBeInTheDocument();
      });
    });

    describe("and has a shop profile saved without ui settings", () => {
      test("shows the about info without a banner", () => {
        const shopContextWithoutUi = {
          ...mockShopDataContextWithProfile,
          shopData: new Map([
            [
              loggedInUser.pubkey,
              {
                ...shopProfile,
                content: {
                  name: shopProfile.content.name,
                  about: shopProfile.content.about,
                  merchants: [],
                },
              } as unknown as ShopProfile,
            ],
          ]),
        };
        renderComponent(loggedInUser, shopContextWithoutUi);

        expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();
        fireEvent.click(screen.getAllByRole("button", { name: "About" })[0]!);
        expect(screen.getByText(shopProfile.content.about)).toBeInTheDocument();
      });
    });

    describe("and has no shop profile", () => {
      beforeEach(() => {
        renderComponent(loggedInUser, mockShopDataContextEmpty);
      });

      test("does not display shop banner", () => {
        expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();
      });

      test('shows "Nothing here" message in About section', () => {
        fireEvent.click(screen.getAllByRole("button", { name: "About" })[0]!);
        expect(screen.getByText("Nothing here . . . yet!")).toBeInTheDocument();
        expect(
          screen.getByText("Set up your shop in settings!")
        ).toBeInTheDocument();
      });

      test("clears stale shop banner when shop data is removed after render", () => {
        const { rerender } = renderComponent(
          loggedInUser,
          mockShopDataContextWithProfile
        );

        expect(screen.getByAltText("Shop Banner")).toBeInTheDocument();

        rerender(
          <SignerContext.Provider value={loggedInUser}>
            <ShopMapContext.Provider value={mockShopDataContextEmpty}>
              <MyListingsPage />
            </ShopMapContext.Provider>
          </SignerContext.Provider>
        );

        expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();
      });
    });

    test("navigates correctly when clicking action buttons", () => {
      renderComponent(loggedInUser, mockShopDataContextEmpty);

      fireEvent.click(screen.getAllByText("Add Listing")[0]!);
      expect(mockRouterPush).toHaveBeenCalledWith("?addNewListing");

      fireEvent.click(screen.getAllByText("Edit Shop")[0]!);
      expect(mockRouterPush).toHaveBeenCalledWith("/settings/shop-profile");

      fireEvent.click(screen.getAllByRole("button", { name: "Orders" })[0]!);
      expect(mockRouterPush).toHaveBeenCalledWith("/my-listings/orders");
    });
  });

  describe("Navigation and UI", () => {
    beforeEach(() => {
      renderComponent(loggedInUser, mockShopDataContextWithProfile);
    });

    test("switches between Listings and About sections", () => {
      expect(screen.getByTestId("display-products-mock")).toBeInTheDocument();
      expect(
        screen.queryByText(shopProfile.content.about)
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getAllByRole("button", { name: "About" })[0]!);
      expect(
        screen.queryByTestId("display-products-mock")
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: /about/i, level: 2 })
      ).toBeInTheDocument();
      expect(screen.getByText(shopProfile.content.about)).toBeInTheDocument();

      fireEvent.click(screen.getAllByRole("button", { name: "Listings" })[0]!);
      expect(screen.getByTestId("display-products-mock")).toBeInTheDocument();
      expect(
        screen.queryByText(shopProfile.content.about)
      ).not.toBeInTheDocument();
    });

    test("mobile menu opens and closes on click", () => {
      const menuButton = screen
        .getAllByTestId("bars3-icon-mock")[0]!
        .closest("button");
      expect(menuButton).toBeInTheDocument();

      expect(
        screen.queryByText("Listings", { selector: ".absolute button" })
      ).toBeNull();

      fireEvent.click(menuButton!);
      expect(
        screen.getByText("Listings", { selector: ".absolute button" })
      ).toBeInTheDocument();
      expect(
        screen.getByText("About", { selector: ".absolute button" })
      ).toBeInTheDocument();

      fireEvent.click(menuButton!);
      expect(
        screen.queryByText("Listings", { selector: ".absolute button" })
      ).toBeNull();
    });

    test("mobile menu closes on outside click", () => {
      const menuButton = screen
        .getAllByTestId("bars3-icon-mock")[0]!
        .closest("button");
      fireEvent.click(menuButton!);
      expect(
        screen.getByText("Listings", { selector: ".absolute button" })
      ).toBeInTheDocument();

      fireEvent.mouseDown(document.body);
      expect(
        screen.queryByText("Listings", { selector: ".absolute button" })
      ).toBeNull();
    });

    test("debounces search input and wires status chips and clear callback to DisplayProducts", () => {
      jest.useFakeTimers();
      try {
        expect(
          screen.getByRole("button", { name: "All (0)" })
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: "Active (0)" })
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: "Sold (0)" })
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: "Hidden (0)" })
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: "Outdated (0)" })
        ).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText("Search my listings"), {
          target: { value: "miner" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Sold (0)" }));

        const mockDisplay = screen.getByTestId("display-products-mock");
        // Not passed before debounce delay
        expect(mockDisplay).toHaveAttribute("data-search", "");
        expect(mockDisplay).toHaveAttribute("data-status-filter", "sold");

        act(() => {
          jest.advanceTimersByTime(500);
        });
        expect(mockDisplay).toHaveAttribute("data-search", "miner");

        fireEvent.click(screen.getByRole("button", { name: "Trigger clear" }));
        act(() => {
          jest.advanceTimersByTime(500);
        });
        expect(mockDisplay).toHaveAttribute("data-search", "");
        expect(mockDisplay).toHaveAttribute("data-status-filter", "all");
      } finally {
        jest.useRealTimers();
      }
    });
  });
});

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import TopNav from "../nav-top";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { ChatsContext, ShopMapContext } from "@/utils/context/context";

const mockPush = jest.fn();
const mockOnOpen = jest.fn();
const mockOnClose = jest.fn();
let mockDisclosureOpen = false;

jest.mock("next/router", () => ({
  useRouter: () => ({
    pathname: "/marketplace",
    asPath: "/marketplace",
    push: mockPush,
  }),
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

jest.mock("@heroui/react", () => ({
  ...jest.requireActual("@heroui/react"),
  useDisclosure: () => ({
    isOpen: mockDisclosureOpen,
    onOpen: () => {
      mockDisclosureOpen = true;
      mockOnOpen();
    },
    onClose: () => {
      mockDisclosureOpen = false;
      mockOnClose();
    },
  }),
  Image: ({ alt, src }: { alt?: string; src?: string }) => (
    <img alt={alt} src={src} />
  ),
}));

jest.mock("@heroicons/react/24/outline", () => ({
  Bars4Icon: (props: React.SVGProps<SVGSVGElement>) => (
    <svg data-testid="bars4-icon" {...props} />
  ),
}));

jest.mock("@/utils/messages/utils", () => ({
  countNumberOfUnreadMessagesFromChatsContext: jest.fn().mockResolvedValue(0),
}));

jest.mock("@/utils/hooks/useLocalStorageSubscription", () => ({
  useLocalStorageSubscription: jest.fn().mockReturnValue(0),
}));

jest.mock("../sign-in/SignInModal", () => {
  return function MockSignInModal({ isOpen }: { isOpen: boolean }) {
    return <div data-testid="signin-modal" data-open={String(isOpen)} />;
  };
});

jest.mock("../utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => <div data-testid="profile-dropdown" />,
}));

function renderTopNav(isLoggedIn = false) {
  return render(
    <div>
      <TopNav setFocusedPubkey={jest.fn()} setSelectedSection={jest.fn()} />
      <div data-testid="outside-content">Outside Page Content</div>
    </div>,
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <SignerContext.Provider
          value={{
            isLoggedIn,
            pubkey: isLoggedIn ? "user-pubkey" : undefined,
          }}
        >
          <ChatsContext.Provider
            value={{
              chatsMap: new Map(),
              isLoading: false,
              addNewlyCreatedMessageEvent: jest.fn(),
              markAllMessagesAsRead: jest.fn(),
              newOrderIds: new Set(),
            }}
          >
            <ShopMapContext.Provider
              value={{
                shopData: new Map(),
                isLoading: false,
                updateShopData: jest.fn(),
              }}
            >
              {children}
            </ShopMapContext.Provider>
          </ChatsContext.Provider>
        </SignerContext.Provider>
      ),
    }
  );
}

describe("TopNav mobile menu", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDisclosureOpen = false;
  });

  it("exposes accessible toggle attributes and opens/closes on click", async () => {
    renderTopNav(false);

    const toggleButton = screen.getByRole("button", {
      name: "Toggle navigation menu",
    });
    expect(toggleButton).toHaveAttribute("aria-expanded", "false");
    expect(toggleButton).toHaveAttribute("aria-controls", "mobile-nav-menu");
    expect(
      screen.queryByRole("navigation", { name: "Mobile navigation" })
    ).not.toBeInTheDocument();

    fireEvent.click(toggleButton);

    expect(toggleButton).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("navigation", { name: "Mobile navigation" })
    ).toBeInTheDocument();

    fireEvent.click(toggleButton);

    await waitFor(() =>
      expect(
        screen.queryByRole("navigation", { name: "Mobile navigation" })
      ).not.toBeInTheDocument()
    );
    expect(toggleButton).toHaveAttribute("aria-expanded", "false");
  });

  it("closes the mobile menu when clicking outside", () => {
    renderTopNav(false);

    const toggleButton = screen.getByRole("button", {
      name: "Toggle navigation menu",
    });
    fireEvent.click(toggleButton);
    expect(
      screen.getByRole("navigation", { name: "Mobile navigation" })
    ).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByTestId("outside-content"));

    expect(
      screen.queryByRole("navigation", { name: "Mobile navigation" })
    ).not.toBeInTheDocument();
    expect(toggleButton).toHaveAttribute("aria-expanded", "false");
  });

  it("closes the mobile menu when pressing Escape", () => {
    renderTopNav(false);

    const toggleButton = screen.getByRole("button", {
      name: "Toggle navigation menu",
    });
    fireEvent.click(toggleButton);
    expect(
      screen.getByRole("navigation", { name: "Mobile navigation" })
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(
      screen.queryByRole("navigation", { name: "Mobile navigation" })
    ).not.toBeInTheDocument();
    expect(toggleButton).toHaveAttribute("aria-expanded", "false");
  });

  it("closes the mobile menu when a signed-out user selects a protected route", () => {
    renderTopNav(false);

    fireEvent.click(
      screen.getByRole("button", { name: "Toggle navigation menu" })
    );
    const mobileNav = screen.getByRole("navigation", {
      name: "Mobile navigation",
    });
    const ordersButton = Array.from(mobileNav.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Orders")
    )!;

    fireEvent.click(ordersButton);

    expect(mockOnOpen).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("navigation", { name: "Mobile navigation" })
    ).not.toBeInTheDocument();
  });

  it("navigates and closes the mobile menu when a signed-in user selects a protected route", () => {
    renderTopNav(true);

    fireEvent.click(
      screen.getByRole("button", { name: "Toggle navigation menu" })
    );
    const mobileNav = screen.getByRole("navigation", {
      name: "Mobile navigation",
    });
    const ordersButton = Array.from(mobileNav.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Orders")
    )!;

    fireEvent.click(ordersButton);

    expect(mockPush).toHaveBeenCalledWith("/orders");
    expect(
      screen.queryByRole("navigation", { name: "Mobile navigation" })
    ).not.toBeInTheDocument();
  });
});

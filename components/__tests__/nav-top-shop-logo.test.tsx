import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import TopNav from "../nav-top";
import { ShopMapContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { ShopProfile } from "@/utils/types/types";

jest.mock("next/router", () => ({
  useRouter: () => ({ pathname: "/my-listings", push: jest.fn() }),
}));
jest.mock("@heroui/react", () => ({
  ...jest.requireActual("@heroui/react"),
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
}));
jest.mock("next/navigation", () => ({
  usePathname: () => "/my-listings",
}));
jest.mock("@/utils/messages/utils", () => ({
  countNumberOfUnreadMessagesFromChatsContext: jest.fn(async () => 0),
}));
jest.mock(
  "../sign-in/SignInModal",
  () =>
    function MockSignInModal() {
      return null;
    }
);
jest.mock("../utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => null,
}));

const userPubkey = "user-pubkey-123";

const renderTopNav = (shopProfile: ShopProfile) =>
  render(
    <SignerContext.Provider value={{ pubkey: userPubkey, isLoggedIn: true }}>
      <ShopMapContext.Provider
        value={{
          shopData: new Map([[userPubkey, shopProfile]]),
          isLoading: false,
          updateShopData: jest.fn(),
        }}
      >
        <TopNav setFocusedPubkey={jest.fn()} setSelectedSection={jest.fn()} />
      </ShopMapContext.Provider>
    </SignerContext.Provider>
  );

describe("TopNav shop logo on my listings", () => {
  test("shows the shop logo and name", async () => {
    renderTopNav({
      pubkey: userPubkey,
      content: {
        name: "Test Shop",
        about: "",
        ui: {
          picture: "https://shop.com/logo.png",
          banner: "",
          theme: "",
          darkMode: false,
        },
        merchants: [],
      },
      created_at: 0,
    });

    expect(await screen.findByText("Test Shop")).toBeInTheDocument();
    expect(screen.getByAltText("Shopstr logo")).toHaveAttribute(
      "src",
      "https://shop.com/logo.png"
    );
  });

  test("falls back to the Shopstr logo for a shop saved without ui settings", async () => {
    renderTopNav({
      pubkey: userPubkey,
      content: { name: "Test Shop", about: "", merchants: [] },
      created_at: 0,
    } as unknown as ShopProfile);

    expect(await screen.findByText("Test Shop")).toBeInTheDocument();
    expect(screen.getByAltText("Shopstr logo")).toHaveAttribute(
      "src",
      "/shopstr-2000x2000.png"
    );
  });
});

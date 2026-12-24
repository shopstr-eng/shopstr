import { useEffect } from "react";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import HomeFeed from "../home-feed";
import {
  ShopMapContext,
  ReviewsContext,
  FollowsContext,
  ProfileMapContext,
} from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";

jest.mock("next/router", () => ({
  __esModule: true,
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    query: {},
    pathname: "/marketplace/[[...npub]]",
    asPath: "/marketplace",
  }),
}));

// Hands the page one product of the open shop, the way the real list does.
// Listing ids come from the title, so both shops' "Mug" share the id "mug".
jest.mock(
  "../../display-products",
  () =>
    function MockDisplayProducts({
      focusedPubkey,
      onFilteredProductsChange,
    }: any) {
      useEffect(() => {
        onFilteredProductsChange([
          { id: `${focusedPubkey}-mug`, d: "mug", title: "Mug" },
        ]);
      }, [focusedPubkey]);
      return null;
    }
);
jest.mock("@heroui/react", () => ({
  ...jest.requireActual("@heroui/react"),
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
}));
jest.mock("../../sign-in/SignInModal", () => () => null);
jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => null,
}));

const SHOP = "a1".repeat(32);
const SELLER_WITHOUT_SHOP = "b2".repeat(32);
const SHOP_WITHOUT_REVIEWS = "c3".repeat(32);
const SHOP_WITHOUT_IMAGES = "d4".repeat(32);

const shopValue: any = {
  shopData: new Map<string, any>([
    [
      SHOP,
      {
        content: {
          name: "First shop",
          about: "About the first shop",
          ui: { banner: "https://example.com/first.jpg", picture: "" },
        },
      },
    ],
    [
      SHOP_WITHOUT_REVIEWS,
      {
        content: {
          name: "Second shop",
          about: "About the second shop",
          ui: { banner: "https://example.com/second.jpg", picture: "" },
        },
      },
    ],
    [SHOP_WITHOUT_IMAGES, { content: { name: "Plain", about: "Plain shop" } }],
  ]),
  isLoading: false,
  updateShopData: jest.fn(),
};

const reviewsValue: any = {
  merchantReviewsData: new Map([[SHOP, [1]]]),
  productReviewsData: new Map([
    [
      SHOP,
      new Map([
        [
          "mug",
          new Map([
            [
              "buyer",
              [
                ["comment", "Great mug"],
                ["rating", "1", "thumb"],
              ],
            ],
          ]),
        ],
      ]),
    ],
  ]),
  isLoading: false,
  updateMerchantReviewsData: jest.fn(),
  updateProductReviewsData: jest.fn(),
};

const profileValue: any = {
  profileData: new Map(),
  isLoading: false,
  updateProfileData: jest.fn(),
};

const followsValue: any = {
  directFollowList: [],
  followList: [],
  firstDegreeFollowsLength: 0,
  isLoading: false,
  addFollow: jest.fn(),
  removeFollow: jest.fn(),
};

const page = (focusedPubkey: string, selectedSection: string) => (
  <SignerContext.Provider value={{ isLoggedIn: false }}>
    <ShopMapContext.Provider value={shopValue}>
      <ProfileMapContext.Provider value={profileValue}>
        <ReviewsContext.Provider value={reviewsValue}>
          <FollowsContext.Provider value={followsValue}>
            <HomeFeed
              focusedPubkey={focusedPubkey}
              setFocusedPubkey={jest.fn()}
              selectedSection={selectedSection}
              setSelectedSection={jest.fn()}
            />
          </FollowsContext.Provider>
        </ReviewsContext.Provider>
      </ProfileMapContext.Provider>
    </ShopMapContext.Provider>
  </SignerContext.Provider>
);

describe("Moving between shops on the marketplace page", () => {
  it("drops the banner and about text when the next seller has no shop profile", () => {
    const { rerender } = render(page(SHOP, "shop"));
    expect(screen.getByAltText("Shop Banner")).toHaveAttribute(
      "src",
      "https://example.com/first.jpg"
    );
    expect(screen.getByText("About the first shop")).toBeInTheDocument();

    rerender(page("", ""));
    rerender(page(SELLER_WITHOUT_SHOP, "shop"));

    expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();
    expect(screen.queryByText("About the first shop")).not.toBeInTheDocument();

    rerender(page(SELLER_WITHOUT_SHOP, "about"));
    expect(screen.queryByText("About the first shop")).not.toBeInTheDocument();
  });

  it("does not give a shop without reviews the previous shop's reviews", () => {
    const { rerender } = render(page(SHOP, "shop"));
    rerender(page(SHOP, "reviews"));
    expect(screen.getByText("Trustworthy")).toBeInTheDocument();
    expect(screen.getByText(/Great mug/)).toBeInTheDocument();

    rerender(page("", ""));
    rerender(page(SHOP_WITHOUT_REVIEWS, "shop"));
    rerender(page(SHOP_WITHOUT_REVIEWS, "reviews"));

    expect(screen.queryByText("Trustworthy")).not.toBeInTheDocument();
    expect(screen.queryByText(/Great mug/)).not.toBeInTheDocument();
    expect(screen.getByText("No reviews . . . yet!")).toBeInTheDocument();
  });

  it("opens a shop saved without any images", () => {
    render(page(SHOP_WITHOUT_IMAGES, "about"));

    expect(screen.queryByAltText("Shop Banner")).not.toBeInTheDocument();
    expect(screen.getByText("Plain shop")).toBeInTheDocument();
  });
});

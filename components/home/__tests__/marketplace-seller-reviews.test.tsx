import { useEffect } from "react";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import MarketplacePage from "../marketplace";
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
    pathname: "/marketplace",
    asPath: "/marketplace",
  }),
}));

// Hands the page one product, the way the real list does.
jest.mock(
  "../../display-products",
  () =>
    function MockDisplayProducts({ onFilteredProductsChange }: any) {
      useEffect(() => {
        onFilteredProductsChange([{ id: "p1", d: "mug", title: "Mug" }]);
      }, []);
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
jest.mock("../side-shop-nav", () => () => null);
jest.mock("../../sign-in/SignInModal", () => () => null);
jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => null,
}));

const SELLER = "seller-pubkey";

const fractionalReview = [
  ["comment", ""],
  ["rating", "0.8", "thumb"],
  ["rating", "0.2", "quality"],
];

const reviewsValueFor = (entries: string[][]) => ({
  merchantReviewsData: new Map([[SELLER, [0.65]]]),
  productReviewsData: new Map([
    [SELLER, new Map([["mug", new Map([["buyer", entries]])]])],
  ]),
  isLoading: false,
  updateMerchantReviewsData: jest.fn(),
  updateProductReviewsData: jest.fn(),
});

const page = (
  selectedSection: string,
  entries: string[][] = fractionalReview
) => (
  <SignerContext.Provider value={{ isLoggedIn: false }}>
    <ShopMapContext.Provider
      value={{
        shopData: new Map(),
        isLoading: false,
        updateShopData: jest.fn(),
      }}
    >
      <ProfileMapContext.Provider
        value={{
          profileData: new Map(),
          isLoading: false,
          updateProfileData: jest.fn(),
        }}
      >
        <ReviewsContext.Provider value={reviewsValueFor(entries)}>
          <FollowsContext.Provider
            value={{
              directFollowList: [],
              followList: [],
              firstDegreeFollowsLength: 0,
              isLoading: false,
              addFollow: async () => ({ ok: false, reason: "unknown" }),
              removeFollow: async () => ({ ok: false, reason: "unknown" }),
            }}
          >
            <MarketplacePage
              focusedPubkey={SELLER}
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

describe("MarketplacePage seller reviews", () => {
  it("shows a fractional rating on the side it leans to", () => {
    const { rerender } = render(page("shop"));
    rerender(page("reviews"));

    expect(screen.getByText("Overall: 👍")).toBeInTheDocument();
    expect(screen.getByText("Quality: 👎")).toBeInTheDocument();
  });

  const renderReviewsTab = (entries: string[][]) => {
    const { rerender } = render(page("shop", entries));
    rerender(page("reviews", entries));
  };

  const chipTexts = () =>
    screen.queryAllByText(/: (👍|👎)$/).map((chip) => chip.textContent);

  // The old Shopstr form always sent these five categories, and an unticked
  // box became a 0 that means "not rated". The product page hides those.
  it("leaves out the unrated 0s of an old-form review, like the product page", () => {
    renderReviewsTab([
      ["comment", "Quick replies"],
      ["rating", "1", "thumb"],
      ["rating", "1", "value"],
      ["rating", "0", "quality"],
      ["rating", "0", "delivery"],
      ["rating", "1", "communication"],
    ]);

    expect(chipTexts()).toEqual([
      "Overall: 👍",
      "Value: 👍",
      "Communication: 👍",
    ]);
    expect(screen.getByText(/Quick replies/)).toBeInTheDocument();
  });

  it("still shows a 0 as a thumbs down in a review of any other shape", () => {
    renderReviewsTab([
      ["comment", ""],
      ["rating", "1", "thumb"],
      ["rating", "0", "quality"],
      ["rating", "1", "accuracy"],
    ]);

    expect(chipTexts()).toEqual([
      "Overall: 👍",
      "Quality: 👎",
      "As described: 👍",
    ]);
  });

  it("drops ratings that are not numbers and clamps the rest to 0..1", () => {
    renderReviewsTab([
      ["comment", ""],
      ["rating", "abc", "thumb"],
      ["rating", "", "quality"],
      ["rating", "5", "value"],
      ["rating", "-1", "delivery"],
    ]);

    expect(chipTexts()).toEqual(["Value: 👍", "Delivery: 👎"]);
  });

  it("shows one chip per category when a category is repeated, using the last value", () => {
    renderReviewsTab([
      ["comment", ""],
      ["rating", "0", "thumb"],
      ["rating", "1", "thumb"],
    ]);

    expect(chipTexts()).toEqual(["Overall: 👍"]);
  });
});

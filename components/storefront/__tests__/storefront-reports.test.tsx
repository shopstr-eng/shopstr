import { fireEvent, render, screen } from "@testing-library/react";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { FollowsContext, ReportsContext } from "@/utils/context/context";
import StorefrontProductGrid from "../storefront-product-grid";

jest.mock("@heroui/react", () => ({
  ...jest.requireActual("@heroui/react"),
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
}));
jest.mock("next/router", () => ({
  useRouter: () => ({ pathname: "/shop/demo" }),
}));
jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => null,
}));

function storefront(
  layout: "grid" | "list" | "featured",
  viewer = "viewer",
  reporters = ["viewer"],
  id = "print"
) {
  const product = {
    id,
    title: "Studio Print",
    pubkey: "a".repeat(64),
    createdAt: 1,
    publishedAt: "",
    summary: "",
    images: [],
    categories: [],
    location: "",
    currency: "USD",
    price: 25,
    totalCost: 25,
  };
  const reportEvents = reporters.map((pubkey, index) => ({
    id: String(index),
    pubkey,
    kind: 1984,
    created_at: 2,
    tags: [["e", id, "spam"]],
    content: "",
    sig: "",
  }));
  const follows = ["one", "two", "three"];
  return (
    <SignerContext.Provider value={{ pubkey: viewer }}>
      <FollowsContext.Provider
        value={{
          followList: follows,
          directFollowList: follows,
          firstDegreeFollowsLength: 3,
          isLoading: false,
          addFollow: jest.fn(),
          removeFollow: jest.fn(),
        }}
      >
        <ReportsContext.Provider
          value={{ reportEvents, isLoading: false, addReportEvent: jest.fn() }}
        >
          <StorefrontProductGrid
            products={[product]}
            layout={layout}
            colors={{
              primary: "#ffffff",
              secondary: "#000000",
              accent: "#000000",
              background: "#ffffff",
              text: "#000000",
            }}
          />
        </ReportsContext.Provider>
      </FollowsContext.Provider>
    </SignerContext.Provider>
  );
}

describe.each(["grid", "list", "featured"] as const)(
  "%s storefront moderation",
  (layout) => {
    it("keeps a personally reported listing inert until revealed", () => {
      const { rerender } = render(storefront(layout));
      const title = () => screen.getByText("Studio Print");
      expect(title().closest("[inert]")).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show listing" }));
      expect(title().closest("[inert]")).toBeNull();
      expect(screen.getByText("You reported this listing")).toBeInTheDocument();
      rerender(storefront(layout, "viewer", ["viewer"], "second"));
      expect(title().closest("[inert]")).not.toBeNull();
      rerender(storefront(layout, "stranger", ["viewer"], "second"));
      expect(title().closest("[inert]")).toBeNull();
      expect(screen.queryByText("You reported this listing")).toBeNull();
    });

    it("warns for two direct follows and blurs for three", () => {
      const { rerender } = render(
        storefront(layout, "viewer", ["one", "two", "stranger"])
      );
      expect(screen.getByText("2 trusted listing reports")).toBeInTheDocument();
      expect(screen.queryByText("Show listing")).toBeNull();
      rerender(storefront(layout, "viewer", ["one", "two", "three"]));
      expect(screen.getByText("Show listing")).toBeInTheDocument();
    });
  }
);

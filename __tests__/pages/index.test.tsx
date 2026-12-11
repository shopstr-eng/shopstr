import type { ButtonHTMLAttributes, ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { Image } from "@heroui/react";
import Landing from "@/pages/index";
import { ProductContext } from "@/utils/context/context";
import type { ProductData } from "@/utils/parsers/product-parser-functions";

jest.mock("next/router", () => ({
  useRouter: () => ({ pathname: "/", push: jest.fn() }),
}));

jest.mock("@heroui/react", () => {
  const React = require("react");

  return {
    Button: ({
      children,
      startContent: _startContent,
      ...props
    }: ButtonHTMLAttributes<HTMLButtonElement> & {
      startContent?: ReactNode;
    }) => React.createElement("button", props, children),
    Image: jest.fn(() => null),
    useDisclosure: () => ({
      isOpen: false,
      onOpen: jest.fn(),
      onClose: jest.fn(),
    }),
  };
});

jest.mock("@/components/sign-in/SignInModal", () => () => null);
jest.mock("@/components/utility-components/product-card", () => ({
  __esModule: true,
  default: ({ productData }: { productData: ProductData }) => (
    <span>{productData.title}</span>
  ),
}));

const mockImage = Image as unknown as jest.Mock;

describe("homepage How It Works images", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ listingCount: 0, sellerCount: 0 }),
    });
  });

  afterEach(() => {
    (global.fetch as jest.Mock).mockRestore?.();
  });

  it("keeps hidden revisions and their older public versions out of Latest Products", async () => {
    const publicListing = {
      id: "public",
      pubkey: "seller",
      created_at: 1,
      kind: 30402,
      tags: [
        ["d", "coffee"],
        ["title", "Coffee beans"],
        ["price", "100", "sats"],
        ["image", "https://example.com/coffee.png"],
      ],
      content: "",
      sig: "signature",
    };
    render(
      <ProductContext.Provider
        value={{
          productEvents: [
            publicListing,
            {
              ...publicListing,
              id: "hidden",
              created_at: 2,
              tags: [...publicListing.tags, ["visibility", "hidden"]],
            },
            {
              ...publicListing,
              id: "tea",
              tags: publicListing.tags.map((tag) =>
                tag[0] === "d"
                  ? ["d", "tea"]
                  : tag[0] === "title"
                    ? ["title", "Tea"]
                    : tag
              ),
            },
          ],
          isLoading: false,
          addNewlyCreatedProductEvent: jest.fn(),
          removeDeletedProductEvent: jest.fn(),
        }}
      >
        <Landing />
      </ProductContext.Provider>
    );
    expect(await screen.findByText("Tea")).toBeInTheDocument();
    expect(screen.queryByText("Coffee beans")).not.toBeInTheDocument();
  });

  it("uses native lazy loading without HeroUI's detached preloader", () => {
    render(<Landing />);

    const stepImages = Array.from(
      new Map(
        mockImage.mock.calls
          .map(([props]) => props)
          .filter(({ src }) => src.includes("-step-"))
          .map((props) => [props.src, props])
      ).values()
    );

    expect(stepImages).toHaveLength(8);
    stepImages.forEach((props) => {
      expect(props).toEqual(
        expect.objectContaining({
          as: "img",
          loading: "lazy",
          removeWrapper: true,
          disableSkeleton: true,
          width: 250,
          height: 437,
        })
      );
    });
  });
});

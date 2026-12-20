import "@testing-library/jest-dom";
import { render, screen, waitFor } from "@testing-library/react";
import { useRouter } from "next/router";
import { nip19 } from "nostr-tools";
import type { ReactNode } from "react";

import ListingPage from "@/pages/listing/[[...productId]]";
import { FollowsContext, ProductContext } from "@/utils/context/context";
import { NostrEvent } from "@/utils/types/types";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import type { ProductData } from "@/utils/parsers/product-parser-functions";

jest.mock("next/router", () => ({
  useRouter: jest.fn(),
}));

jest.mock("@heroui/react", () => ({
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModalContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ModalHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModalBody: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Dropdown: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownTrigger: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenu: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownItem: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  Button: ({
    children,
    onPress,
    onClick,
    isDisabled,
  }: {
    children: ReactNode;
    onPress?: () => void;
    onClick?: () => void;
    isDisabled?: boolean;
  }) => (
    <button disabled={isDisabled} onClick={onPress || onClick}>
      {children}
    </button>
  ),
  useDisclosure: () => ({
    isOpen: false,
    onOpen: () => undefined,
    onClose: () => undefined,
  }),
}));

jest.mock("@heroicons/react/24/outline", () => ({
  XCircleIcon: () => <svg data-testid="x-circle-icon" />,
  EllipsisVerticalIcon: () => <svg data-testid="ellipsis-vertical-icon" />,
}));

jest.mock("@/utils/parsers/product-parser-functions", () => ({
  __esModule: true,
  default: jest.fn((event: NostrEvent) => {
    const title = event.tags.find((tag: string[]) => tag[0] === "title")?.[1];
    if (!title) {
      return undefined;
    }

    return {
      id: event.id,
      pubkey: event.pubkey,
      d: event.tags.find((tag: string[]) => tag[0] === "d")?.[1],
      currency: event.tags.find((tag: string[]) => tag[0] === "currency")?.[1],
      title,
      summary:
        event.tags.find((tag: string[]) => tag[0] === "summary")?.[1] || "",
      images: [
        event.tags.find((tag: string[]) => tag[0] === "image")?.[1] ||
          "https://example.com/listing.png",
      ],
    };
  }),
}));

const mockParseZapsnagNote = jest.fn<ProductData | undefined, [NostrEvent]>(
  () => undefined
);

jest.mock("@/utils/parsers/zapsnag-parser", () => ({
  parseZapsnagNote: (event: NostrEvent) => mockParseZapsnagNote(event),
}));

jest.mock(
  "../../../components/utility-components/checkout-card",
  () =>
    function MockCheckoutCard({
      productData,
    }: {
      productData: { title: string; summary?: string };
    }) {
      return (
        <div data-testid="checkout-card">
          <div>{productData.title}</div>
          <div>{productData.summary}</div>
        </div>
      );
    }
);

jest.mock("@/components/utility-components/product-card", () => ({
  __esModule: true,
  default: ({ productData }: { productData: { title: string } }) => (
    <div data-testid="product-card">{productData.title}</div>
  ),
}));

jest.mock("@/components/product-reviews", () => ({
  __esModule: true,
  default: ({
    merchantPubkey,
    productDTag,
  }: {
    merchantPubkey: string;
    productDTag?: string;
  }) => (
    <div
      data-testid="product-reviews"
      data-merchant-pubkey={merchantPubkey}
      data-product-d-tag={productDTag}
    />
  ),
}));

jest.mock("@/components/storefront/storefront-theme-wrapper", () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => (
    <div data-testid="storefront-theme-wrapper">{children}</div>
  ),
}));

jest.mock("@/components/utility-components/modals/event-modals", () => ({
  RawEventModal: () => null,
  EventIdModal: () => null,
}));

jest.mock("@/components/utility-components/use-report-event-flow", () => ({
  __esModule: true,
  default: () => ({
    openReportFlow: jest.fn(),
    reportFlowUi: null,
  }),
}));

jest.mock("../../../components/ZapsnagButton", () => () => (
  <div data-testid="zapsnag-button" />
));

jest.mock("@/components/utility-components/shopstr-spinner", () => ({
  __esModule: true,
  default: () => <div data-testid="shopstr-spinner" />,
}));

const mockUseRouter = useRouter as jest.Mock;

const relayHintedIdentifier = nip19.naddrEncode({
  identifier: "listing-d-tag",
  pubkey: "a".repeat(64),
  kind: 30402,
  relays: ["wss://relay.shopstr.example", "wss://relay-2.shopstr.example"],
});

function createEvent({
  id,
  title,
  summary = "",
  pubkey = "a".repeat(64),
  dTag = "listing-d-tag",
  currency,
}: {
  id: string;
  title: string;
  summary?: string;
  pubkey?: string;
  dTag?: string;
  currency?: string;
}): NostrEvent {
  return {
    id,
    pubkey,
    created_at: 1710000000,
    kind: 30402,
    tags: [
      ["d", dTag],
      ["title", title],
      ["summary", summary],
      ["image", "https://example.com/listing.png"],
      ...(currency ? [["currency", currency]] : []),
    ],
    content: "",
    sig: "f".repeat(128),
  };
}

const defaultOgMeta = {
  title: "Shopstr Listing",
  description: "Check out this listing on Shopstr!",
  image: "/shopstr-2000x2000.png",
  url: `/listing/${relayHintedIdentifier}`,
};

type ListingPageTreeOptions = {
  initialProductEvent: NostrEvent | null;
  productEvents: NostrEvent[];
  isLoading: boolean;
  signerPubkey?: string;
};

function renderListingPage(options: ListingPageTreeOptions) {
  return render(listingPageTree(options));
}

function listingPageTree({
  initialProductEvent,
  productEvents,
  isLoading,
  signerPubkey = "f".repeat(64),
}: ListingPageTreeOptions) {
  return (
    <SignerContext.Provider
      value={{
        pubkey: signerPubkey,
        isLoggedIn: true,
      }}
    >
      <FollowsContext.Provider
        value={{
          directFollowList: [],
          followList: [],
          firstDegreeFollowsLength: 0,
          isLoading: false,
          addFollow: async () => ({
            ok: true,
            event: {} as NostrEvent,
            alreadyApplied: false,
          }),
          removeFollow: async () => ({
            ok: true,
            event: {} as NostrEvent,
            alreadyApplied: false,
          }),
        }}
      >
        <ProductContext.Provider
          value={{
            productEvents,
            isLoading,
            addNewlyCreatedProductEvent: jest.fn(),
            removeDeletedProductEvent: jest.fn(),
          }}
        >
          <ListingPage
            ogMeta={defaultOgMeta}
            initialProductEvent={initialProductEvent}
          />
        </ProductContext.Provider>
      </FollowsContext.Provider>
    </SignerContext.Provider>
  );
}

describe("Listing page direct-load reconciliation", () => {
  let routerState: {
    isReady: boolean;
    push: jest.Mock;
    replace: jest.Mock;
    query: { productId: string[] };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockParseZapsnagNote.mockReset();
    mockParseZapsnagNote.mockReturnValue(undefined);
    routerState = {
      isReady: true,
      push: jest.fn(),
      replace: jest.fn(),
      query: { productId: [relayHintedIdentifier] },
    };
    mockUseRouter.mockImplementation(() => routerState);
  });

  test("renders a follow action on zapsnag product pages for other sellers", () => {
    const sellerPubkey = "b".repeat(64);
    const viewerPubkey = "c".repeat(64);
    const zapsnagEvent: NostrEvent = {
      id: "zapsnag-event",
      pubkey: sellerPubkey,
      created_at: 1710000000,
      kind: 1,
      tags: [],
      content: "zapsnag listing",
      sig: "f".repeat(128),
    };

    mockParseZapsnagNote.mockReturnValue({
      id: zapsnagEvent.id,
      pubkey: sellerPubkey,
      title: "Zapsnag Follow Listing",
      summary: "Followable zapsnag product",
      images: ["https://example.com/zapsnag.png"],
    } as ProductData);

    renderListingPage({
      initialProductEvent: zapsnagEvent,
      productEvents: [],
      isLoading: true,
      signerPubkey: viewerPubkey,
    });

    expect(
      screen.getByRole("button", { name: /\+ Follow/i })
    ).toBeInTheDocument();
  });

  test("does not render product reviews on zapsnag product pages", () => {
    const zapsnagEvent: NostrEvent = {
      id: "zapsnag-event",
      pubkey: "b".repeat(64),
      created_at: 1710000000,
      kind: 1,
      tags: [],
      content: "zapsnag listing",
      sig: "f".repeat(128),
    };

    mockParseZapsnagNote.mockReturnValue({
      id: zapsnagEvent.id,
      pubkey: zapsnagEvent.pubkey,
      d: "zapsnag",
      title: "Zapsnag Listing",
      summary: "Flash sale",
      images: ["https://example.com/zapsnag.png"],
    } as ProductData);

    renderListingPage({
      initialProductEvent: zapsnagEvent,
      productEvents: [],
      isLoading: true,
    });

    expect(screen.getByText("Zapsnag Listing")).toBeInTheDocument();
    expect(screen.queryByTestId("product-reviews")).not.toBeInTheDocument();
  });

  test("renders product reviews for the listing below the related products", async () => {
    const sellerPubkey = "a".repeat(64);
    const laptopEvent = createEvent({
      id: "laptop-event-id",
      title: "Lenovo Laptop",
      dTag: "laptop",
      currency: "USD",
    });
    const printerEvent = createEvent({
      id: "printer-event-id",
      title: "Lenovo Printer",
      dTag: "printer",
      currency: "USD",
    });

    routerState = {
      ...routerState,
      query: { productId: ["Lenovo-Laptop"] },
    };

    renderListingPage({
      initialProductEvent: null,
      productEvents: [laptopEvent, printerEvent],
      isLoading: false,
    });

    await waitFor(() =>
      expect(screen.getByTestId("checkout-card")).toHaveTextContent(
        "Lenovo Laptop"
      )
    );

    const relatedHeading = screen.getByRole("heading", {
      name: "Products you may like",
    });
    const reviews = screen.getByTestId("product-reviews");
    expect(reviews).toHaveAttribute("data-merchant-pubkey", sellerPubkey);
    expect(reviews).toHaveAttribute("data-product-d-tag", "laptop");
    expect(
      relatedHeading.compareDocumentPosition(reviews) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      screen.getByTestId("checkout-card").compareDocumentPosition(reviews) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  test("keeps the SSR-seeded listing visible for relay-hinted naddr routes after hydration", async () => {
    const seededEvent = createEvent({
      id: "seeded-event-id",
      title: "SSR Relay Listing",
      summary: "Rendered before product hydration",
    });

    const { rerender } = renderListingPage({
      initialProductEvent: seededEvent,
      productEvents: [],
      isLoading: true,
    });

    expect(screen.getByTestId("checkout-card")).toHaveTextContent(
      "SSR Relay Listing"
    );

    rerender(
      <ProductContext.Provider
        value={{
          productEvents: [
            createEvent({
              id: "hydrated-event-id",
              title: "SSR Relay Listing",
              summary: "Hydrated relay listing",
            }),
          ],
          isLoading: false,
          addNewlyCreatedProductEvent: jest.fn(),
          removeDeletedProductEvent: jest.fn(),
        }}
      >
        <ListingPage ogMeta={defaultOgMeta} initialProductEvent={seededEvent} />
      </ProductContext.Provider>
    );

    await waitFor(() =>
      expect(screen.getByTestId("checkout-card")).toHaveTextContent(
        "SSR Relay Listing"
      )
    );
  });

  test("prefers the matching hydrated context event once it becomes available", async () => {
    const seededEvent = createEvent({
      id: "seeded-event-id",
      title: "SSR Relay Listing",
      summary: "Seeded summary",
    });
    const hydratedEvent = createEvent({
      id: "hydrated-event-id",
      title: "Hydrated Relay Listing",
      summary: "Fresh context summary",
    });

    const { rerender } = renderListingPage({
      initialProductEvent: seededEvent,
      productEvents: [],
      isLoading: true,
    });

    expect(screen.getByTestId("checkout-card")).toHaveTextContent(
      "SSR Relay Listing"
    );

    rerender(
      <ProductContext.Provider
        value={{
          productEvents: [hydratedEvent],
          isLoading: false,
          addNewlyCreatedProductEvent: jest.fn(),
          removeDeletedProductEvent: jest.fn(),
        }}
      >
        <ListingPage ogMeta={defaultOgMeta} initialProductEvent={seededEvent} />
      </ProductContext.Provider>
    );

    await waitFor(() =>
      expect(screen.getByTestId("checkout-card")).toHaveTextContent(
        "Hydrated Relay Listing"
      )
    );
    expect(screen.getByTestId("checkout-card")).toHaveTextContent(
      "Fresh context summary"
    );
  });

  test("clears stale listing state when the route changes to a different listing", async () => {
    const seededEvent = createEvent({
      id: "seeded-event-id",
      title: "Cold Load Listing",
      summary: "Initial route listing",
    });

    const { rerender } = renderListingPage({
      initialProductEvent: seededEvent,
      productEvents: [],
      isLoading: false,
    });

    expect(screen.getByTestId("checkout-card")).toHaveTextContent(
      "Cold Load Listing"
    );

    routerState = {
      ...routerState,
      query: { productId: ["different-listing-route"] },
    };

    rerender(
      <ProductContext.Provider
        value={{
          productEvents: [],
          isLoading: false,
          addNewlyCreatedProductEvent: jest.fn(),
          removeDeletedProductEvent: jest.fn(),
        }}
      >
        <ListingPage
          ogMeta={{
            ...defaultOgMeta,
            url: "/listing/different-listing-route",
          }}
          initialProductEvent={null}
        />
      </ProductContext.Provider>
    );

    await waitFor(() =>
      expect(screen.queryByTestId("checkout-card")).not.toBeInTheDocument()
    );
    expect(screen.getByTestId("shopstr-spinner")).toBeInTheDocument();
    expect(screen.queryByText("Cold Load Listing")).not.toBeInTheDocument();
  });

  test("does not redirect back to the previous listing when navigating between listings", async () => {
    const laptopEvent = createEvent({
      id: "laptop-event-id",
      title: "Lenovo Laptop",
      dTag: "laptop",
    });
    const printerEvent = createEvent({
      id: "printer-event-id",
      title: "Lenovo Printer",
      dTag: "printer",
    });
    const productEvents = [laptopEvent, printerEvent];

    routerState = {
      ...routerState,
      query: { productId: ["Lenovo-Laptop"] },
    };

    const { rerender } = renderListingPage({
      initialProductEvent: null,
      productEvents,
      isLoading: false,
    });

    await waitFor(() =>
      expect(screen.getByTestId("checkout-card")).toHaveTextContent(
        "Lenovo Laptop"
      )
    );

    // Client-side navigation to a related listing keeps this page mounted.
    routerState = {
      ...routerState,
      query: { productId: ["Lenovo-Printer"] },
    };

    rerender(
      listingPageTree({
        initialProductEvent: null,
        productEvents,
        isLoading: false,
      })
    );

    await waitFor(() =>
      expect(screen.getByTestId("checkout-card")).toHaveTextContent(
        "Lenovo Printer"
      )
    );
    expect(routerState.replace).not.toHaveBeenCalledWith(
      "/listing/Lenovo-Laptop",
      undefined,
      expect.anything()
    );
  });

  test("starts each listing at the top, including the first one shown", async () => {
    const laptopEvent = createEvent({
      id: "laptop-event-id",
      title: "Lenovo Laptop",
      dTag: "laptop",
    });
    const printerEvent = createEvent({
      id: "printer-event-id",
      title: "Lenovo Printer",
      dTag: "printer",
    });
    const productEvents = [laptopEvent, printerEvent];
    // The app scrolls <body>, not the window (see styles/globals.css).
    const bodyScrollTopSetter = jest.spyOn(document.body, "scrollTop", "set");

    try {
      routerState = {
        ...routerState,
        query: { productId: ["Lenovo-Laptop"] },
      };

      const { rerender } = renderListingPage({
        initialProductEvent: null,
        productEvents,
        isLoading: false,
      });

      await waitFor(() =>
        expect(screen.getByTestId("checkout-card")).toHaveTextContent(
          "Lenovo Laptop"
        )
      );
      // Arriving from another page (e.g. a scrolled marketplace feed) must
      // not keep that page's scroll position.
      expect(bodyScrollTopSetter).toHaveBeenCalledWith(0);
      bodyScrollTopSetter.mockClear();

      // Re-rendering the same listing leaves the reader's position alone.
      rerender(
        listingPageTree({
          initialProductEvent: null,
          productEvents,
          isLoading: false,
        })
      );
      expect(bodyScrollTopSetter).not.toHaveBeenCalled();

      routerState = {
        ...routerState,
        query: { productId: ["Lenovo-Printer"] },
      };
      rerender(
        listingPageTree({
          initialProductEvent: null,
          productEvents,
          isLoading: false,
        })
      );

      await waitFor(() =>
        expect(screen.getByTestId("checkout-card")).toHaveTextContent(
          "Lenovo Printer"
        )
      );
      expect(bodyScrollTopSetter).toHaveBeenCalledWith(0);
    } finally {
      bodyScrollTopSetter.mockRestore();
    }
  });
  test("keeps an explicit event id link instead of rewriting it to the title slug", async () => {
    // Only one of the seller's two "T-Shirt" listings is loaded, so the title
    // slug looks unique here but would open the other one once both load.
    const sizeSEvent = createEvent({
      id: "tshirt-s-event-id",
      title: "T-Shirt",
      summary: "Size S",
      dTag: "tshirt-s",
    });

    routerState = {
      ...routerState,
      query: { productId: [sizeSEvent.id] },
    };

    renderListingPage({
      initialProductEvent: null,
      productEvents: [sizeSEvent],
      isLoading: false,
    });

    await waitFor(() =>
      expect(screen.getByTestId("checkout-card")).toHaveTextContent("Size S")
    );
    expect(routerState.replace).not.toHaveBeenCalled();
  });

  test("opens the listing whose event id matches before one whose title or d-tag does", async () => {
    const targetEvent = createEvent({
      id: "target-event-id",
      title: "Target Listing",
      dTag: "target",
    });
    // Listed first, with a title slug and d-tag equal to the target's id.
    const decoyEvent = createEvent({
      id: "decoy-event-id",
      title: "target-event-id",
      summary: "Decoy",
      dTag: "target-event-id",
    });

    routerState = {
      ...routerState,
      query: { productId: [targetEvent.id] },
    };

    renderListingPage({
      initialProductEvent: null,
      productEvents: [decoyEvent, targetEvent],
      isLoading: false,
    });

    await waitFor(() =>
      expect(screen.getByTestId("checkout-card")).toHaveTextContent(
        "Target Listing"
      )
    );
    expect(screen.getByTestId("checkout-card")).not.toHaveTextContent("Decoy");
  });
});

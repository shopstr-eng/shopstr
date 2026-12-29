import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type Dispatch, type SetStateAction } from "react";
import DisplayProducts from "../display-products";
import { deleteEvent } from "@/utils/nostr/nostr-helper-functions";
import {
  FollowsContext,
  ProductContext,
  ProfileMapContext,
  RelaysContext,
  ReportsContext,
  ShopMapContext,
} from "@/utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { NostrEvent, NostrManager } from "@/utils/nostr/nostr-manager";
import type { ProfileData, ShopProfile } from "@/utils/types/types";
import {
  DEFAULT_NIP50_SEARCH_RELAYS,
  NIP50_SEARCH_TIMEOUT_MS,
} from "@/utils/nostr/fetch-service";
import type {
  MyListingStatusCounts,
  MyListingStatusFilter,
} from "@/utils/parsers/product-filter-helpers";
import { STORAGE_KEYS } from "@/utils/storage";

jest.mock("next/router", () => ({
  __esModule: true,
  useRouter: jest.fn(() => ({
    push: jest.fn(),
    replace: jest.fn(),
    query: {},
    pathname: "/marketplace",
    asPath: "/marketplace",
  })),
}));

jest.mock(
  "../utility-components/product-card",
  () =>
    function MockProductCard({
      productData,
      href,
      reportSignal,
      onProductClick,
    }: {
      productData: { id: string; title: string };
      href?: string | null;
      reportSignal?: { level: string };
      onProductClick?: (product: { id: string; title: string }) => void;
    }) {
      return href ? (
        <a
          data-testid={`product-${productData.id}`}
          data-report-level={reportSignal?.level}
          href={href}
        >
          {productData.title}
        </a>
      ) : (
        <div
          data-testid={`product-${productData.id}`}
          data-report-level={reportSignal?.level}
          onClick={() => onProductClick?.(productData)}
        >
          {productData.title}
        </div>
      );
    }
);

jest.mock(
  "../display-product-modal",
  () =>
    function MockDisplayProductModal({
      productData,
      handleDelete,
    }: {
      productData: { id: string };
      handleDelete: (productId: string) => void;
    }) {
      return (
        <button onClick={() => handleDelete(productData.id)}>
          Delete listing
        </button>
      );
    }
);
jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  deleteEvent: jest.fn(),
  REPORT_TYPES: [
    "nudity",
    "malware",
    "profanity",
    "illegal",
    "spam",
    "impersonation",
    "other",
  ],
}));
jest.mock("@/utils/db/db-client", () => ({
  cacheEventsToDatabase: jest.fn().mockResolvedValue(undefined),
}));

const buildDisplayProducts = ({
  focusedPubkey,
  nostr,
  productEvents = [],
  profileData = new Map(),
  shopData = new Map(),
  relayList = ["wss://relay.example"],
  selectedSearch = "coffee",
  reportEvents = [],
  followList = [],
  firstDegreeFollowsLength = 0,
  addNewlyCreatedProductEvent = jest.fn(),
  removeDeletedProductEvent = jest.fn(),
  isMyListings = false,
  statusFilter,
  onMyListingsCountsChange,
  onClearFilters,
  wotFilter,
  followsLoading = false,
}: {
  focusedPubkey?: string;
  nostr: { fetch: jest.Mock };
  productEvents?: NostrEvent[];
  profileData?: Map<string, ProfileData>;
  shopData?: Map<string, ShopProfile>;
  relayList?: string[];
  selectedSearch?: string;
  reportEvents?: NostrEvent[];
  followList?: string[];
  firstDegreeFollowsLength?: number;
  addNewlyCreatedProductEvent?: jest.Mock;
  removeDeletedProductEvent?: jest.Mock;
  isMyListings?: boolean;
  statusFilter?: MyListingStatusFilter;
  onMyListingsCountsChange?: (counts: MyListingStatusCounts) => void;
  onClearFilters?: () => void;
  wotFilter?: boolean;
  followsLoading?: boolean;
}) => (
  <SignerContext.Provider value={{ pubkey: "viewer-pubkey", isLoggedIn: true }}>
    <NostrContext.Provider value={{ nostr: nostr as unknown as NostrManager }}>
      <RelaysContext.Provider
        value={{
          relayList,
          readRelayList: [],
          writeRelayList: [],
          isLoading: false,
        }}
      >
        <ProfileMapContext.Provider
          value={{
            profileData,
            isLoading: false,
            updateProfileData: jest.fn(),
          }}
        >
          <ShopMapContext.Provider
            value={{
              shopData,
              isLoading: false,
              updateShopData: jest.fn(),
            }}
          >
            <FollowsContext.Provider
              value={{
                directFollowList: followList,
                followList,
                firstDegreeFollowsLength,
                isLoading: followsLoading,
                addFollow: async () => ({ ok: false, reason: "unknown" }),
                removeFollow: async () => ({ ok: false, reason: "unknown" }),
              }}
            >
              <ReportsContext.Provider
                value={{
                  isLoading: false,
                  reportEvents,
                  addReportEvent: jest.fn(),
                }}
              >
                <ProductContext.Provider
                  value={{
                    productEvents,
                    isLoading: false,
                    addNewlyCreatedProductEvent,
                    removeDeletedProductEvent,
                  }}
                >
                  <DisplayProducts
                    focusedPubkey={focusedPubkey}
                    selectedCategories={new Set()}
                    selectedLocation=""
                    selectedSearch={selectedSearch}
                    statusFilter={statusFilter}
                    onMyListingsCountsChange={onMyListingsCountsChange}
                    onClearFilters={onClearFilters}
                    isMyListings={isMyListings}
                    wotFilter={wotFilter}
                  />
                </ProductContext.Provider>
              </ReportsContext.Provider>
            </FollowsContext.Provider>
          </ShopMapContext.Provider>
        </ProfileMapContext.Provider>
      </RelaysContext.Provider>
    </NostrContext.Provider>
  </SignerContext.Provider>
);

const renderDisplayProducts = (
  options: Parameters<typeof buildDisplayProducts>[0]
) => render(buildDisplayProducts(options));

const expectNip50RelayFetches = (
  fetchMock: jest.Mock,
  expectedFilter: Record<string, unknown>,
  expectedRelays = [...DEFAULT_NIP50_SEARCH_RELAYS, "wss://relay.example"]
) => {
  expect(fetchMock).toHaveBeenCalledTimes(expectedRelays.length);
  expectedRelays.forEach((relay, index) => {
    expect(fetchMock).toHaveBeenNthCalledWith(
      index + 1,
      expect.arrayContaining([expect.objectContaining(expectedFilter)]),
      {},
      [relay],
      NIP50_SEARCH_TIMEOUT_MS
    );
  });
};

describe("DisplayProducts search filtering", () => {
  beforeEach(() => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ supported_nips: [1, 11, 50] }),
    }) as unknown as typeof global.fetch;
  });

  it("hides the latest hidden revision even if a relay returns an older public one", async () => {
    const publicListing: NostrEvent = {
      id: "old-coffee",
      pubkey: "viewer-pubkey",
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "coffee"],
        ["title", "Coffee beans"],
        ["price", "10", "USD"],
        ["image", "https://example.com/coffee.png"],
      ],
      content: "",
      sig: "relay-signature",
    };
    const hidden = {
      ...publicListing,
      id: "hidden-coffee",
      created_at: 11,
      tags: [...publicListing.tags, ["visibility", "hidden"]],
    };
    const nostr = { fetch: jest.fn().mockResolvedValue([publicListing]) };
    const { rerender } = renderDisplayProducts({
      nostr,
      productEvents: [publicListing, hidden],
    });
    await waitFor(() => expect(nostr.fetch).toHaveBeenCalled());
    expect(await screen.findByText("No products found...")).toBeInTheDocument();
    expect(screen.queryByText("Coffee beans")).not.toBeInTheDocument();

    rerender(
      buildDisplayProducts({
        nostr,
        productEvents: [publicListing, hidden],
        isMyListings: true,
      })
    );
    expect(
      await screen.findByTestId("product-hidden-coffee")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("product-old-coffee")).not.toBeInTheDocument();

    const preorder = {
      ...publicListing,
      id: "preorder-coffee",
      created_at: 12,
      tags: [...publicListing.tags, ["visibility", "pre-order"]],
    };
    rerender(
      buildDisplayProducts({
        nostr,
        productEvents: [hidden, preorder],
      })
    );
    expect(
      await screen.findByTestId("product-preorder-coffee")
    ).toBeInTheDocument();
  });

  it("matches literal special characters in search queries", async () => {
    render(
      <SignerContext.Provider
        value={{ pubkey: "viewer-pubkey", isLoggedIn: true }}
      >
        <NostrContext.Provider value={{ nostr: {} as unknown as NostrManager }}>
          <ProfileMapContext.Provider
            value={{
              profileData: new Map(),
              isLoading: false,
              updateProfileData: jest.fn(),
            }}
          >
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
              <ProductContext.Provider
                value={{
                  productEvents: [
                    {
                      id: "product-1",
                      pubkey: "seller-pubkey",
                      created_at: 1,
                      kind: 30018,
                      tags: [
                        ["title", "C++ Guide"],
                        ["summary", "A beginner-friendly manual"],
                        ["price", "10", "USD"],
                        ["image", "https://example.com/guide.png"],
                      ],
                      content: "content",
                      sig: "sig",
                    },
                  ],
                  isLoading: false,
                  addNewlyCreatedProductEvent: jest.fn(),
                  removeDeletedProductEvent: jest.fn(),
                }}
              >
                <DisplayProducts
                  selectedCategories={new Set()}
                  selectedLocation=""
                  selectedSearch="c++"
                />
              </ProductContext.Provider>
            </FollowsContext.Provider>
          </ProfileMapContext.Provider>
        </NostrContext.Provider>
      </SignerContext.Provider>
    );

    await waitFor(() => {
      expect(screen.getByText("C++ Guide")).toBeInTheDocument();
    });
  });

  it("shows marketplace listings returned by NIP-50 relay search", async () => {
    const nostr = {
      fetch: jest.fn().mockResolvedValue([
        {
          id: "relay-product-1",
          pubkey: "relay-seller",
          created_at: 10,
          kind: 30402,
          tags: [
            ["d", "relay-coffee"],
            ["title", "Relay Coffee Beans"],
            ["summary", "Fresh coffee discovered through relay search"],
            ["price", "12", "USD"],
            ["image", "https://example.com/coffee.png"],
          ],
          content: "Fresh coffee discovered through relay search",
          sig: "relay-sig",
        },
      ]),
    };

    render(
      <SignerContext.Provider
        value={{ pubkey: "viewer-pubkey", isLoggedIn: true }}
      >
        <NostrContext.Provider
          value={{ nostr: nostr as unknown as NostrManager }}
        >
          <RelaysContext.Provider
            value={{
              relayList: ["wss://relay.example"],
              readRelayList: [],
              writeRelayList: [],
              isLoading: false,
            }}
          >
            <ProfileMapContext.Provider
              value={{
                profileData: new Map(),
                isLoading: false,
                updateProfileData: jest.fn(),
              }}
            >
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
                <ProductContext.Provider
                  value={{
                    productEvents: [],
                    isLoading: false,
                    addNewlyCreatedProductEvent: jest.fn(),
                    removeDeletedProductEvent: jest.fn(),
                  }}
                >
                  <DisplayProducts
                    selectedCategories={new Set()}
                    selectedLocation=""
                    selectedSearch="coffee"
                  />
                </ProductContext.Provider>
              </FollowsContext.Provider>
            </ProfileMapContext.Provider>
          </RelaysContext.Provider>
        </NostrContext.Provider>
      </SignerContext.Provider>
    );

    await waitFor(() => {
      expectNip50RelayFetches(nostr.fetch, {
        kinds: [30402],
        search: "coffee",
      });
      expect(screen.getByText("Relay Coffee Beans")).toBeInTheDocument();
    });
  });

  it("keeps regular relay listings searchable when NIP-50 relays fail", async () => {
    const listing = {
      id: "regular-relay-coffee",
      pubkey: "seller-pubkey",
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "regular-relay-coffee"],
        ["title", "Regular Relay Coffee Beans"],
        ["price", "12", "USD"],
        ["image", "https://example.com/coffee.png"],
      ],
      content: "Fresh coffee beans",
      sig: "relay-sig",
    } as NostrEvent;
    const nostr = {
      fetch: jest.fn().mockRejectedValue(new Error("Search relay unavailable")),
    };
    const consoleWarnSpy = jest
      .spyOn(console, "warn")
      .mockImplementation(() => {});

    renderDisplayProducts({ nostr, productEvents: [listing] });

    await waitFor(() => {
      expectNip50RelayFetches(nostr.fetch, {
        kinds: [30402],
        search: "coffee",
      });
      expect(consoleWarnSpy).toHaveBeenCalledTimes(
        DEFAULT_NIP50_SEARCH_RELAYS.length + 1
      );
      expect(
        screen.getByText("Regular Relay Coffee Beans")
      ).toBeInTheDocument();
      expect(
        screen.queryByText("No products found...")
      ).not.toBeInTheDocument();
    });

    consoleWarnSpy.mockRestore();
  });

  it("passes trusted report moderation signals to product cards", async () => {
    const productEvent = {
      id: "local-product-1",
      pubkey: "seller-pubkey",
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "local-coffee"],
        ["title", "Local Coffee"],
        ["price", "12", "USD"],
        ["image", "https://example.com/local-coffee.png"],
      ],
      content: "Fresh local coffee",
      sig: "sig-local-product",
    } as NostrEvent;

    renderDisplayProducts({
      nostr: { fetch: jest.fn().mockResolvedValue([]) },
      productEvents: [productEvent],
      selectedSearch: "",
      reportEvents: [
        {
          id: "report-1",
          pubkey: "viewer-pubkey",
          created_at: 11,
          kind: 1984,
          tags: [["e", "local-product-1", "spam"]],
          content: "",
          sig: "sig-report-1",
        } as NostrEvent,
      ],
    });

    await waitFor(() => {
      expect(screen.getByTestId("product-local-product-1")).toHaveAttribute(
        "data-report-level",
        "reported_by_you"
      );
    });
  });

  it("does not add transient NIP-50 search results to shared product context", async () => {
    const relayProduct = {
      id: "relay-product-1",
      pubkey: "relay-seller",
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "relay-coffee"],
        ["title", "Relay Coffee Beans"],
        ["price", "12", "USD"],
        ["image", "https://example.com/coffee.png"],
      ],
      content: "Fresh coffee discovered through relay search",
      sig: "relay-sig",
    };
    const nostr = {
      fetch: jest.fn().mockResolvedValue([relayProduct]),
    };
    const addNewlyCreatedProductEvent = jest.fn();
    const removeDeletedProductEvent = jest.fn();

    renderDisplayProducts({
      nostr,
      addNewlyCreatedProductEvent,
      removeDeletedProductEvent,
    });

    await waitFor(() => {
      expect(screen.getByText("Relay Coffee Beans")).toBeInTheDocument();
    });
    expect(addNewlyCreatedProductEvent).not.toHaveBeenCalled();
    expect(removeDeletedProductEvent).not.toHaveBeenCalled();
  });

  it("clears transient NIP-50 search results when the search query is cleared", async () => {
    const relayProduct = {
      id: "relay-product-1",
      pubkey: "relay-seller",
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "relay-coffee"],
        ["title", "Relay Coffee Beans"],
        ["price", "12", "USD"],
        ["image", "https://example.com/coffee.png"],
      ],
      content: "Fresh coffee discovered through relay search",
      sig: "relay-sig",
    };
    const nostr = {
      fetch: jest.fn().mockResolvedValue([relayProduct]),
    };
    let setSearch: Dispatch<SetStateAction<string>> | undefined;

    function SearchableDisplayProducts() {
      const [selectedSearch, updateSelectedSearch] = useState("coffee");
      setSearch = updateSelectedSearch;

      return (
        <SignerContext.Provider
          value={{ pubkey: "viewer-pubkey", isLoggedIn: true }}
        >
          <NostrContext.Provider
            value={{ nostr: nostr as unknown as NostrManager }}
          >
            <RelaysContext.Provider
              value={{
                relayList: ["wss://relay.example"],
                readRelayList: [],
                writeRelayList: [],
                isLoading: false,
              }}
            >
              <ProfileMapContext.Provider
                value={{
                  profileData: new Map(),
                  isLoading: false,
                  updateProfileData: jest.fn(),
                }}
              >
                <FollowsContext.Provider
                  value={{
                    directFollowList: [],
                    followList: [],
                    firstDegreeFollowsLength: 0,
                    isLoading: false,
                    addFollow: async () => ({ ok: false, reason: "unknown" }),
                    removeFollow: async () => ({
                      ok: false,
                      reason: "unknown",
                    }),
                  }}
                >
                  <ProductContext.Provider
                    value={{
                      productEvents: [],
                      isLoading: false,
                      addNewlyCreatedProductEvent: jest.fn(),
                      removeDeletedProductEvent: jest.fn(),
                    }}
                  >
                    <DisplayProducts
                      selectedCategories={new Set()}
                      selectedLocation=""
                      selectedSearch={selectedSearch}
                    />
                  </ProductContext.Provider>
                </FollowsContext.Provider>
              </ProfileMapContext.Provider>
            </RelaysContext.Provider>
          </NostrContext.Provider>
        </SignerContext.Provider>
      );
    }

    render(<SearchableDisplayProducts />);

    await waitFor(() => {
      expect(screen.getByText("Relay Coffee Beans")).toBeInTheDocument();
    });

    act(() => {
      setSearch?.("");
    });

    await waitFor(() => {
      expect(screen.queryByText("Relay Coffee Beans")).not.toBeInTheDocument();
      expect(screen.getByText("No products found...")).toBeInTheDocument();
    });
    expect(nostr.fetch).toHaveBeenCalledTimes(
      DEFAULT_NIP50_SEARCH_RELAYS.length + 1
    );
  });

  it("scopes NIP-50 relay search to the focused seller when viewing a storefront", async () => {
    const sellerPubkey = "a".repeat(64);
    const nostr = {
      fetch: jest.fn().mockResolvedValue([
        {
          id: "seller-product",
          pubkey: sellerPubkey,
          created_at: 10,
          kind: 30402,
          tags: [
            ["d", "seller-coffee"],
            ["title", "Seller Coffee"],
            ["price", "12", "USD"],
            ["image", "https://example.com/seller-coffee.png"],
          ],
          content: "Fresh storefront coffee",
          sig: "relay-sig",
        },
      ]),
    };

    renderDisplayProducts({
      focusedPubkey: sellerPubkey,
      nostr,
    });

    await waitFor(() => {
      expectNip50RelayFetches(nostr.fetch, {
        kinds: [30402],
        search: "coffee",
        authors: [sellerPubkey],
      });
      expect(screen.getByText("Seller Coffee")).toBeInTheDocument();
    });
  });

  it.each(["Ledger NPUB1 Guide", "Read an naddr1 address"])(
    "keeps the plain-text search %s searchable in the catalog and on relays",
    async (query) => {
      const nostr = { fetch: jest.fn().mockResolvedValue([]) };
      renderDisplayProducts({
        nostr,
        selectedSearch: query.toLowerCase(),
        productEvents: [
          {
            id: "nostr-guide",
            pubkey: "guide-seller",
            created_at: 10,
            kind: 30402,
            tags: [
              ["d", "nostr-guide"],
              ["title", query],
              ["price", "12", "USD"],
              ["image", "https://example.com/guide.png"],
            ],
            content: "",
            sig: "guide-sig",
          },
        ],
      });

      expect(await screen.findByText(query)).toBeInTheDocument();
      await waitFor(() => {
        expectNip50RelayFetches(nostr.fetch, { search: query.toLowerCase() });
      });
    }
  );

  it("does not run NIP-50 relay search for NIP-19 queries", async () => {
    const nostr = {
      fetch: jest.fn().mockResolvedValue([]),
    };

    renderDisplayProducts({
      nostr,
      selectedSearch: "naddr1invalid",
    });

    await waitFor(() => {
      expect(screen.getByText("No products found...")).toBeInTheDocument();
    });
    expect(nostr.fetch).not.toHaveBeenCalled();
  });

  it("does not show zapsnag notes returned by NIP-50 relay search", async () => {
    const nostr = {
      fetch: jest.fn().mockResolvedValue([
        {
          id: "zapsnag-coffee",
          pubkey: "a".repeat(64),
          created_at: 10,
          kind: 1,
          tags: [["t", "shopstr-zapsnag"]],
          content:
            "Coffee beans price: 100 sats #zapsnag https://example.com/coffee.png",
          sig: "relay-sig",
        },
      ]),
    };

    renderDisplayProducts({ nostr });

    await waitFor(() => {
      expect(screen.getByText("No products found...")).toBeInTheDocument();
      expect(screen.queryByText("Coffee beans")).not.toBeInTheDocument();
    });
  });

  it("uses an exact naddr link for NIP-50-only listings with title collisions", async () => {
    const relaySeller = "a".repeat(64);
    const localSeller = "b".repeat(64);
    const relayProduct = {
      id: "relay-product-1",
      pubkey: relaySeller,
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "relay-coffee"],
        ["title", "Collision Coffee"],
        ["price", "12", "USD"],
        ["image", "https://example.com/relay-coffee.png"],
      ],
      content: "Relay-only collision coffee",
      sig: "relay-sig",
    };
    const localProduct = {
      id: "local-product-1",
      pubkey: localSeller,
      created_at: 9,
      kind: 30402,
      tags: [
        ["d", "local-coffee"],
        ["title", "Collision Coffee"],
        ["price", "10", "USD"],
        ["image", "https://example.com/local-coffee.png"],
      ],
      content: "Local collision coffee",
      sig: "local-sig",
    };
    const nostr = {
      fetch: jest.fn().mockResolvedValue([relayProduct]),
    };

    renderDisplayProducts({
      nostr,
      productEvents: [localProduct],
    });

    await waitFor(() => {
      const relayLink = screen.getByTestId("product-relay-product-1");
      expect(relayLink.getAttribute("href")).toMatch(/^\/listing\/naddr1/);
      expect(relayLink.getAttribute("href")).not.toBe(
        "/listing/Collision-Coffee"
      );
    });
  });

  it("keeps an exact naddr link after product context receives the NIP-50 listing", async () => {
    const relayProduct = {
      id: "relay-product-1",
      pubkey: "a".repeat(64),
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "relay-coffee"],
        ["title", "Relay Coffee Beans"],
        ["price", "12", "USD"],
        ["image", "https://example.com/relay-coffee.png"],
      ],
      content: "Relay-only coffee",
      sig: "relay-sig",
    };
    const nostr = {
      fetch: jest.fn().mockResolvedValue([relayProduct]),
    };
    let setContextProductEvents:
      Dispatch<SetStateAction<NostrEvent[]>> | undefined;

    function StatefulDisplayProducts() {
      const [contextProductEvents, setProductEvents] = useState<NostrEvent[]>(
        []
      );
      setContextProductEvents = setProductEvents;

      return (
        <SignerContext.Provider
          value={{ pubkey: "viewer-pubkey", isLoggedIn: true }}
        >
          <NostrContext.Provider
            value={{ nostr: nostr as unknown as NostrManager }}
          >
            <RelaysContext.Provider
              value={{
                relayList: ["wss://relay.example"],
                readRelayList: [],
                writeRelayList: [],
                isLoading: false,
              }}
            >
              <ProfileMapContext.Provider
                value={{
                  profileData: new Map(),
                  isLoading: false,
                  updateProfileData: jest.fn(),
                }}
              >
                <FollowsContext.Provider
                  value={{
                    directFollowList: [],
                    followList: [],
                    firstDegreeFollowsLength: 0,
                    isLoading: false,
                    addFollow: async () => ({ ok: false, reason: "unknown" }),
                    removeFollow: async () => ({
                      ok: false,
                      reason: "unknown",
                    }),
                  }}
                >
                  <ProductContext.Provider
                    value={{
                      productEvents: contextProductEvents,
                      isLoading: false,
                      addNewlyCreatedProductEvent: jest.fn(),
                      removeDeletedProductEvent: jest.fn(),
                    }}
                  >
                    <DisplayProducts
                      selectedCategories={new Set()}
                      selectedLocation=""
                      selectedSearch="coffee"
                    />
                  </ProductContext.Provider>
                </FollowsContext.Provider>
              </ProfileMapContext.Provider>
            </RelaysContext.Provider>
          </NostrContext.Provider>
        </SignerContext.Provider>
      );
    }

    render(<StatefulDisplayProducts />);

    await waitFor(() => {
      expect(screen.getByTestId("product-relay-product-1")).toHaveAttribute(
        "href",
        expect.stringMatching(/^\/listing\/naddr1/)
      );
    });

    act(() => {
      setContextProductEvents?.([relayProduct as NostrEvent]);
    });

    await waitFor(() => {
      expect(screen.getByTestId("product-relay-product-1")).toHaveAttribute(
        "href",
        expect.stringMatching(/^\/listing\/naddr1/)
      );
      expect(screen.getByTestId("product-relay-product-1")).not.toHaveAttribute(
        "href",
        "/listing/Relay-Coffee-Beans"
      );
    });
  });

  it("keeps the newer local replaceable listing over a stale NIP-50 result", async () => {
    const sellerPubkey = "a".repeat(64);
    const staleRelayProduct = {
      id: "stale-product",
      pubkey: sellerPubkey,
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "coffee"],
        ["title", "Old Coffee"],
        ["price", "12", "USD"],
        ["image", "https://example.com/old-coffee.png"],
      ],
      content: "Coffee listing before update",
      sig: "stale-sig",
    };
    const newerLocalProduct = {
      ...staleRelayProduct,
      id: "newer-product",
      created_at: 20,
      tags: [
        ["d", "coffee"],
        ["title", "Updated Coffee"],
        ["price", "12", "USD"],
        ["image", "https://example.com/updated-coffee.png"],
      ],
      content: "Coffee listing after update",
      sig: "newer-sig",
    };
    const nostr = {
      fetch: jest.fn().mockResolvedValue([staleRelayProduct]),
    };
    const addNewlyCreatedProductEvent = jest.fn();
    const removeDeletedProductEvent = jest.fn();

    renderDisplayProducts({
      nostr,
      productEvents: [newerLocalProduct],
      addNewlyCreatedProductEvent,
      removeDeletedProductEvent,
    });

    await waitFor(() => {
      expect(screen.getByText("Updated Coffee")).toBeInTheDocument();
      expect(screen.queryByText("Old Coffee")).not.toBeInTheDocument();
      expect(addNewlyCreatedProductEvent).not.toHaveBeenCalled();
      expect(removeDeletedProductEvent).not.toHaveBeenCalled();
    });
  });

  it("deduplicates the same addressable listing across NIP-50 and product context", async () => {
    const sellerPubkey = "a".repeat(64);
    const relayProduct = {
      id: "relay-product",
      pubkey: sellerPubkey,
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "coffee"],
        ["title", "Deduped Coffee"],
        ["price", "12", "USD"],
        ["image", "https://example.com/relay-coffee.png"],
      ],
      content: "Coffee from relay search",
      sig: "relay-sig",
    };
    const localProduct = {
      ...relayProduct,
      id: "local-product",
      created_at: 20,
      content: "Coffee from product context",
      sig: "local-sig",
    };
    const nostr = {
      fetch: jest.fn().mockResolvedValue([relayProduct]),
    };

    renderDisplayProducts({
      nostr,
      productEvents: [localProduct],
    });

    await waitFor(() => {
      expect(screen.getAllByText("Deduped Coffee")).toHaveLength(1);
      expect(
        screen.queryByTestId("product-relay-product")
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("product-local-product")).toBeInTheDocument();
    });
  });

  it("matches listings by seller display name and shop name", async () => {
    const sellerPubkey = "a".repeat(64);
    const nostr = { fetch: jest.fn().mockResolvedValue([]) };
    const productEvents: NostrEvent[] = [
      {
        id: "alice-product",
        pubkey: sellerPubkey,
        created_at: 10,
        kind: 30402,
        tags: [
          ["d", "ceramic-mug"],
          ["title", "Handmade Ceramic Mug"],
          ["price", "20", "USD"],
          ["image", "https://example.com/mug.png"],
        ],
        content: "Handcrafted stoneware mug",
        sig: "sig-alice",
      },
    ];
    const profileData = new Map([
      [
        sellerPubkey,
        {
          pubkey: sellerPubkey,
          created_at: 1,
          content: { name: "alice", display_name: "Alice Potter" },
        },
      ],
    ]);
    const shopData = new Map<string, ShopProfile>([
      [
        sellerPubkey,
        {
          pubkey: sellerPubkey,
          created_at: 1,
          content: {
            name: "Kiln Studio",
            about: "",
            ui: { picture: "", banner: "", theme: "", darkMode: false },
            merchants: [],
          },
        },
      ],
    ]);

    renderDisplayProducts({
      nostr,
      productEvents,
      profileData,
      shopData,
      selectedSearch: "kiln studio",
    });

    await waitFor(() => {
      expect(screen.getByText("Handmade Ceramic Mug")).toBeInTheDocument();
    });
  });
});

describe("DisplayProducts deletion", () => {
  const deleteOwnProduct = async (productEvent: NostrEvent) => {
    const nostr = { fetch: jest.fn().mockResolvedValue([]) };
    renderDisplayProducts({
      nostr,
      productEvents: [productEvent],
      selectedSearch: "",
    });

    fireEvent.click(await screen.findByTestId(`product-${productEvent.id}`));
    fireEvent.click(screen.getByText("Delete listing"));

    await waitFor(() => expect(deleteEvent).toHaveBeenCalledTimes(1));
    return nostr;
  };

  beforeEach(() => {
    jest.mocked(deleteEvent).mockClear();
  });

  it("deletes a kind-1 zapsnag note with a d tag by event id only", async () => {
    const nostr = await deleteOwnProduct({
      id: "zapsnag-note",
      pubkey: "viewer-pubkey",
      created_at: 10,
      kind: 1,
      tags: [
        ["t", "shopstr-zapsnag"],
        ["d", "coffee"],
      ],
      content: "Coffee beans price: 100 sats #zapsnag",
      sig: "zapsnag-sig",
    } as NostrEvent);

    expect(deleteEvent).toHaveBeenCalledWith(
      nostr,
      undefined,
      ["zapsnag-note"],
      1,
      []
    );
  });

  it("deletes a relay search result that is not in the product context by event id and address", async () => {
    const relayProduct = {
      id: "relay-listing",
      pubkey: "viewer-pubkey",
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "coffee"],
        ["title", "Coffee Beans"],
        ["price", "12", "USD"],
        ["image", "https://example.com/coffee.png"],
      ],
      content: "Fresh coffee",
      sig: "relay-sig",
    } as NostrEvent;
    const nostr = { fetch: jest.fn().mockResolvedValue([relayProduct]) };
    renderDisplayProducts({ nostr, productEvents: [] });

    fireEvent.click(await screen.findByTestId("product-relay-listing"));
    fireEvent.click(screen.getByText("Delete listing"));

    await waitFor(() =>
      expect(deleteEvent).toHaveBeenCalledWith(
        nostr,
        undefined,
        ["relay-listing"],
        30402,
        ["30402:viewer-pubkey:coffee"]
      )
    );
  });

  it("deletes a listing by event id and address", async () => {
    const nostr = await deleteOwnProduct({
      id: "listing",
      pubkey: "viewer-pubkey",
      created_at: 10,
      kind: 30402,
      tags: [
        ["d", "coffee"],
        ["title", "Coffee Beans"],
        ["price", "12", "USD"],
        ["image", "https://example.com/coffee.png"],
      ],
      content: "Fresh coffee",
      sig: "listing-sig",
    } as NostrEvent);

    expect(deleteEvent).toHaveBeenCalledWith(
      nostr,
      undefined,
      ["listing"],
      30402,
      ["30402:viewer-pubkey:coffee"]
    );
  });
});

describe("DisplayProducts empty state", () => {
  const listing = {
    id: "product-1",
    pubkey: "seller-pubkey",
    created_at: 1,
    kind: 30402,
    tags: [
      ["d", "coffee-beans"],
      ["title", "Coffee Beans"],
      ["price", "10", "USD"],
      ["image", "https://example.com/coffee.png"],
    ],
    content: "content",
    sig: "sig",
  } as NostrEvent;

  // Records every piece of text React adds to the page, including states
  // that are replaced again before the test can look at the screen.
  const recordAddedText = () => {
    const added: string[] = [];
    const observer = new MutationObserver((records) => {
      records.forEach((record) =>
        record.addedNodes.forEach((node) => added.push(node.textContent || ""))
      );
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return {
      stop: () => {
        observer
          .takeRecords()
          .forEach((record) =>
            record.addedNodes.forEach((node) =>
              added.push(node.textContent || "")
            )
          );
        observer.disconnect();
        return added;
      },
    };
  };

  it("never shows no products found when the products are already loaded", async () => {
    const recorder = recordAddedText();

    renderDisplayProducts({
      nostr: { fetch: jest.fn().mockResolvedValue([]) },
      selectedSearch: "",
      productEvents: [listing],
    });

    expect(await screen.findByText("Coffee Beans")).toBeInTheDocument();
    const added = recorder.stop();
    expect(added.some((text) => text.includes("No products found"))).toBe(
      false
    );
  });

  it("does not flash the loading spinner when a loaded product list refreshes", async () => {
    const nostr = { fetch: jest.fn().mockResolvedValue([]) };
    const { container, rerender } = renderDisplayProducts({
      nostr,
      selectedSearch: "",
      productEvents: [listing],
    });
    expect(await screen.findByText("Coffee Beans")).toBeInTheDocument();
    expect(container.querySelector('[aria-label="Loading"]')).toBeNull();

    // Relay results and database batches replace the product list while the
    // grid is already on screen. Record every node React adds meanwhile.
    const addedLoadingNodes: Node[] = [];
    const observer = new MutationObserver((records) => {
      records.forEach((record) =>
        record.addedNodes.forEach((node) => {
          if (
            node instanceof Element &&
            (node.matches('[aria-label="Loading"]') ||
              node.querySelector('[aria-label="Loading"]'))
          ) {
            addedLoadingNodes.push(node);
          }
        })
      );
    });
    observer.observe(container, { childList: true, subtree: true });

    const tea = {
      ...listing,
      id: "product-2",
      created_at: 2,
      tags: [
        ["d", "green-tea"],
        ["title", "Green Tea"],
        ["price", "8", "USD"],
        ["image", "https://example.com/tea.png"],
      ],
    } as NostrEvent;
    rerender(
      buildDisplayProducts({
        nostr,
        selectedSearch: "",
        productEvents: [listing, tea],
      })
    );

    expect(await screen.findByText("Green Tea")).toBeInTheDocument();
    observer.takeRecords().forEach((record) =>
      record.addedNodes.forEach((node) => {
        if (
          node instanceof Element &&
          (node.matches('[aria-label="Loading"]') ||
            node.querySelector('[aria-label="Loading"]'))
        ) {
          addedLoadingNodes.push(node);
        }
      })
    );
    observer.disconnect();
    expect(addedLoadingNodes).toHaveLength(0);
  });

  it("keeps loading while the web of trust filter waits for follows", async () => {
    renderDisplayProducts({
      nostr: { fetch: jest.fn().mockResolvedValue([]) },
      selectedSearch: "",
      productEvents: [listing],
      wotFilter: true,
      followsLoading: true,
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText("No products found...")).not.toBeInTheDocument();
  });

  it("links to the trusted listing when an untrusted seller uses the same title", async () => {
    renderDisplayProducts({
      nostr: { fetch: jest.fn().mockResolvedValue([]) },
      selectedSearch: "",
      productEvents: [
        { ...listing, id: "untrusted", pubkey: "untrusted-seller" },
        { ...listing, id: "trusted", pubkey: "trusted-seller" },
      ],
      wotFilter: true,
      followList: ["trusted-seller"],
      firstDegreeFollowsLength: 1,
    });

    expect(await screen.findByRole("link")).toHaveAttribute(
      "href",
      "/listing/Coffee-Beans-trusted-"
    );
  });

  it("still shows no products found when there are no products", async () => {
    renderDisplayProducts({
      nostr: { fetch: jest.fn().mockResolvedValue([]) },
      selectedSearch: "",
      productEvents: [],
    });

    expect(await screen.findByText("No products found...")).toBeInTheDocument();
  });

  it("filters My Listings by statusFilter, reports counts, and shows Clear filters when none match", async () => {
    const onMyListingsCountsChange = jest.fn();
    const onClearFilters = jest.fn();

    const activeEvent: NostrEvent = {
      ...listing,
      pubkey: "viewer-pubkey",
      id: "seller-active",
      created_at: 20,
      tags: [
        ["d", "active-mug"],
        ["title", "Active Mug"],
        ["price", "15", "USD"],
        ["status", "active"],
        ["image", "https://example.com/active.png"],
      ],
    };
    const hiddenEvent: NostrEvent = {
      ...listing,
      pubkey: "viewer-pubkey",
      id: "seller-hidden",
      created_at: 10,
      tags: [
        ["d", "hidden-mug"],
        ["title", "Hidden Mug"],
        ["price", "20", "USD"],
        ["visibility", "hidden"],
        ["image", "https://example.com/hidden.png"],
      ],
    };

    const { rerender } = render(
      buildDisplayProducts({
        nostr: { fetch: jest.fn().mockResolvedValue([]) },
        focusedPubkey: "viewer-pubkey",
        selectedSearch: "",
        productEvents: [activeEvent, hiddenEvent],
        isMyListings: true,
        statusFilter: "hidden",
        onMyListingsCountsChange,
        onClearFilters,
      })
    );

    expect(await screen.findByText("Hidden Mug")).toBeInTheDocument();
    expect(screen.queryByText("Active Mug")).not.toBeInTheDocument();
    expect(onMyListingsCountsChange).toHaveBeenCalledWith({
      all: 2,
      active: 1,
      sold: 0,
      hidden: 1,
      outdated: 0,
    });

    rerender(
      buildDisplayProducts({
        nostr: { fetch: jest.fn().mockResolvedValue([]) },
        focusedPubkey: "viewer-pubkey",
        selectedSearch: "",
        productEvents: [activeEvent, hiddenEvent],
        isMyListings: true,
        statusFilter: "sold",
        onMyListingsCountsChange,
        onClearFilters,
      })
    );

    expect(
      await screen.findByText("No listings match your filter.")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  it("does not match seller shop name when searching in My Listings", async () => {
    const mug: NostrEvent = {
      ...listing,
      pubkey: "viewer-pubkey",
      id: "seller-mug",
      created_at: 20,
      tags: [
        ["d", "mug-item"],
        ["title", "Ceramic Mug"],
        ["price", "15", "USD"],
        ["image", "https://example.com/mug.png"],
      ],
    };
    const shirt: NostrEvent = {
      ...listing,
      pubkey: "viewer-pubkey",
      id: "seller-shirt",
      created_at: 10,
      tags: [
        ["d", "shirt-item"],
        ["title", "Cotton Shirt"],
        ["price", "20", "USD"],
        ["image", "https://example.com/shirt.png"],
      ],
    };

    render(
      buildDisplayProducts({
        nostr: { fetch: jest.fn().mockResolvedValue([]) },
        focusedPubkey: "viewer-pubkey",
        selectedSearch: "mug",
        productEvents: [mug, shirt],
        shopData: new Map([
          ["viewer-pubkey", { content: { name: "Mug House" } } as ShopProfile],
        ]),
        isMyListings: true,
      })
    );

    expect(await screen.findByText("Ceramic Mug")).toBeInTheDocument();
    expect(screen.queryByText("Cotton Shirt")).not.toBeInTheDocument();
  });

  it("does not show No listings match your filter when no filter is active on My Listings", async () => {
    const cwOnly: NostrEvent = {
      ...listing,
      pubkey: "viewer-pubkey",
      id: "cw-only",
      tags: [
        ["d", "cw-item"],
        ["title", "Warned Item"],
        ["price", "15", "USD"],
        ["image", "https://example.com/cw.png"],
        ["content-warning", "nsfw"],
      ],
    };

    render(
      buildDisplayProducts({
        nostr: { fetch: jest.fn().mockResolvedValue([]) },
        focusedPubkey: "viewer-pubkey",
        selectedSearch: "",
        productEvents: [cwOnly],
        isMyListings: true,
        statusFilter: "all",
        onClearFilters: jest.fn(),
      })
    );

    expect(await screen.findByText("No products found...")).toBeInTheDocument();
    expect(
      screen.queryByText("No listings match your filter.")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Clear filters" })
    ).not.toBeInTheDocument();
  });

  it("keeps Marketplace saved page 3 after searching in My Listings", async () => {
    window.sessionStorage.clear();
    const nostr = { fetch: jest.fn().mockResolvedValue([]) };

    const manyProducts: NostrEvent[] = Array.from({ length: 85 }, (_, i) => {
      const num = String(i + 1).padStart(2, "0");
      return {
        ...listing,
        id: `product-${num}`,
        created_at: 1000 + i,
        tags: [
          ["d", `item-${num}`],
          ["title", `Listing ${num}`],
          ["price", "1000", "sats"],
          ["image", "https://example.com/item.png"],
        ],
      } as NostrEvent;
    });

    const marketplaceFirst = render(
      buildDisplayProducts({
        nostr,
        selectedSearch: "",
        productEvents: manyProducts,
      })
    );

    expect(
      await screen.findByText("Showing 1 to 42 of 85 products")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("3"));
    expect(
      await screen.findByText("Showing 85 to 85 of 85 products")
    ).toBeInTheDocument();
    marketplaceFirst.unmount();

    const myListingsMount = render(
      buildDisplayProducts({
        nostr,
        focusedPubkey: "viewer-pubkey",
        selectedSearch: "beans",
        productEvents: [{ ...listing, pubkey: "viewer-pubkey" }],
        isMyListings: true,
      })
    );
    expect(await screen.findByText("Coffee Beans")).toBeInTheDocument();
    myListingsMount.unmount();

    render(
      buildDisplayProducts({
        nostr,
        selectedSearch: "",
        productEvents: manyProducts,
      })
    );
    expect(
      await screen.findByText("Showing 85 to 85 of 85 products")
    ).toBeInTheDocument();
    expect(
      window.sessionStorage.getItem(STORAGE_KEYS.MARKETPLACE_PAGE_GENERAL)
    ).toBe("3");
  });
});

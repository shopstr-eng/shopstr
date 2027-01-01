import { memo, useState, useEffect, useContext, useMemo, useRef } from "react";
import { getSatoshiValue } from "@getalby/lightning-tools";
import { deleteEvent } from "@/utils/nostr/nostr-helper-functions";
import { NostrEvent } from "../utils/types/types";
import {
  ProductContext,
  ProfileMapContext,
  ShopMapContext,
  FollowsContext,
  RelaysContext,
  ReportsContext,
} from "../utils/context/context";
import ProductCard from "./utility-components/product-card";
import DisplayProductModal from "./display-product-modal";
import {
  HIDDEN_LISTINGS_PUBKEY,
  SHOPSTRBUTTONCLASSNAMES,
} from "@/utils/STATIC-VARIABLES";
import { Button, Pagination } from "@heroui/react";
import ShopstrSpinner from "./utility-components/shopstr-spinner";
import { useRouter } from "next/router";
import parseTags, {
  ProductData,
} from "@/utils/parsers/product-parser-functions";
import { parseZapsnagNote } from "@/utils/parsers/zapsnag-parser";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { getListingSlug } from "@/utils/url-slugs";
import {
  countMyListingsByStatus,
  getNip19SearchType,
  isProductDiscoverable,
  MyListingStatusCounts,
  MyListingStatusFilter,
  productMatchesStatusFilter,
  productSatisfiesAllFilters,
  ProductSortOption,
  sortProducts,
} from "@/utils/parsers/product-filter-helpers";
import { fetchNip50ProductSearch } from "@/utils/nostr/fetch-service";
import {
  dedupeProductEvents,
  getProductEventKey,
} from "@/utils/nostr/product-events";
import {
  getDirectFollowPubkeys,
  getListingReportSignal,
  summarizeReportEvents,
} from "@/utils/nostr/report-moderation";
import {
  createStorageKey,
  storage,
  STORAGE_KEY_PREFIXES,
  STORAGE_KEYS,
} from "@/utils/storage";
import { nip19 } from "nostr-tools";

const FIAT_RATE_QUOTE_AMOUNT = 1_000_000;

const DisplayProducts = ({
  focusedPubkey,
  selectedCategories,
  selectedLocation,
  selectedSearch,
  sortBy,
  isSortReady = true,
  statusFilter,
  wotFilter,
  isMyListings,
  setCategories,
  onFilteredProductsChange,
  onMyListingsCountsChange,
  onClearFilters,
  searchBarRef,
}: {
  focusedPubkey?: string;
  selectedCategories: Set<string>;
  selectedLocation: string;
  selectedSearch: string;
  sortBy?: ProductSortOption;
  isSortReady?: boolean;
  statusFilter?: MyListingStatusFilter;
  wotFilter?: boolean;
  isMyListings?: boolean;
  setCategories?: (categories: string[]) => void;
  onFilteredProductsChange?: (products: ProductData[]) => void;
  onMyListingsCountsChange?: (counts: MyListingStatusCounts) => void;
  onClearFilters?: () => void;
  searchBarRef?: React.RefObject<HTMLDivElement | null>;
}) => {
  const [productEvents, setProductEvents] = useState<ProductData[]>([]);
  const [isProductsLoading, setIsProductLoading] = useState(true);
  const [nip50ProductEvents, setNip50ProductEvents] = useState<NostrEvent[]>(
    []
  );
  const [isNip50SearchLoading, setIsNip50SearchLoading] = useState(false);
  const productEventContext = useContext(ProductContext);
  const profileMapContext = useContext(ProfileMapContext);
  const shopMapContext = useContext(ShopMapContext);
  const followsContext = useContext(FollowsContext);
  const reportsContext = useContext(ReportsContext);
  const relaysContext = useContext(RelaysContext);

  const sellerSearchContext = useMemo(
    () => ({
      profileData: profileMapContext?.profileData,
      shopData: shopMapContext?.shopData,
    }),
    [profileMapContext?.profileData, shopMapContext?.shopData]
  );
  const [focusedProduct, setFocusedProduct] = useState<ProductData>();
  const [showModal, setShowModal] = useState(false);

  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 42;
  const [filteredProducts, setFilteredProducts] = useState<ProductData[]>([]);
  // The product list the filters last ran on. Until the filters have run on
  // the current list, filteredProducts is stale and an empty result means
  // "not filtered yet", not "no products".
  const [filteredFrom, setFilteredFrom] = useState<ProductData[] | null>(null);
  const [totalPages, setTotalPages] = useState(1);
  const [isInitialized, setIsInitialized] = useState(false);
  const currencyRatesRef = useRef<Record<string, number>>({});
  const inFlightCurrenciesRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);
  const [satsPerUnitByCurrency, setSatsPerUnitByCurrency] = useState<
    Record<string, number>
  >({});
  const prevSortByRef = useRef<ProductSortOption | undefined>(sortBy);
  const wasSortReadyRef = useRef(isSortReady);
  const prevStatusFilterRef = useRef<MyListingStatusFilter | undefined>(
    statusFilter
  );

  const router = useRouter();

  const { nostr } = useContext(NostrContext);
  const { signer, pubkey: userPubkey } = useContext(SignerContext);
  const directFollowPubkeys = useMemo(
    () =>
      getDirectFollowPubkeys(
        followsContext.followList,
        followsContext.firstDegreeFollowsLength
      ),
    [followsContext.followList, followsContext.firstDegreeFollowsLength]
  );
  const reportSummaries = useMemo(
    () =>
      summarizeReportEvents({
        reportEvents: reportsContext.reportEvents,
        directFollowPubkeys,
        userPubkey,
      }),
    [reportsContext.reportEvents, directFollowPubkeys, userPubkey]
  );

  const searchRelaysKey = Array.from(
    new Set([
      ...(relaysContext.relayList || []),
      ...(relaysContext.readRelayList || []),
    ])
  )
    .filter(Boolean)
    .join("|");

  // Load saved page from session storage
  useEffect(() => {
    if (typeof window !== "undefined") {
      const storageKey = focusedPubkey
        ? createStorageKey(STORAGE_KEY_PREFIXES.MARKETPLACE_PAGE, focusedPubkey)
        : STORAGE_KEYS.MARKETPLACE_PAGE_GENERAL;
      const savedPage = parseInt(storage.getSessionItem(storageKey) ?? "", 10);
      // Without a saved page, start at 1 and not at the previous shop's page
      setCurrentPage(savedPage > 0 ? savedPage : 1);
      setIsInitialized(true);
    }
  }, [focusedPubkey]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (sortBy !== "price-asc" && sortBy !== "price-desc") return;
    if (!productEvents || productEvents.length === 0) return;

    const currenciesToFetch = Array.from(
      new Set(
        productEvents
          .map((product) => (product.currency || "").trim().toUpperCase())
          .filter(
            (currency) =>
              currency !== "" &&
              currency !== "SAT" &&
              currency !== "SATS" &&
              currency !== "BTC" &&
              currencyRatesRef.current[currency] === undefined &&
              !inFlightCurrenciesRef.current.has(currency)
          )
      )
    );

    if (currenciesToFetch.length === 0) return;

    currenciesToFetch.forEach((currency) => {
      inFlightCurrenciesRef.current.add(currency);
    });

    Promise.all(
      currenciesToFetch.map(async (currency) => {
        try {
          const sats = await getSatoshiValue({
            amount: FIAT_RATE_QUOTE_AMOUNT,
            currency,
          });
          const ratePerUnit =
            typeof sats === "number" && Number.isFinite(sats) && sats > 0
              ? sats / FIAT_RATE_QUOTE_AMOUNT
              : null;
          return ratePerUnit !== null && ratePerUnit > 0
            ? ([currency, ratePerUnit] as const)
            : null;
        } catch {
          return null;
        } finally {
          inFlightCurrenciesRef.current.delete(currency);
        }
      })
    ).then((entries) => {
      const nextRates: Record<string, number> = {};
      for (const entry of entries) {
        if (entry) {
          currencyRatesRef.current[entry[0]] = entry[1];
          nextRates[entry[0]] = entry[1];
        }
      }
      if (isMountedRef.current && Object.keys(nextRates).length > 0) {
        setSatsPerUnitByCurrency((prev) => ({ ...prev, ...nextRates }));
      }
    });
  }, [productEvents, sortBy]);
  useEffect(() => {
    const normalizedSearch = selectedSearch.trim();

    if (
      !normalizedSearch ||
      getNip19SearchType(normalizedSearch) ||
      !nostr ||
      typeof nostr.fetch !== "function"
    ) {
      setNip50ProductEvents([]);
      setIsNip50SearchLoading(false);
      return;
    }

    const relaysToSearch = searchRelaysKey ? searchRelaysKey.split("|") : [];

    let didCancel = false;
    setIsNip50SearchLoading(true);

    fetchNip50ProductSearch(nostr, relaysToSearch, normalizedSearch, {
      authors: focusedPubkey ? [focusedPubkey] : undefined,
    })
      .then(({ productEvents }) => {
        if (didCancel) return;
        setNip50ProductEvents(productEvents);
      })
      .catch((error) => {
        if (didCancel) return;
        setNip50ProductEvents([]);
        console.error("Failed to search products with NIP-50:", error);
      })
      .finally(() => {
        if (didCancel) return;
        setIsNip50SearchLoading(false);
      });

    return () => {
      didCancel = true;
    };
  }, [selectedSearch, focusedPubkey, nostr, searchRelaysKey]);

  useEffect(() => {
    if (!productEventContext) return;
    const hasProducts =
      productEventContext.productEvents &&
      productEventContext.productEvents.length > 0;
    const hasNip50Products = nip50ProductEvents.length > 0;
    const localEvents = [...(productEventContext.productEvents || [])].sort(
      (a, b) => b.created_at - a.created_at
    );
    const sourceProductEvents =
      selectedSearch.trim() && !getNip19SearchType(selectedSearch)
        ? dedupeProductEvents([...nip50ProductEvents, ...localEvents])
        : localEvents;

    if (hasProducts || hasNip50Products) {
      const parsedProductData: ProductData[] = [];
      sourceProductEvents.forEach((event) => {
        if (wotFilter) {
          if (!followsContext.isLoading && followsContext.followList) {
            const followList = followsContext.followList;
            if (followList.length > 0 && followList.includes(event.pubkey)) {
              let parsedData;
              if (event.kind === 1) {
                parsedData = parseZapsnagNote(event);
              } else {
                parsedData = parseTags(event);
              }
              if (parsedData) {
                parsedData.rawEvent = event;
                parsedProductData.push(parsedData);
              }
            }
          }
        } else {
          let parsedData;
          if (event.kind === 1) {
            parsedData = parseZapsnagNote(event);
          } else {
            parsedData = parseTags(event);
          }
          if (parsedData) parsedProductData.push(parsedData);
        }
      });
      setProductEvents(parsedProductData);
      // With the web of trust filter on, nothing matches until the follow
      // list has loaded, so keep loading instead of showing an empty result.
      const isWaitingForFollows =
        Boolean(wotFilter) && followsContext.isLoading;
      const displayCount = isMyListings
        ? parsedProductData.length
        : parsedProductData.filter(isProductDiscoverable).length;
      if (
        !isWaitingForFollows &&
        (displayCount >= itemsPerPage || !productEventContext.isLoading)
      ) {
        setIsProductLoading(false);
      }
    } else if (!productEventContext.isLoading) {
      setProductEvents([]);
      setIsProductLoading(false);
    }
  }, [
    productEventContext,
    wotFilter,
    nip50ProductEvents,
    selectedSearch,
    isMyListings,
    followsContext.followList,
    followsContext.isLoading,
  ]);

  useEffect(() => {
    if (focusedPubkey && setCategories) {
      const productCategories: string[] = [];
      productEvents.forEach((event) => {
        if (
          event.pubkey === focusedPubkey &&
          (isMyListings || isProductDiscoverable(event))
        ) {
          productCategories.push(...event.categories);
        }
      });
      setCategories(productCategories);
    }
  }, [productEvents, focusedPubkey, isMyListings, setCategories]);

  useEffect(() => {
    if (!productEvents || !isInitialized) return;
    if (!isSortReady) {
      wasSortReadyRef.current = false;
      return;
    }
    if (!wasSortReadyRef.current) {
      wasSortReadyRef.current = true;
      prevSortByRef.current = sortBy;
    }

    const baseFiltered = productEvents.filter((product) => {
      if (!isMyListings && !isProductDiscoverable(product)) return false;
      if (focusedPubkey && product.pubkey !== focusedPubkey) return false;
      if (
        !productSatisfiesAllFilters(product, {
          selectedCategories,
          selectedLocation,
          selectedSearch,
          sellerContext: isMyListings ? undefined : sellerSearchContext,
          includeInvalidPrices: isMyListings,
        })
      )
        return false;
      // Sellers must see all their own listings to edit or delete them.
      if (
        !isMyListings &&
        (!product.currency ||
          product.images.length === 0 ||
          product.contentWarning)
      ) {
        return false;
      }
      if (
        product.pubkey === HIDDEN_LISTINGS_PUBKEY &&
        userPubkey !== product.pubkey
      ) {
        return false;
      }
      return true;
    });

    if (isMyListings) {
      onMyListingsCountsChange?.(countMyListingsByStatus(baseFiltered));
    }

    const filtered =
      isMyListings && statusFilter && statusFilter !== "all"
        ? baseFiltered.filter((product) =>
            productMatchesStatusFilter(product, statusFilter)
          )
        : baseFiltered;

    const sorted = sortBy
      ? sortProducts(filtered, sortBy, satsPerUnitByCurrency)
      : filtered;

    setFilteredProducts(sorted);
    setFilteredFrom(productEvents);
    const newTotalPages = Math.max(1, Math.ceil(sorted.length / itemsPerPage));
    setTotalPages(newTotalPages);

    // Check if filter actually changed (not just from initialization)
    const lastFiltersStorageKey = isMyListings
      ? STORAGE_KEYS.MY_LISTINGS_LAST_FILTERS_REF
      : STORAGE_KEYS.LAST_FILTERS_REF;
    const prevFiltersRef = `${selectedSearch}-${selectedLocation}-${Array.from(
      selectedCategories
    ).join(",")}`;
    const currentFiltersRef = storage.getSessionItem(lastFiltersStorageKey);
    const sortChanged = prevSortByRef.current !== sortBy;
    prevSortByRef.current = sortBy;
    const statusFilterChanged = prevStatusFilterRef.current !== statusFilter;
    prevStatusFilterRef.current = statusFilter;

    if (
      (currentFiltersRef && currentFiltersRef !== prevFiltersRef) ||
      sortChanged ||
      statusFilterChanged
    ) {
      // Filters or sort changed, reset to page 1
      setCurrentPage(1);
      if (typeof window !== "undefined") {
        const storageKey = focusedPubkey
          ? createStorageKey(
              STORAGE_KEY_PREFIXES.MARKETPLACE_PAGE,
              focusedPubkey
            )
          : STORAGE_KEYS.MARKETPLACE_PAGE_GENERAL;
        storage.setSessionItem(storageKey, "1");
      }
    } else {
      // Current page exceeds total pages, go to last page
      setCurrentPage((page) => Math.min(page, newTotalPages));
    }

    storage.setSessionItem(lastFiltersStorageKey, prevFiltersRef);

    onFilteredProductsChange?.(sorted);
  }, [
    productEvents,
    selectedSearch,
    selectedLocation,
    selectedCategories,
    sortBy,
    statusFilter,
    isSortReady,
    satsPerUnitByCurrency,
    focusedPubkey,
    isMyListings,
    isInitialized,
    sellerSearchContext,
  ]);

  // Scroll effect only on page change
  useEffect(() => {
    // Skip initial render (currentPage === 1)
    if (currentPage === 1) return;

    const timer = requestAnimationFrame(() => {
      if (searchBarRef?.current) {
        searchBarRef.current.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
        window.scrollBy(0, -80); // Adjust for fixed header
      } else {
        window.scrollTo({
          top: 0,
          behavior: "smooth",
        });
      }
    });

    return () => cancelAnimationFrame(timer);
  }, [currentPage, searchBarRef]);

  const handleDelete = async (productId: string) => {
    try {
      // A relay search result may not have reached the product context yet.
      const product =
        productEventContext.productEvents.find(
          (event) => event.id === productId
        ) ?? nip50ProductEvents.find((event) => event.id === productId);
      // Unknown product: no kind, so deleteEvent leaves out the k tag.
      const kind = product?.kind;
      const dTag = product?.tags.find((tag) => tag[0] === "d")?.[1];
      // Only addressable kinds (30000-39999) have an address. Zapsnag notes are kind 1.
      const isAddressable = kind !== undefined && kind >= 30000 && kind < 40000;
      await deleteEvent(
        nostr!,
        signer!,
        [productId],
        kind,
        product && dTag && isAddressable
          ? [`${kind}:${product.pubkey}:${dTag}`]
          : []
      );
      productEventContext.removeDeletedProductEvent(productId);
      setNip50ProductEvents((prev) => prev.filter((e) => e.id !== productId));
    } catch {
      return;
    }
  };

  const handleToggleModal = () => {
    setShowModal(!showModal);
  };

  // With the trust filter on, productEvents only holds followed sellers.
  // Listing links need every seller's listings to tell apart two listings
  // with the same title.
  const allListings = useMemo(() => {
    if (!wotFilter) return productEvents;
    return (productEventContext.productEvents || [])
      .filter((event: NostrEvent) => event.kind !== 1)
      .map((event: NostrEvent) => parseTags(event))
      .filter(
        (product: ProductData | undefined): product is ProductData => !!product
      );
  }, [wotFilter, productEvents, productEventContext.productEvents]);

  const getProductHref = (product: ProductData) => {
    if (product.pubkey === userPubkey) {
      return null;
    }

    if (product.d === "zapsnag" || product.categories?.includes("zapsnag")) {
      return `/listing/${product.id}`;
    }

    const rawProductEvent = product.rawEvent;
    const isNip50SearchResult =
      rawProductEvent?.kind === 30402 &&
      nip50ProductEvents.some(
        (event: NostrEvent) =>
          event.kind === 30402 &&
          getProductEventKey(event) === getProductEventKey(rawProductEvent)
      );

    if (isNip50SearchResult) {
      const dTag = rawProductEvent.tags.find((tag) => tag[0] === "d")?.[1];
      if (dTag) {
        try {
          return `/listing/${nip19.naddrEncode({
            identifier: dTag,
            pubkey: rawProductEvent.pubkey,
            kind: rawProductEvent.kind,
          })}`;
        } catch {
          // Fall back to the slug path if this event cannot form a valid naddr.
        }
      }
    }

    const allParsed = allListings.filter(
      (productData) =>
        productData.d !== "zapsnag" &&
        !productData.categories?.includes("zapsnag")
    );

    const slug = getListingSlug(product, allParsed);
    if (slug) {
      return `/listing/${slug}`;
    }

    return `/listing/${product.id}`;
  };

  const onProductClick = (
    product: ProductData,
    e?: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>
  ) => {
    setFocusedProduct(product);
    if (product.pubkey === userPubkey) {
      e?.preventDefault();
      setShowModal(true);
    } else {
      setShowModal(false);
    }
  };

  const getCurrentPageProducts = () => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;

    return filteredProducts.slice(startIndex, endIndex);
  };

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    // Save to session storage
    if (typeof window !== "undefined") {
      const storageKey = focusedPubkey
        ? createStorageKey(STORAGE_KEY_PREFIXES.MARKETPLACE_PAGE, focusedPubkey)
        : STORAGE_KEYS.MARKETPLACE_PAGE_GENERAL;
      storage.setSessionItem(storageKey, page.toString());
    }
  };

  // Filters run in an effect, so for one render after the product list
  // changes, filteredProducts still holds the previous result. The list
  // changes often after the first load (database batches, relay results,
  // follows), so only treat this as loading while nothing is on screen yet.
  // Otherwise the spinner flashes above the grid on every refresh.
  const isFilteringPending = filteredFrom !== productEvents;
  const isLoadingProducts =
    isProductsLoading ||
    isNip50SearchLoading ||
    (isFilteringPending && filteredProducts.length === 0);
  const hasActiveFilter =
    selectedSearch.trim() !== "" ||
    selectedCategories.size > 0 ||
    selectedLocation.trim() !== "" ||
    (Boolean(statusFilter) && statusFilter !== "all");

  return (
    <>
      <div className="w-full md:pl-4">
        {!isMyListings && isLoadingProducts ? (
          <div className="mt-6 mb-6 flex items-center justify-center">
            <ShopstrSpinner />
          </div>
        ) : null}
        {filteredProducts.length > 0 && (
          <>
            <div className="grid max-w-full grid-cols-[repeat(auto-fill,minmax(280px,1fr))] justify-items-stretch gap-4 overflow-x-hidden">
              {getCurrentPageProducts().map(
                (productData: ProductData, index) => (
                  <ProductCard
                    key={productData.id + "-" + index}
                    productData={productData}
                    onProductClick={onProductClick}
                    href={getProductHref(productData)}
                    hydrateProfileFromRelays={Boolean(focusedPubkey)}
                    showListingVisibility={isMyListings}
                    reportSignal={getListingReportSignal(
                      productData,
                      reportSummaries
                    )}
                  />
                )
              )}
            </div>

            {totalPages > 1 && (
              <div className="mt-4 flex justify-center">
                <Pagination
                  total={totalPages}
                  page={currentPage}
                  onChange={handlePageChange}
                  showControls
                  classNames={{
                    cursor: "bg-purple-500",
                  }}
                />
              </div>
            )}

            <div className="text-light-text dark:text-dark-text mt-2 mb-6 text-center text-xs">
              Showing {(currentPage - 1) * itemsPerPage + 1} to{" "}
              {Math.min(filteredProducts.length, currentPage * itemsPerPage)} of{" "}
              {filteredProducts.length} products
            </div>
          </>
        )}
        {!isMyListings &&
          !isLoadingProducts &&
          filteredProducts.length === 0 && (
            <div className="mt-20 flex flex-grow items-center justify-center py-10">
              <div className="bg-light-fg dark:bg-dark-fg w-full max-w-lg rounded-lg p-8 text-center shadow-lg">
                <p className="text-light-text dark:text-dark-text text-3xl font-semibold">
                  No products found...
                </p>
                <p className="text-light-text dark:text-dark-text mt-4 text-lg">
                  Try changing your search or clearing some filters.
                </p>
              </div>
            </div>
          )}
        {isMyListings &&
          !isLoadingProducts &&
          filteredProducts.length === 0 &&
          hasActiveFilter && (
            <div className="mt-20 flex flex-grow items-center justify-center py-10">
              <div className="bg-light-fg dark:bg-dark-fg w-full max-w-lg rounded-lg p-8 text-center shadow-lg">
                <p className="text-light-text dark:text-dark-text text-3xl font-semibold">
                  No listings match your filter.
                </p>
                <p className="text-light-text dark:text-dark-text mt-4 text-lg">
                  Try adjusting your search or status filter.
                </p>
                {onClearFilters && (
                  <Button
                    className={`${SHOPSTRBUTTONCLASSNAMES} mt-6`}
                    onClick={onClearFilters}
                  >
                    Clear filters
                  </Button>
                )}
              </div>
            </div>
          )}
        {isMyListings &&
          !isProductsLoading &&
          !productEvents.some((product) => product.pubkey === userPubkey) && (
            <div className="mt-20 flex flex-grow items-center justify-center py-10">
              <div className="bg-light-fg dark:bg-dark-fg w-full max-w-lg rounded-lg p-8 text-center shadow-lg">
                <p className="text-light-text dark:text-dark-text text-3xl font-semibold">
                  No products found...
                </p>
                <p className="text-light-text dark:text-dark-text mt-4 text-lg">
                  Try adding a new listing!
                </p>
                <Button
                  className={`${SHOPSTRBUTTONCLASSNAMES} mt-6`}
                  onClick={() => router.push("?addNewListing")}
                >
                  Add Listing
                </Button>
              </div>
            </div>
          )}
      </div>
      {focusedProduct && (
        <DisplayProductModal
          productData={focusedProduct}
          showModal={showModal}
          handleModalToggle={handleToggleModal}
          handleDelete={handleDelete}
        />
      )}
    </>
  );
};

// The marketplace page re-renders on every search keystroke. Without memo, so
// does the whole product grid, which makes typing lag.
export default memo(DisplayProducts);

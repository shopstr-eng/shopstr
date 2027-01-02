import { nip19 } from "nostr-tools";
import type { ProductData } from "./product-parser-functions";

export const isProductDiscoverable = (
  product: Pick<ProductData, "visibility">
) => product.visibility !== "hidden";

export interface SellerSearchContext {
  profileData?: Map<
    string,
    {
      content?: { name?: unknown; display_name?: unknown; nip05?: unknown };
      nip05Verified?: boolean;
    }
  >;
  shopData?: Map<string, { content?: { name?: unknown } }>;
}

const getSellerSearchFields = (
  pubkey: string,
  sellerContext?: SellerSearchContext
): string[] => {
  if (!sellerContext) return [];
  const profile = sellerContext.profileData?.get(pubkey);
  const content = profile?.content;
  const shopName = sellerContext.shopData?.get(pubkey)?.content?.name;
  return [
    content?.name,
    content?.display_name,
    profile?.nip05Verified ? content?.nip05 : undefined,
    shopName,
  ].filter((v): v is string => typeof v === "string" && v.length > 0);
};

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Checks if a product satisfies the category filter. A category matches only
 * as a whole name, ignoring case, so "Art" does not match "Smart".
 * @param productData - The product to check.
 * @param selectedCategories - Set of selected category names.
 * @returns boolean
 */
export const productSatisfiesCategoryFilter = (
  productData: ProductData,
  selectedCategories: Set<string>
) => {
  if (selectedCategories.size === 0) return true;
  const normalize = (category: string) => category.trim().toLowerCase();
  const selected = new Set(Array.from(selectedCategories, normalize));
  return Boolean(
    productData?.categories?.some((category) =>
      selected.has(normalize(category))
    )
  );
};

/**
 * Checks if a product satisfies the location filter.
 * @param productData - The product to check.
 * @param selectedLocation - The selected location string.
 * @returns boolean
 */
export const productSatisfiesLocationFilter = (
  productData: ProductData,
  selectedLocation: string
) => {
  return !selectedLocation || productData.location === selectedLocation;
};

// Listings store sats as "sats", "SATS" or "SAT".
const normalizeSearchCurrency = (currency: string) => {
  const lower = currency.toLowerCase();
  return lower === "sat" ? "sats" : lower;
};

// Only a standalone identifier-shaped query uses NIP-19 lookup. Phrases
// containing these prefixes should still use ordinary listing search.
export const getNip19SearchType = (query: string) =>
  /^(naddr|npub)1[a-z0-9]+$/.exec(query.trim())?.[1];

/**
 * Checks if a product satisfies the search filter.
 * Supports Nip-19 addresses (naddr1, npub1) and text-based search in title/summary/seller metadata.
 * Also supports numeric price matching.
 * @param productData - The product to check.
 * @param selectedSearch - The search query string.
 * @param sellerContext - Optional seller profile/shop maps for matching seller names.
 * @returns boolean
 */
export const productSatisfiesSearchFilter = (
  productData: ProductData,
  selectedSearch: string,
  sellerContext?: SellerSearchContext
) => {
  const normalizedSearch = selectedSearch.trim();

  if (!normalizedSearch) return true;
  if (!productData.title) return false;

  const nip19SearchType = getNip19SearchType(normalizedSearch);

  // Handle Nip-19 naddr search
  if (nip19SearchType === "naddr") {
    try {
      const parsedNaddr = nip19.decode(normalizedSearch);
      if (parsedNaddr.type === "naddr") {
        return (
          productData.d === parsedNaddr.data.identifier &&
          productData.pubkey === parsedNaddr.data.pubkey
        );
      }
      return false;
    } catch {
      return false;
    }
  }

  // Handle Nip-19 npub search
  if (nip19SearchType === "npub") {
    try {
      const parsedNpub = nip19.decode(normalizedSearch);
      if (parsedNpub.type === "npub") {
        return parsedNpub.data === productData.pubkey;
      }
      return false;
    } catch {
      return false;
    }
  }

  try {
    const re = new RegExp(escapeRegExp(normalizedSearch), "i");

    // Match in title
    const titleMatch = productData.title.match(re);
    if (titleMatch && titleMatch.length > 0) return true;

    // Match in summary
    if (productData.summary) {
      const summaryMatch = productData.summary.match(re);
      if (summaryMatch && summaryMatch.length > 0) return true;
    }

    // Match seller profile/shop metadata
    if (
      getSellerSearchFields(productData.pubkey, sellerContext).some((field) =>
        re.test(field)
      )
    ) {
      return true;
    }

    // Match the price only when the whole query is a number, optionally
    // followed by the listing's currency ("25", "25 usd"). parseFloat alone
    // read "3d printer" as 3.
    const priceSearch = /^(\d+(?:\.\d+)?)\s*([a-z]{2,5})?$/i.exec(
      normalizedSearch
    );
    if (
      priceSearch &&
      Number(priceSearch[1]) === productData.price &&
      (!priceSearch[2] ||
        normalizeSearchCurrency(priceSearch[2]) ===
          normalizeSearchCurrency(productData.currency ?? ""))
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
};

/**
 * Checks if a product has a valid price (>= 1 in its currency).
 * Products with a price below 1 are considered invalid and hidden.
 * @param productData - The product to check.
 * @returns boolean
 */
export const productSatisfiesPriceFilter = (productData: ProductData) => {
  return Number(productData.price) >= 1;
};

/**
 * Orchestrates all individual filters for a product.
 */
export const productSatisfiesAllFilters = (
  productData: ProductData,
  filters: {
    selectedCategories: Set<string>;
    selectedLocation: string;
    selectedSearch: string;
    sellerContext?: SellerSearchContext;
    includeInvalidPrices?: boolean;
  }
) => {
  return (
    (filters.includeInvalidPrices ||
      productSatisfiesPriceFilter(productData)) &&
    productSatisfiesCategoryFilter(productData, filters.selectedCategories) &&
    productSatisfiesLocationFilter(productData, filters.selectedLocation) &&
    productSatisfiesSearchFilter(
      productData,
      filters.selectedSearch,
      filters.sellerContext
    )
  );
};

export type ProductSortOption =
  "newest" | "oldest" | "price-asc" | "price-desc" | "title-asc";

const SATS_PER_BTC = 100_000_000;

const getNormalizedCurrency = (currency?: string): string =>
  (currency || "").trim().toUpperCase();

const getSortablePriceInSats = (
  product: ProductData,
  satsPerUnitByCurrency?: Record<string, number>
): number | null => {
  const rawPrice = Number(product.price);
  if (!Number.isFinite(rawPrice)) return null;

  const currency = getNormalizedCurrency(product.currency);
  if (!currency || currency === "SAT" || currency === "SATS") {
    return rawPrice;
  }
  if (currency === "BTC") {
    return rawPrice * SATS_PER_BTC;
  }

  const rate = satsPerUnitByCurrency?.[currency];
  if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
    return rawPrice * rate;
  }

  return null;
};

const compareByPrice = (
  a: ProductData,
  b: ProductData,
  direction: "asc" | "desc",
  satsPerUnitByCurrency?: Record<string, number>
): number => {
  const aSats = getSortablePriceInSats(a, satsPerUnitByCurrency);
  const bSats = getSortablePriceInSats(b, satsPerUnitByCurrency);

  let diff = 0;
  if (aSats !== null && bSats !== null) {
    diff = direction === "asc" ? aSats - bSats : bSats - aSats;
  } else if (aSats !== null || bSats !== null) {
    // Keep convertible prices ahead of items still missing an exchange rate.
    return aSats === null ? 1 : -1;
  } else {
    // Prices in different currencies cannot be compared without a rate. Group
    // them by currency, otherwise the date tie-break below can put a dearer
    // listing above a cheaper one in the same currency.
    const byCurrency = getNormalizedCurrency(a.currency).localeCompare(
      getNormalizedCurrency(b.currency)
    );
    if (byCurrency !== 0) return byCurrency;
    const aRaw = Number(a.price) || 0;
    const bRaw = Number(b.price) || 0;
    diff = direction === "asc" ? aRaw - bRaw : bRaw - aRaw;
  }

  return diff !== 0 ? diff : (b.createdAt || 0) - (a.createdAt || 0);
};

/**
 * Returns a sorted copy of products without mutating the input array.
 */
export const sortProducts = (
  products: readonly ProductData[],
  sortBy: ProductSortOption = "newest",
  satsPerUnitByCurrency?: Record<string, number>
): ProductData[] => {
  const copy = [...products];

  return copy.sort((a, b) => {
    switch (sortBy) {
      case "oldest":
        return (a.createdAt || 0) - (b.createdAt || 0);
      case "price-asc":
        return compareByPrice(a, b, "asc", satsPerUnitByCurrency);
      case "price-desc":
        return compareByPrice(a, b, "desc", satsPerUnitByCurrency);
      case "title-asc": {
        const diff = (a.title || "").localeCompare(b.title || "");
        return diff !== 0 ? diff : (b.createdAt || 0) - (a.createdAt || 0);
      }
      case "newest":
      default:
        return (b.createdAt || 0) - (a.createdAt || 0);
    }
  });
};

export type MyListingStatus = "active" | "sold" | "hidden" | "outdated";
export type MyListingStatusFilter = "all" | MyListingStatus;

export interface MyListingStatusCounts {
  all: number;
  active: number;
  sold: number;
  hidden: number;
  outdated: number;
}

/**
 * Classifies a seller's listing into a single mutually exclusive status bucket
 * (hidden -> sold -> outdated -> active) so per-status counts sum to total.
 */
export const getMyListingStatus = (
  product: Pick<ProductData, "visibility" | "status" | "expiration">,
  nowSeconds = Math.floor(Date.now() / 1000)
): MyListingStatus => {
  if (product.visibility === "hidden") return "hidden";
  if (product.status === "sold") return "sold";
  if (product.expiration !== undefined && nowSeconds > product.expiration) {
    return "outdated";
  }
  return "active";
};

export const countMyListingsByStatus = (
  products: readonly Pick<
    ProductData,
    "visibility" | "status" | "expiration"
  >[],
  nowSeconds = Math.floor(Date.now() / 1000)
): MyListingStatusCounts => {
  const counts: MyListingStatusCounts = {
    all: products.length,
    active: 0,
    sold: 0,
    hidden: 0,
    outdated: 0,
  };

  for (const product of products) {
    counts[getMyListingStatus(product, nowSeconds)] += 1;
  }

  return counts;
};

export const productMatchesStatusFilter = (
  product: Pick<ProductData, "visibility" | "status" | "expiration">,
  statusFilter: MyListingStatusFilter = "all",
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean => {
  if (statusFilter === "all") return true;
  return getMyListingStatus(product, nowSeconds) === statusFilter;
};

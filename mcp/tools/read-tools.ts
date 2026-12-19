import { z } from "zod/v4";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  fetchProductByDTagAndPubkey,
  fetchProductByIdFromDb,
  getDbPool,
} from "@/utils/db/db-service";
import { normalizeDiscountCode } from "@/utils/discount-code";
import { buildPricingBlock } from "@/utils/parsers/product-tag-helpers";
import {
  parseProductEvent,
  parseProfileEvent,
  parseReviewEvent,
  type ProductResponse,
} from "@/utils/parsers/canonical-product-parser";
import { NostrEvent } from "@/utils/types/types";
import { registerTool } from "./register-tool";
import { ToolContext } from "../audit-log";
import { getTagValue } from "@/utils/nostr/tag-utils";

const DB_TIMEOUT_MS = 15_000;

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return Promise.race<T>([
    promise,
    new Promise<never>(
      (_, reject) =>
        (timeout = setTimeout(
          () => reject(new Error(`${label} timed out after ${ms}ms`)),
          ms
        ))
    ),
  ]).finally(() => {
    if (timeout) clearTimeout(timeout);
  });
}

function dbError(error: unknown, startTime: number) {
  const message = error instanceof Error ? error.message : "DB fetch failed";
  const isTimeout = message.includes("timed out after");

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: isTimeout ? "DB fetch timed out" : "DB fetch failed",
          code: isTimeout ? "TIMEOUT" : "DB_ERROR",
          _meta: {
            responseTimeMs: Date.now() - startTime,
            dataSource: "cached_db",
          },
        }),
      },
    ],
    isError: true,
  };
}

type DbEventRow = {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][] | string;
  content: string;
  sig: string;
};

function normalizeTags(tags: DbEventRow["tags"]): string[][] {
  if (Array.isArray(tags)) return tags;

  try {
    const parsed = JSON.parse(tags);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rowToNostrEvent(row: DbEventRow): NostrEvent {
  return {
    id: row.id,
    pubkey: row.pubkey,
    created_at: row.created_at,
    kind: row.kind,
    tags: normalizeTags(row.tags),
    content: row.content,
    sig: row.sig,
  };
}

const PRODUCT_PAGE_SIZE = 500;
// Most listings a filtered search reads in one query.
const SEARCH_SCAN_LIMIT = 100_000;

// With `sellerPubkey`, the limit applies to that seller's listings only, so
// they are found however many newer listings other sellers have.
async function fetchAllProductsFromDbStrict(
  sellerPubkey?: string,
  limit = PRODUCT_PAGE_SIZE,
  offset = 0
): Promise<NostrEvent[]> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query<DbEventRow>(
      `SELECT pe.id, pe.pubkey, pe.created_at, pe.kind,
              pe.tags, pe.content, pe.sig
       FROM (
         SELECT DISTINCT ON (p.pubkey, d.d_tag)
           p.id, p.pubkey, p.created_at, p.kind, p.tags, p.content, p.sig
         FROM product_events p,
         LATERAL (
           SELECT COALESCE(
             (SELECT elem->>1
              FROM jsonb_array_elements(p.tags) elem
              WHERE elem->>0 = 'd'
              LIMIT 1),
             p.id
           ) AS d_tag
         ) d
         WHERE p.kind = 30402
           ${sellerPubkey ? "AND p.pubkey = $3" : ""}
         ORDER BY p.pubkey, d.d_tag, p.created_at DESC
       ) pe
       ORDER BY pe.created_at DESC
       LIMIT $1 OFFSET $2`,
      sellerPubkey ? [limit, offset, sellerPubkey] : [limit, offset]
    );

    return result.rows.map(rowToNostrEvent);
  } finally {
    if (client) client.release();
  }
}

// Looks one listing up by event id, whatever its age (the product list query
// only covers the newest listings). As in that query, a superseded revision is
// not returned.
async function fetchCurrentProductByIdStrict(
  productId: string
): Promise<NostrEvent | null> {
  const requested = await fetchProductByIdFromDb(productId, { rethrow: true });
  if (!requested) return null;

  const dTag = getTagValue(requested.tags, "d");
  if (dTag === undefined) return requested;

  const latest = await fetchProductByDTagAndPubkey(dTag, requested.pubkey, {
    rethrow: true,
  });
  return latest && latest.id !== requested.id ? null : requested;
}

async function fetchAllProfilesFromDbStrict(): Promise<NostrEvent[]> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query<DbEventRow>(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM profile_events
       ORDER BY created_at DESC`
    );

    return result.rows.map(rowToNostrEvent);
  } finally {
    if (client) client.release();
  }
}

async function fetchProductByIdFromDbStrict(
  id: string
): Promise<NostrEvent | null> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query<DbEventRow>(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM product_events
       WHERE id = $1 AND kind = 30402
       LIMIT 1`,
      [id]
    );

    const row = result.rows[0];
    return row ? rowToNostrEvent(row) : null;
  } finally {
    if (client) client.release();
  }
}

// Shopstr reviews (NIP-85) use the d tag "a:30402:<seller>:<listing d tag>".
const PRODUCT_REVIEW_D_PREFIX = "a:30402:";

function productAddressOf(product: NostrEvent): string | null {
  const dTag = getTagValue(product.tags, "d");
  return dTag ? `30402:${product.pubkey}:${dTag}` : null;
}

function hasTagValue(event: NostrEvent, key: string, value: string): boolean {
  return event.tags.some((tag) => tag[0] === key && tag[1] === value);
}

function reviewIsForProduct(
  review: NostrEvent,
  productId: string,
  productAddress: string | null
): boolean {
  if (
    productAddress &&
    getTagValue(review.tags, "d") === `a:${productAddress}`
  ) {
    return true;
  }
  // Reviews published by older MCP versions only reference the event id.
  return hasTagValue(review, "e", productId);
}

function reviewIsForSeller(review: NostrEvent, sellerPubkey: string): boolean {
  const dTag = getTagValue(review.tags, "d");
  if (dTag?.startsWith(PRODUCT_REVIEW_D_PREFIX)) {
    const reviewedSeller = dTag
      .slice(PRODUCT_REVIEW_D_PREFIX.length)
      .split(":")[0];
    if (reviewedSeller === sellerPubkey) return true;
  }
  return hasTagValue(review, "p", sellerPubkey);
}

async function fetchReviewsFromDbStrict(): Promise<NostrEvent[]> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query<DbEventRow>(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM review_events
       WHERE kind = 31555
       ORDER BY created_at DESC`
    );

    return result.rows.map(rowToNostrEvent);
  } finally {
    if (client) client.release();
  }
}

async function validateDiscountCodeStrict(
  code: string,
  pubkey: string
): Promise<{ valid: boolean; discount_percentage?: number }> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query<{
      discount_percentage: number;
      expiration: number | null;
    }>(
      `SELECT discount_percentage, expiration
       FROM discount_codes
       WHERE UPPER(code) = $1 AND pubkey = $2
       ORDER BY (code = $1) DESC LIMIT 1`,
      [normalizeDiscountCode(code), pubkey]
    );

    if (result.rows.length === 0) return { valid: false };

    const { discount_percentage, expiration } = result.rows[0]!;
    if (expiration && Date.now() / 1000 > expiration) {
      return { valid: false };
    }

    return { valid: true, discount_percentage };
  } finally {
    if (client) client.release();
  }
}

// Sellers still see the listings they hid, so they can manage them.
function isVisibleTo(product: ProductResponse, viewerPubkey?: string): boolean {
  return product.visibility !== "hidden" || product.pubkey === viewerPubkey;
}

// Prices in different currencies can't share one range, so `priceRange` is only
// set when every priced listing uses the same currency. "USD" and "usd" count as
// one currency, reported as the first listing spells it.
function buildPriceRanges(products: ProductResponse[]) {
  const byCurrency = new Map<string, { currency: string; prices: number[] }>();
  for (const { price, currency } of products) {
    if (price === undefined || price <= 0) continue;
    const name = currency || "sats";
    const key = name.toLowerCase();
    const group = byCurrency.get(key) ?? { currency: name, prices: [] };
    group.prices.push(price);
    byCurrency.set(key, group);
  }
  const priceRanges = Array.from(byCurrency.values(), (group) => ({
    currency: group.currency,
    min: Math.min(...group.prices),
    max: Math.max(...group.prices),
    count: group.prices.length,
  }));
  const [first] = priceRanges;
  return {
    priceRanges,
    priceRange:
      first && priceRanges.length === 1
        ? { min: first.min, max: first.max, currency: first.currency }
        : null,
  };
}

function determinePaymentMethods(
  _sellerPubkey?: string,
  hasStripeConnect?: boolean
): string[] {
  const methods = ["lightning", "cashu"];
  if (hasStripeConnect) {
    methods.push("stripe");
  }
  return methods;
}

export function registerReadTools(server: McpServer, context?: ToolContext) {
  const reg = (
    name: string,
    description: string,
    inputSchema: any,
    cb: (args: any, extra: any) => any
  ) => registerTool(server, name, description, inputSchema, cb, context);

  reg(
    "search_products",
    "Search and filter products by category, location, price range, or keyword",
    {
      keyword: z
        .string()
        .optional()
        .describe("Search keyword to match against title or summary"),
      category: z
        .string()
        .optional()
        .describe("Filter by product category tag"),
      location: z.string().optional().describe("Filter by product location"),
      minPrice: z.number().optional().describe("Minimum price filter"),
      maxPrice: z.number().optional().describe("Maximum price filter"),
      currency: z
        .string()
        .optional()
        .describe("Filter by currency (e.g. 'USD', 'BTC')"),
      limit: z
        .number()
        .optional()
        .describe("Maximum number of results to return"),
    },
    async ({
      keyword,
      category,
      location,
      minPrice,
      maxPrice,
      currency,
      limit,
    }) => {
      const startTime = Date.now();
      try {
        // A filter can match a listing older than the newest page, so a
        // filtered search reads them all in one query. Paging would re-run
        // the "latest revision of each listing" query for every page.
        const hasFilter =
          Boolean(keyword || category || location || currency) ||
          minPrice !== undefined ||
          maxPrice !== undefined;
        const events = await withTimeout(
          fetchAllProductsFromDbStrict(
            undefined,
            hasFilter ? SEARCH_SCAN_LIMIT : PRODUCT_PAGE_SIZE
          ),
          DB_TIMEOUT_MS,
          "fetchAllProductsFromDb"
        );
        let products = events
          .map(parseProductEvent)
          .filter((p) => p.visibility !== "hidden");

        if (keyword) {
          const kw = keyword.toLowerCase();
          products = products.filter(
            (p) =>
              p.title.toLowerCase().includes(kw) ||
              p.summary.toLowerCase().includes(kw)
          );
        }

        if (category) {
          const cat = category.toLowerCase();
          products = products.filter((p) =>
            p.categories.some((c) => c.toLowerCase() === cat)
          );
        }

        if (location) {
          const loc = location.toLowerCase();
          products = products.filter((p) =>
            p.location.toLowerCase().includes(loc)
          );
        }

        if (currency) {
          const cur = currency.toLowerCase();
          products = products.filter((p) => p.currency?.toLowerCase() === cur);
        }

        if (minPrice !== undefined) {
          products = products.filter(
            (p) => p.price !== undefined && p.price >= minPrice
          );
        }

        if (maxPrice !== undefined) {
          products = products.filter(
            (p) => p.price !== undefined && p.price <= maxPrice
          );
        }

        if (limit) {
          products = products.slice(0, limit);
        }

        const latestTimestamp = products.reduce(
          (max, p) =>
            p.createdAt && Number(p.createdAt) > max
              ? Number(p.createdAt)
              : max,
          0
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  count: products.length,
                  products,
                  _meta: {
                    responseTimeMs: Date.now() - startTime,
                    dataSource: "cached_db",
                    dataFreshness: latestTimestamp
                      ? new Date(latestTimestamp * 1000).toISOString()
                      : null,
                    resultCount: products.length,
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return dbError(error, startTime);
      }
    }
  );

  reg(
    "get_product_details",
    "Get full details for a specific product by its event ID",
    {
      productId: z.string().describe("The product event ID"),
    },
    async ({ productId }) => {
      const startTime = Date.now();
      try {
        const event = await withTimeout(
          fetchCurrentProductByIdStrict(productId),
          DB_TIMEOUT_MS,
          "get_product_details DB fetch"
        );

        const product = event && parseProductEvent(event);
        if (!product || !isVisibleTo(product, context?.pubkey)) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "Product not found",
                  _meta: {
                    responseTimeMs: Date.now() - startTime,
                    dataSource: "cached_db",
                  },
                }),
              },
            ],
            isError: true,
          };
        }

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  ...product,
                  _meta: {
                    responseTimeMs: Date.now() - startTime,
                    dataSource: "cached_db",
                    dataFreshness: product.createdAt
                      ? new Date(Number(product.createdAt) * 1000).toISOString()
                      : null,
                    resultCount: 1,
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return dbError(error, startTime);
      }
    }
  );

  reg(
    "list_companies",
    "List all seller/shop profiles",
    {
      limit: z
        .number()
        .optional()
        .describe("Maximum number of results to return"),
    },
    async ({ limit }) => {
      const startTime = Date.now();
      try {
        const events = await withTimeout(
          fetchAllProfilesFromDbStrict(),
          DB_TIMEOUT_MS,
          "fetchAllProfilesFromDb"
        );
        const shopProfiles = events
          .filter((e) => e.kind === 30019)
          .map(parseProfileEvent);

        const results = limit ? shopProfiles.slice(0, limit) : shopProfiles;

        const latestTimestamp = results.reduce(
          (max, p) =>
            p.createdAt && Number(p.createdAt) > max
              ? Number(p.createdAt)
              : max,
          0
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  count: results.length,
                  companies: results,
                  _meta: {
                    responseTimeMs: Date.now() - startTime,
                    dataSource: "cached_db",
                    dataFreshness: latestTimestamp
                      ? new Date(latestTimestamp * 1000).toISOString()
                      : null,
                    resultCount: results.length,
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return dbError(error, startTime);
      }
    }
  );

  reg(
    "get_company_details",
    "Get a specific company's shop profile, their products, and reviews",
    {
      pubkey: z.string().describe("The seller's public key (hex)"),
    },
    async ({ pubkey }) => {
      const startTime = Date.now();
      let profileEvents: NostrEvent[];
      let productEvents: NostrEvent[];
      let reviewEvents: NostrEvent[];
      try {
        [profileEvents, productEvents, reviewEvents] = await withTimeout(
          Promise.all([
            fetchAllProfilesFromDbStrict(),
            fetchAllProductsFromDbStrict(pubkey),
            fetchReviewsFromDbStrict(),
          ]),
          DB_TIMEOUT_MS,
          "get_company_details DB fetch"
        );
      } catch (error) {
        return dbError(error, startTime);
      }

      const shopProfile = profileEvents
        .filter((e) => e.kind === 30019 && e.pubkey === pubkey)
        .map(parseProfileEvent)[0];

      const userProfile = profileEvents
        .filter((e) => e.kind === 0 && e.pubkey === pubkey)
        .map(parseProfileEvent)[0];

      const products = productEvents
        .filter((e) => e.pubkey === pubkey)
        .map(parseProductEvent)
        .filter((p) => isVisibleTo(p, context?.pubkey));

      const reviews = reviewEvents
        .filter((e) => reviewIsForSeller(e, pubkey))
        .map((event) => parseReviewEvent(event));

      if (!shopProfile && !userProfile) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                error: "Company not found",
                _meta: {
                  responseTimeMs: Date.now() - startTime,
                  dataSource: "cached_db",
                },
              }),
            },
          ],
          isError: true,
        };
      }

      const acceptedPaymentMethods = determinePaymentMethods(pubkey, false);

      const productsWithPricing = products.map((p) => ({
        ...p,
        // Canonical parsing owns pricing defaults; root MCP only layers the
        // DB-informed accepted payment methods when there is a valid price.
        ...(p.price !== undefined && {
          pricing: buildPricingBlock(
            p.price,
            p.currency ?? "sats",
            p.shippingType,
            p.shippingCost,
            1,
            acceptedPaymentMethods
          ),
        }),
      }));

      const freeShippingProducts = products.filter(
        (p) => p.shippingType === "Free" || p.shippingType === "Free/Pickup"
      );

      const allTimestamps = [
        ...products.map((p) => Number(p.createdAt) || 0),
        ...reviews.map((r) => Number(r.createdAt) || 0),
      ];
      const latestTimestamp = Math.max(...allTimestamps, 0);

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                shopProfile: shopProfile || null,
                userProfile: userProfile || null,
                products: {
                  count: productsWithPricing.length,
                  items: productsWithPricing,
                },
                reviews: { count: reviews.length, items: reviews },
                paymentInfo: {
                  acceptedPaymentMethods,
                  hasStripeConnect: false,
                  freeShippingAvailable: freeShippingProducts.length > 0,
                  freeShippingProductCount: freeShippingProducts.length,
                  ...buildPriceRanges(products),
                },
                _meta: {
                  responseTimeMs: Date.now() - startTime,
                  dataSource: "cached_db",
                  dataFreshness: latestTimestamp
                    ? new Date(latestTimestamp * 1000).toISOString()
                    : null,
                  resultCount: products.length + reviews.length,
                },
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  reg(
    "get_reviews",
    "Get reviews for a product or seller",
    {
      productId: z
        .string()
        .optional()
        .describe(
          "Product event ID to get reviews for. It is resolved to the product address the reviews point to."
        ),
      sellerPubkey: z
        .string()
        .optional()
        .describe("Seller public key to get all reviews for"),
    },
    async ({ productId, sellerPubkey }) => {
      const startTime = Date.now();
      if (!productId && !sellerPubkey) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                error: "Either productId or sellerPubkey is required",
                _meta: {
                  responseTimeMs: Date.now() - startTime,
                  dataSource: "cached_db",
                },
              }),
            },
          ],
          isError: true,
        };
      }

      try {
        const [reviewEvents, product] = await withTimeout(
          Promise.all([
            fetchReviewsFromDbStrict(),
            productId
              ? fetchProductByIdFromDbStrict(productId)
              : Promise.resolve(null),
          ]),
          DB_TIMEOUT_MS,
          "fetchCachedEvents"
        );
        const productAddress = product ? productAddressOf(product) : null;

        const reviews = reviewEvents
          .filter(
            (event) =>
              (!productId ||
                reviewIsForProduct(event, productId, productAddress)) &&
              (!sellerPubkey || reviewIsForSeller(event, sellerPubkey))
          )
          .map((event) => parseReviewEvent(event));

        const latestTimestamp = reviews.reduce(
          (max, r) =>
            r.createdAt && Number(r.createdAt) > max
              ? Number(r.createdAt)
              : max,
          0
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  count: reviews.length,
                  reviews,
                  _meta: {
                    responseTimeMs: Date.now() - startTime,
                    dataSource: "cached_db",
                    dataFreshness: latestTimestamp
                      ? new Date(latestTimestamp * 1000).toISOString()
                      : null,
                    resultCount: reviews.length,
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return dbError(error, startTime);
      }
    }
  );

  reg(
    "check_discount_code",
    "Validate a discount code for a specific seller",
    {
      code: z.string().describe("The discount code to validate"),
      sellerPubkey: z.string().describe("The seller's public key"),
    },
    async ({ code, sellerPubkey }) => {
      const startTime = Date.now();
      try {
        const result = await withTimeout(
          validateDiscountCodeStrict(code, sellerPubkey),
          DB_TIMEOUT_MS,
          "validateDiscountCode"
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  ...result,
                  _meta: {
                    responseTimeMs: Date.now() - startTime,
                    dataSource: "cached_db",
                    resultCount: 1,
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return dbError(error, startTime);
      }
    }
  );

  reg(
    "get_storefront",
    "Look up a seller's storefront by shop slug or pubkey. Returns storefront configuration, products, and shop profile for rendering a seller's standalone shop page.",
    {
      slug: z
        .string()
        .optional()
        .describe(
          "Shop URL slug (e.g. 'fresh-farm' for shopstr.market/shop/fresh-farm)"
        ),
      pubkey: z
        .string()
        .optional()
        .describe("Seller's public key (hex). Use if slug is not known."),
    },
    async ({ slug, pubkey }) => {
      const startTime = Date.now();

      if (!slug && !pubkey) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                error: "Either slug or pubkey is required",
                _meta: {
                  responseTimeMs: Date.now() - startTime,
                  dataSource: "cached_db",
                },
              }),
            },
          ],
          isError: true,
        };
      }

      try {
        let resolvedPubkey = pubkey;

        if (slug && !pubkey) {
          const dbPool = getDbPool();
          const slugResult = (await withTimeout(
            dbPool.query("SELECT pubkey FROM shop_slugs WHERE slug = $1", [
              slug.toLowerCase(),
            ]),
            DB_TIMEOUT_MS,
            "shop_slugs query"
          )) as { rows: { pubkey: string }[] };
          if (slugResult.rows.length === 0) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({
                    error: `Shop with slug '${slug}' not found`,
                    _meta: {
                      responseTimeMs: Date.now() - startTime,
                      dataSource: "cached_db",
                    },
                  }),
                },
              ],
              isError: true,
            };
          }
          resolvedPubkey = slugResult.rows[0]!.pubkey;
        }

        const [profileEvents, productEvents] = await withTimeout(
          Promise.all([
            fetchAllProfilesFromDbStrict(),
            fetchAllProductsFromDbStrict(resolvedPubkey),
          ]),
          DB_TIMEOUT_MS,
          "get_storefront profiles+products fetch"
        );

        const shopProfile = profileEvents
          .filter((e) => e.kind === 30019 && e.pubkey === resolvedPubkey)
          .map(parseProfileEvent)[0];

        const userProfile = profileEvents
          .filter((e) => e.kind === 0 && e.pubkey === resolvedPubkey)
          .map(parseProfileEvent)[0];

        if (!shopProfile && !userProfile) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "Seller not found",
                  _meta: {
                    responseTimeMs: Date.now() - startTime,
                    dataSource: "cached_db",
                  },
                }),
              },
            ],
            isError: true,
          };
        }

        const products = productEvents
          .filter((e) => e.pubkey === resolvedPubkey)
          .map(parseProductEvent)
          .filter((p) => isVisibleTo(p, context?.pubkey));

        const productsWithPricing = products.map((p) => ({
          ...p,
          ...(p.price !== undefined && {
            pricing: buildPricingBlock(
              p.price,
              p.currency ?? "sats",
              p.shippingType,
              p.shippingCost,
              1,
              ["lightning", "cashu"]
            ),
          }),
        }));

        const storefront = (shopProfile as any)?.storefront || {};

        let customDomain = null;
        const dbPool = getDbPool();
        const domainResult = (await withTimeout(
          dbPool.query(
            "SELECT domain, verified FROM custom_domains WHERE pubkey = $1",
            [resolvedPubkey!]
          ),
          DB_TIMEOUT_MS,
          "custom_domains query"
        )) as { rows: { domain: string; verified: boolean }[] };
        if (domainResult.rows.length > 0) {
          customDomain = {
            domain: domainResult.rows[0]!.domain,
            verified: domainResult.rows[0]!.verified,
          };
        }

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  pubkey: resolvedPubkey,
                  shopProfile: shopProfile || null,
                  userProfile: userProfile || null,
                  storefront: {
                    ...storefront,
                    storefrontUrl: storefront.shopSlug
                      ? `/shop/${storefront.shopSlug}`
                      : null,
                    customDomain,
                  },
                  products: {
                    count: productsWithPricing.length,
                    items: productsWithPricing,
                  },
                  paymentInfo: {
                    acceptedPaymentMethods: determinePaymentMethods(
                      resolvedPubkey || "",
                      false
                    ),
                    hasStripeConnect: false,
                  },
                  _meta: {
                    responseTimeMs: Date.now() - startTime,
                    dataSource: "cached_db",
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return dbError(error, startTime);
      }
    }
  );
}

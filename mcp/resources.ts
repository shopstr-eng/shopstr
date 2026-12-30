import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  fetchProductPageFromDb,
  fetchProductStatsFromDb,
} from "@/utils/db/db-service";
import {
  getEffectiveShippingCost,
  parseShippingFromTags,
} from "@/utils/parsers/product-tag-helpers";
import { NostrEvent } from "@/utils/types/types";
import { getTagValue, getAllTagValues } from "@/utils/nostr/tag-utils";

function buildCatalogEntry(event: NostrEvent) {
  const tags = event.tags || [];
  const priceTag = tags.find((t) => t[0] === "price");
  const parsedShipping = parseShippingFromTags(tags);

  const price = priceTag ? Number(priceTag[1]) : 0;
  const currency = priceTag ? priceTag[2] || "" : "";
  const shippingType = parsedShipping?.shippingType;
  const shippingCost = parsedShipping?.shippingCost;
  const effectiveShippingCost = getEffectiveShippingCost(
    shippingType,
    shippingCost
  );
  const shippingCostForTotal = effectiveShippingCost ?? 0;

  return {
    id: event.id,
    pubkey: event.pubkey,
    title: getTagValue(tags, "title") || "",
    summary: getTagValue(tags, "summary") || "",
    categories: getAllTagValues(tags, "t"),
    location: getTagValue(tags, "location") || "",
    price,
    currency,
    pricing: {
      amount: price,
      currency: currency || "sats",
      unit: "per item",
      shippingCost: effectiveShippingCost,
      shippingType: shippingType || "N/A",
      totalEstimate: price + shippingCostForTotal,
      paymentMethods: ["lightning", "cashu"],
    },
  };
}

const CATALOG_URI = "shopstr://catalog/products";
const CATALOG_PAGE_SIZE = 500;

// A cursor names the last listing of a page: "<created_at>_<event id>".
function parseCatalogCursor(cursor: string) {
  const [, createdAt, id] = /^(\d{1,15})_(.+)$/.exec(cursor) ?? [];
  if (!createdAt || !id) {
    throw new McpError(ErrorCode.InvalidParams, "Invalid catalog cursor");
  }
  return { createdAt: Number(createdAt), id };
}

// Database errors are logged here and not sent to the client.
async function fetchCatalogData(after?: { createdAt: number; id: string }) {
  try {
    return await Promise.all([
      // The one extra row shows whether another page follows.
      fetchProductPageFromDb(CATALOG_PAGE_SIZE + 1, after),
      fetchProductStatsFromDb({ rethrow: true }),
    ]);
  } catch (error) {
    console.error("Failed to read the product catalog:", error);
    throw new McpError(
      ErrorCode.InternalError,
      "Unable to read the product catalog"
    );
  }
}

async function readCatalogPage(uri: string, cursor?: string) {
  const after = cursor === undefined ? undefined : parseCatalogCursor(cursor);
  const [events, stats] = await fetchCatalogData(after);

  const page = events.slice(0, CATALOG_PAGE_SIZE);
  const last = page[page.length - 1];
  const nextCursor =
    events.length > CATALOG_PAGE_SIZE && last
      ? `${last.created_at}_${last.id}`
      : null;
  // Hidden listings are dropped after the cursor is taken from the full page, so
  // paging still moves past them.
  const catalog = page
    .filter(
      ({ tags }) =>
        getTagValue(tags || [], "visibility")?.toLowerCase() !== "hidden"
    )
    .map(buildCatalogEntry);

  return {
    contents: [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(
          {
            count: catalog.length,
            total: stats.count,
            pageSize: CATALOG_PAGE_SIZE,
            nextCursor,
            products: catalog,
          },
          null,
          2
        ),
      },
    ],
  };
}

export function registerResources(server: McpServer) {
  server.resource(
    "product-catalog",
    CATALOG_URI,
    {
      description: `All listings, newest first, ${CATALOG_PAGE_SIZE} per page. Read ${CATALOG_URI}?cursor=<nextCursor> for the next page.`,
      mimeType: "application/json",
    },
    async () => readCatalogPage(CATALOG_URI)
  );

  server.resource(
    "product-catalog-page",
    new ResourceTemplate(`${CATALOG_URI}{?cursor}`, { list: undefined }),
    {
      description: "A later page of the product catalog",
      mimeType: "application/json",
    },
    async (uri, { cursor }) => readCatalogPage(uri.toString(), String(cursor))
  );
}

import { StorefrontColorScheme } from "@/utils/types/types";
import parseTags, {
  type ProductData,
} from "@/utils/parsers/product-parser-functions";
import { isProductDiscoverable } from "@/utils/parsers/product-filter-helpers";
import ProductCard from "@/components/utility-components/product-card";
import { getListingSlug } from "@/utils/url-slugs";
import useListingReportSignal from "@/components/utility-components/use-listing-report-signal";
import ListingReportGuard, {
  ListingReportChip,
} from "@/components/utility-components/listing-report-guard";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { useContext, useMemo, useState } from "react";
import { ProductContext } from "@/utils/context/context";
import { Pagination } from "@heroui/react";
import { getNavTextColor } from "@/utils/storefront-colors";
import RestrictedMedia from "@/components/age-restriction/restricted-media";

interface StorefrontProductGridProps {
  products: ProductData[];
  limit?: number;
  layout: "grid" | "list" | "featured";
  colors: StorefrontColorScheme;
}

const ITEMS_PER_PAGE = 24;

export default function StorefrontProductGrid({
  products,
  limit,
  layout,
  colors,
}: StorefrontProductGridProps) {
  const reportSignalFor = useListingReportSignal();
  const { pubkey } = useContext(SignerContext);
  const [currentPage, setCurrentPage] = useState(1);
  const { productEvents } = useContext(ProductContext);

  // Listing links need every seller's listings, not only this shop's, to
  // tell apart two listings with the same title.
  const allListings = useMemo(
    () =>
      productEvents
        .filter((event) => event.kind !== 1)
        .map(parseTags)
        .filter((p): p is ProductData => p !== undefined),
    [productEvents]
  );

  const publicProducts = products.filter(isProductDiscoverable);
  const catalog = limit ? publicProducts.slice(0, limit) : publicProducts;
  const totalPages = Math.ceil(catalog.length / ITEMS_PER_PAGE);
  const page = Math.min(currentPage, totalPages || 1);
  const startIndex = (page - 1) * ITEMS_PER_PAGE;
  const visibleProducts = catalog.slice(
    startIndex,
    startIndex + ITEMS_PER_PAGE
  );

  const featuredProduct = layout === "featured" ? catalog[0] : undefined;
  const featuredSignal = featuredProduct && reportSignalFor(featuredProduct);
  const remainingProducts =
    featuredProduct && page === 1 ? visibleProducts.slice(1) : visibleProducts;

  if (catalog.length === 0) {
    return (
      <div id="products" className="py-16 text-center">
        <p className="text-lg opacity-50">No products available yet.</p>
      </div>
    );
  }

  return (
    <div id="products">
      {layout === "featured" && featuredProduct && featuredSignal && (
        <div
          className="mb-8 overflow-hidden rounded-xl border-2"
          style={{ borderColor: colors.primary + "33" }}
        >
          <ListingReportGuard
            key={`${pubkey}:${featuredProduct.id}:${featuredSignal.level}`}
            reportSignal={featuredSignal}
          >
            <div className="md:flex">
              {featuredProduct.images && featuredProduct.images.length > 0 && (
                <div className="md:w-1/2">
                  <RestrictedMedia
                    product={featuredProduct}
                    className="h-64 md:h-full"
                  >
                    <img
                      src={featuredProduct.images[0]}
                      alt={featuredProduct.title}
                      className="h-64 w-full object-cover md:h-full"
                    />
                  </RestrictedMedia>
                </div>
              )}
              <div className="flex flex-col justify-center p-8 md:w-1/2">
                <span
                  className="mb-2 text-sm font-semibold tracking-wider uppercase"
                  style={{ color: colors.accent }}
                >
                  Featured
                </span>
                {featuredSignal.level !== "none" && (
                  <div className="mb-2 flex items-center gap-2">
                    <ListingReportChip signal={featuredSignal} />
                  </div>
                )}
                <h2 className="text-2xl font-bold md:text-3xl">
                  {featuredProduct.title}
                </h2>
                {featuredProduct.summary && (
                  <p className="mt-3 opacity-70">{featuredProduct.summary}</p>
                )}
                <div className="mt-4">
                  <span
                    className="text-2xl font-bold"
                    style={{ color: colors.accent }}
                  >
                    {featuredProduct.currency === "sat" ||
                    featuredProduct.currency === "sats"
                      ? `${featuredProduct.totalCost} sats`
                      : `${featuredProduct.totalCost} ${
                          featuredProduct.currency?.toUpperCase() || "USD"
                        }`}
                  </span>
                </div>
                <a
                  href={`/listing/${getListingSlug(featuredProduct, allListings)}`}
                  className="mt-6 inline-block rounded-lg px-6 py-3 text-center font-bold transition-transform hover:-translate-y-0.5"
                  style={{
                    backgroundColor: colors.primary,
                    color: colors.secondary,
                  }}
                >
                  View Product
                </a>
              </div>
            </div>
          </ListingReportGuard>
        </div>
      )}

      <div
        className={
          layout === "list"
            ? "flex flex-col gap-4"
            : "grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3"
        }
      >
        {remainingProducts.map((product) => {
          const slug = getListingSlug(product, allListings);
          const href = `/listing/${slug}`;
          return (
            <div key={product.id || product.d}>
              <ProductCard
                productData={product}
                href={href}
                reportSignal={reportSignalFor(product)}
              />
            </div>
          );
        })}
      </div>

      {totalPages > 1 && (
        <div className="mt-8 flex justify-center">
          <Pagination
            total={totalPages}
            page={page}
            onChange={setCurrentPage}
            showControls
            classNames={{
              cursor: `font-bold ${
                getNavTextColor(colors.accent) === "#1a1a1a"
                  ? "text-gray-900"
                  : "text-white"
              }`,
            }}
            style={{
              // @ts-expect-error CSS custom property for HeroUI theme color
              "--heroui-primary": colors.accent,
            }}
          />
        </div>
      )}
    </div>
  );
}

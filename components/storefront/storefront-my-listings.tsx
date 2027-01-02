import { StorefrontColorScheme } from "@/utils/types/types";
import { useContext, useMemo } from "react";
import { ProductContext } from "@/utils/context/context";
import parseTags, {
  ProductData,
} from "@/utils/parsers/product-parser-functions";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import useListingReportSignal from "@/components/utility-components/use-listing-report-signal";
import ProductCard from "@/components/utility-components/product-card";
import { getListingSlug } from "@/utils/url-slugs";
import {
  isProductDiscoverable,
  productSatisfiesPriceFilter,
} from "@/utils/parsers/product-filter-helpers";

interface StorefrontMyListingsProps {
  shopPubkey: string;
  colors: StorefrontColorScheme;
}

export default function StorefrontMyListings({
  shopPubkey,
  colors,
}: StorefrontMyListingsProps) {
  const reportSignalFor = useListingReportSignal();
  const productContext = useContext(ProductContext);
  const { pubkey: viewerPubkey, isLoggedIn } = useContext(SignerContext);

  // Listing links need every seller's listings, not only this shop's, to
  // tell apart two listings with the same title.
  const allListings = useMemo(
    () =>
      productContext.productEvents
        .filter((event) => event.kind !== 1)
        .map(parseTags)
        .filter(
          (p: ProductData | undefined): p is ProductData => p !== undefined
        ),
    [productContext.productEvents]
  );

  const sellerProducts = useMemo(() => {
    if (!shopPubkey) return [];
    return allListings
      .filter((product) => product.pubkey === shopPubkey)
      .filter(productSatisfiesPriceFilter);
  }, [shopPubkey, allListings]);

  const isOwner = isLoggedIn && viewerPubkey === shopPubkey;
  const visibleProducts = isOwner
    ? sellerProducts
    : sellerProducts.filter(isProductDiscoverable);

  return (
    <div
      className="min-h-screen"
      style={{ backgroundColor: colors.background }}
    >
      <div className="mx-auto max-w-6xl px-4 py-8">
        <h1
          className="font-heading mb-6 text-3xl font-bold"
          style={{ color: colors.text }}
        >
          My Listings
        </h1>
        {visibleProducts.length === 0 ? (
          <p className="text-lg opacity-50">No listings yet.</p>
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {visibleProducts.map((product) => {
              const slug = getListingSlug(product, allListings);
              return (
                <ProductCard
                  key={product.id || product.d}
                  productData={product}
                  href={`/listing/${slug}`}
                  showListingVisibility={isOwner}
                  reportSignal={isOwner ? undefined : reportSignalFor(product)}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

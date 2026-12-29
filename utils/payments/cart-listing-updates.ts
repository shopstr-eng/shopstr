import {
  parseTags,
  type ProductData,
} from "@/utils/parsers/product-parser-functions";
import {
  computeListingUnitPricing,
  getStockUnits,
  PricingValidationError,
} from "@/utils/payments/listing-pricing";
import type { NostrEvent } from "@/utils/types/types";

export const CART_LISTINGS_CHANGED = "cart_listings_changed";

export type CartListingUpdate = {
  productId: string;
  event: NostrEvent;
};

export function refreshCartListings(
  cart: ProductData[],
  updates: CartListingUpdate[],
  quantities: Record<string, number>
) {
  const updatesById = new Map(
    updates.map((update) => [update.productId, update.event])
  );
  const existingIds = new Set(cart.map((product) => product.id));
  const refreshedQuantities = { ...quantities };
  const needsReview = new Map<string, { href: string; message: string }>();

  const products = cart.map((product) => {
    const event = updatesById.get(product.id);
    if (!event) return product;

    const latest = parseTags(event);
    if (!latest || latest.pubkey !== product.pubkey || latest.d !== product.d) {
      throw new Error("Could not verify the updated listing.");
    }

    const href = `/listing/${encodeURIComponent(latest.id)}`;
    if (existingIds.has(latest.id)) {
      needsReview.set(product.id, {
        href,
        message:
          "The updated listing is already in your cart. Remove this older copy to continue.",
      });
      return product;
    }

    const quantity = quantities[product.id] ?? product.selectedQuantity ?? 1;
    const { selectedSize, selectedVolume, selectedWeight, selectedBulkOption } =
      product;

    try {
      const { unitPrice, currency } = computeListingUnitPricing(
        latest,
        product
      );
      // The pricing helper validates the priced option. Other selected options
      // still need to exist because they appear in the order sent to the seller.
      if (
        (selectedVolume && !latest.volumes?.includes(selectedVolume)) ||
        (selectedWeight && !latest.weights?.includes(selectedWeight))
      ) {
        throw new PricingValidationError("A selected option is unavailable");
      }

      const stock = selectedSize
        ? latest.sizeQuantities?.get(selectedSize)
        : latest.quantity;
      if (
        stock !== undefined &&
        getStockUnits(quantity, selectedBulkOption) > stock
      ) {
        throw new PricingValidationError("The quantity is no longer available");
      }

      existingIds.add(latest.id);
      delete refreshedQuantities[product.id];
      refreshedQuantities[latest.id] = quantity;
      return {
        ...latest,
        currency,
        selectedQuantity: quantity,
        selectedSize,
        selectedVolume,
        selectedWeight,
        selectedBulkOption,
        ...(selectedBulkOption && selectedBulkOption !== 1
          ? { bulkPrice: unitPrice }
          : selectedVolume
            ? { volumePrice: unitPrice }
            : selectedWeight
              ? { weightPrice: unitPrice }
              : {}),
      };
    } catch (error) {
      if (!(error instanceof PricingValidationError)) throw error;
      needsReview.set(product.id, {
        href,
        message: `${error.message}. Remove this item and check the updated listing.`,
      });
      return product;
    }
  });

  return { products, quantities: refreshedQuantities, needsReview };
}

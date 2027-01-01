import {
  buildShippingAdjustedProductTotals,
  cartHasMixedShippingWithPickup,
  CartOrderFormType,
  computeProductPricing,
  computeSellerFreeShippingStatus,
  getCartShippingPredicate,
  getCartUnitShippingCost,
  getFreeShippingThresholdsToConvert,
  ProductQuantities,
  ProductShippingTypes,
  ProductTotalsInSats,
  ShippingCostsInSats,
  ShippingPickupPreference,
  ShopProfileFreeShippingContent,
  sumProductTotalsInSats,
} from "@/utils/cart-totals";
import {
  computeListingUnitPricing,
  getAllowedFormTypes,
  getAvailableStock,
  getStockUnits,
  parseSelectedBulkOption,
  PricingValidationError,
} from "@/utils/payments/listing-pricing";
import { resolveLatestListing } from "@/utils/payments/listing-resolution";
import { validateDiscountCode } from "@/utils/db/db-service";
import {
  convertCartAmountToSats,
  fetchShopFreeShippingContent,
  convertFreeShippingThresholdsToSats,
} from "@/utils/payments/server-shipping";
import { toCashuMintAmountSats } from "@/utils/cashu/payment-amount";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import type { CartListingUpdate } from "@/utils/payments/cart-listing-updates";
import {
  buildInventoryItemFromProduct,
  type InventoryItemInput,
} from "@/utils/db/inventory-service";

const MAX_CART_ITEMS = 50;
const MAX_ITEM_QUANTITY = 10000;

export class CartListingsChangedError extends Error {
  constructor(public readonly updates: CartListingUpdate[]) {
    super("A listing in your cart changed. Review your cart before paying.");
    this.name = "CartListingsChangedError";
  }
}

export type CartQuoteItemRequest = {
  productId?: string;
  quantity?: number;
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number | string;
};

export type CartPricingRequest = {
  items: CartQuoteItemRequest[];
  formType: CartOrderFormType;
  shippingPickupPreference?: ShippingPickupPreference;
  discountCodes?: Record<string, string>;
};

export type CartPricingResult = {
  /** Final invoice amount in sats; always equals the sum of `breakdown`. */
  amount: number;
  /** Shipping-adjusted per-product totals in sats, keyed by product id. */
  breakdown: ProductTotalsInSats;
  /** Validated per-seller discount percentages, keyed by seller pubkey. */
  appliedDiscounts: Record<string, number>;
};

type NormalizedCartItem = {
  productId: string;
  quantity: number;
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number;
};

function normalizeCartItems(items: unknown): NormalizedCartItem[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw new PricingValidationError("Cart is empty");
  }
  if (items.length > MAX_CART_ITEMS) {
    throw new PricingValidationError("Cart has too many items");
  }

  const seen = new Set<string>();
  return items.map((raw) => {
    const item = raw as CartQuoteItemRequest;
    if (!item?.productId || typeof item.productId !== "string") {
      throw new PricingValidationError("Cart item is missing a product id");
    }
    if (seen.has(item.productId)) {
      throw new PricingValidationError("Cart contains duplicate products");
    }
    seen.add(item.productId);

    const quantity = item.quantity ?? 1;
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_ITEM_QUANTITY
    ) {
      throw new PricingValidationError("Invalid quantity for cart item");
    }

    return {
      productId: item.productId,
      quantity,
      selectedSize: item.selectedSize || undefined,
      selectedVolume: item.selectedVolume || undefined,
      selectedWeight: item.selectedWeight || undefined,
      selectedBulkOption: parseSelectedBulkOption(item.selectedBulkOption),
    };
  });
}

/**
 * Validates `formType` after stale-listing checks (`409` precedes `400`).
 * "contact" suppresses shipping cart-wide so every item must allow it;
 * "shipping" only needs one shippable item (untagged/pickup companions ship free);
 * "combined" always charges shippable items via `getCartShippingPredicate`.
 */
function validateCartOrderType(
  formType: CartOrderFormType,
  listings: ReadonlyArray<{ product: Pick<ProductData, "shippingType"> }>
): void {
  if (
    formType === "contact" &&
    listings.some(
      ({ product }) => !getAllowedFormTypes(product).includes("contact")
    )
  ) {
    throw new PricingValidationError("Invalid order type for cart");
  }

  if (
    formType === "shipping" &&
    !listings.some(({ product }) =>
      getAllowedFormTypes(product).includes("shipping")
    )
  ) {
    throw new PricingValidationError("Invalid order type for cart");
  }
}

/**
 * Server-side source of truth for cart checkout pricing. Resolves every
 * listing to its latest event, validates selections/quantities/discount
 * codes, and reuses the exact same pure pricing functions the cart UI uses
 * (computeProductPricing, computeSellerFreeShippingStatus,
 * getCartShippingPredicate, buildShippingAdjustedProductTotals) so the
 * server total matches what the buyer saw by construction.
 */
export async function computeCartPricing(
  request: CartPricingRequest,
  { requireCurrentListings = false } = {}
): Promise<CartPricingResult> {
  const { pricing } = await computeCartPricingWithInventory(request, {
    requireCurrentListings,
  });
  return pricing;
}

function aggregateInventoryItems(
  items: InventoryItemInput[]
): InventoryItemInput[] {
  const byKey = new Map<string, InventoryItemInput>();
  for (const item of items) {
    const key = `${item.listingAddress}\0${item.variantKey}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.requestedUnits += item.requestedUnits;
      if (item.eventCreatedAt > existing.eventCreatedAt) {
        existing.eventCreatedAt = item.eventCreatedAt;
        existing.publishedStock = item.publishedStock;
      }
    } else {
      byKey.set(key, { ...item });
    }
  }
  return Array.from(byKey.values());
}

export async function computeCartPricingWithInventory(
  request: CartPricingRequest,
  { requireCurrentListings = false } = {}
): Promise<{
  pricing: CartPricingResult;
  inventoryItems: InventoryItemInput[];
}> {
  if (
    request.formType !== "shipping" &&
    request.formType !== "contact" &&
    request.formType !== "combined"
  ) {
    throw new PricingValidationError("Invalid order type for cart");
  }
  if (
    request.shippingPickupPreference !== undefined &&
    request.shippingPickupPreference !== "shipping" &&
    request.shippingPickupPreference !== "contact"
  ) {
    throw new PricingValidationError("Invalid shipping/pickup preference");
  }

  const listings: { item: NormalizedCartItem; product: ProductData }[] = [];
  for (const item of normalizeCartItems(request.items)) {
    const product = await resolveLatestListing(item.productId);
    listings.push({ item, product });
  }

  if (requireCurrentListings) {
    const updates = listings.flatMap(({ item, product }) => {
      if (item.productId === product.id) return [];
      if (!product.rawEvent)
        throw new Error("Updated listing event is missing");
      return [{ productId: item.productId, event: product.rawEvent }];
    });
    if (updates.length > 0) throw new CartListingsChangedError(updates);
  }

  validateCartOrderType(request.formType, listings);

  const resolved = listings.map(({ item, product }) => {
    const unitPricing = computeListingUnitPricing(product, item);
    // computeListingUnitPricing only rejects sold-out listings, so the
    // requested quantity is checked here. A selected size has its own stock;
    // a missing stock value means unlimited. With a bulk tier, the quantity
    // counts bundles and each bundle takes its units from the stock.
    const availableStock = getAvailableStock(product, item.selectedSize);
    if (
      availableStock !== undefined &&
      getStockUnits(item.quantity, unitPricing.selectedBulkOption) >
        availableStock
    ) {
      throw new PricingValidationError(
        `Insufficient stock for "${product.title}"`
      );
    }
    return {
      product,
      quantity: item.quantity,
      unitPrice: unitPricing.unitPrice,
      currency: unitPricing.currency,
      selectedSize: unitPricing.selectedSize,
      selectedBulkOption: unitPricing.selectedBulkOption,
    };
  });

  const inventoryItems = aggregateInventoryItems(
    resolved.map((entry) =>
      buildInventoryItemFromProduct(
        entry.product,
        entry.quantity,
        entry.selectedSize,
        entry.selectedBulkOption
      )
    )
  );

  const sellerPubkeys = Array.from(
    new Set(resolved.map((entry) => entry.product.pubkey))
  );

  const appliedDiscounts: Record<string, number> = {};
  const discountCodes = request.discountCodes ?? {};
  for (const [pubkey, code] of Object.entries(discountCodes)) {
    if (typeof code !== "string" || !code.trim()) continue;
    if (!sellerPubkeys.includes(pubkey)) continue;
    const result = await validateDiscountCode(code, pubkey, { rethrow: true });
    if (!result.valid || !result.discount_percentage) {
      throw new PricingValidationError("Invalid discount code");
    }
    appliedDiscounts[pubkey] = result.discount_percentage;
  }

  const shopProfileContents = new Map<
    string,
    ShopProfileFreeShippingContent | undefined
  >();
  for (const pubkey of sellerPubkeys) {
    shopProfileContents.set(pubkey, await fetchShopFreeShippingContent(pubkey));
  }

  const quantities: ProductQuantities = {};
  const shippingTypes: ProductShippingTypes = {};
  const shippingCostsInSats: ShippingCostsInSats = {};
  const baseProductTotalsInSats: ProductTotalsInSats = {};

  for (const entry of resolved) {
    const { product, quantity, unitPrice, currency } = entry;
    quantities[product.id] = quantity;
    if (product.shippingType) {
      shippingTypes[product.id] = product.shippingType;
    }

    const priceSats = await convertCartAmountToSats(unitPrice, currency);
    const shippingSats = await convertCartAmountToSats(
      getCartUnitShippingCost(product),
      currency
    );
    shippingCostsInSats[product.id] = shippingSats;

    const pricing = computeProductPricing({
      id: product.id,
      priceSats,
      shippingSats,
      discountPercent: appliedDiscounts[product.pubkey] || 0,
      quantity,
    });
    if (pricing.status !== "priced") {
      throw new Error(`Failed to price cart item ${product.id}`);
    }
    baseProductTotalsInSats[product.id] = pricing.price;
  }

  const freeShippingProducts = resolved.map((entry) => ({
    id: entry.product.id,
    pubkey: entry.product.pubkey,
    price: entry.unitPrice,
    currency: entry.currency,
  }));
  const getShopProfileContent = (pubkey: string) =>
    shopProfileContents.get(pubkey);

  const freeShippingThresholdsInSats =
    await convertFreeShippingThresholdsToSats(
      getFreeShippingThresholdsToConvert({
        products: freeShippingProducts,
        getShopProfileContent,
      })
    );

  const sellerFreeShippingStatus = computeSellerFreeShippingStatus({
    products: freeShippingProducts,
    quantities,
    appliedDiscounts,
    getShopProfileContent,
    productTotalsInSats: baseProductTotalsInSats,
    freeShippingThresholdsInSats,
  });

  const breakdown = buildShippingAdjustedProductTotals({
    products: resolved.map((entry) => ({
      id: entry.product.id,
      pubkey: entry.product.pubkey,
    })),
    baseProductTotalsInSats,
    quantities,
    shippingTypes,
    shippingCostsInSats,
    sellerFreeShippingStatus,
    shouldAddShipping: getCartShippingPredicate({
      formType: request.formType,
      hasMixedShippingWithPickup: cartHasMixedShippingWithPickup(shippingTypes),
      shippingPickupPreference: request.shippingPickupPreference,
    }),
  });

  const amount = toCashuMintAmountSats(sumProductTotalsInSats(breakdown));

  return {
    pricing: { amount, breakdown, appliedDiscounts },
    inventoryItems,
  };
}

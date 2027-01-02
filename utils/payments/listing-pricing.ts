import { ProductData } from "@/utils/parsers/product-parser-functions";
import { computeDiscountAmount } from "@/utils/payments/discount-amount";

export type ListingOrderFormType = "shipping" | "contact" | null;

/**
 * Raised when a pricing request fails validation (bad selections, sold-out
 * listing, invalid discount, unsupported order type). API routes map this to
 * a 400 response with the error message; all other errors are treated as
 * internal and must NOT leak their message to the client.
 */
export class PricingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PricingValidationError";
  }
}

export type ListingSelectionInput = {
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number;
};

export type ListingPricingInput = ListingSelectionInput & {
  formType?: ListingOrderFormType;
  discountPercentage?: number;
};

export type ListingPricingResult = {
  unitPrice: number;
  subtotal: number;
  shippingCost: number;
  total: number;
  currency: string;
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number;
};

export type ListingUnitPricingResult = {
  unitPrice: number;
  currency: string;
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number;
};

function requireFiniteAmount(
  amount: number | undefined,
  label: string
): asserts amount is number {
  if (amount === undefined || !Number.isFinite(amount) || amount < 0) {
    throw new PricingValidationError(`${label} is invalid`);
  }
}

export function requiresShippingAddress(
  product: Pick<ProductData, "shippingType">
): boolean {
  return (
    product.shippingType === "Free" || product.shippingType === "Added Cost"
  );
}

export function getAllowedFormTypes(
  product: Pick<ProductData, "shippingType">
): ListingOrderFormType[] {
  if (product.shippingType === "Free/Pickup") {
    return ["shipping", "contact"];
  }

  if (requiresShippingAddress(product)) {
    return ["shipping"];
  }

  return ["contact"];
}

/** A size listed without a stock number is not tracked, so it is available. */
export function isSizeInStock(
  product: Pick<ProductData, "sizeQuantities">,
  size: string
): boolean {
  return (product.sizeQuantities?.get(size) ?? 1) > 0;
}

function getInStockSizes(product: ProductData): string[] {
  return (product.sizes ?? []).filter((size) => isSizeInStock(product, size));
}

/**
 * True when nothing of the listing can be bought: it is marked sold, its
 * listing stock is used up, or none of its sizes are in stock.
 */
export function isListingSoldOut(product: ProductData): boolean {
  if (product.status?.toLowerCase() === "sold") return true;

  const listingStock = getListingStock(product);
  if (listingStock !== undefined && listingStock < 1) return true;

  return Boolean(
    product.sizes?.length && getInStockSizes(product).length === 0
  );
}

export function requireAvailableListing(product: ProductData) {
  if (isListingSoldOut(product)) {
    throw new PricingValidationError("Listing is sold out");
  }

  if (product.expiration && Date.now() / 1000 > product.expiration) {
    throw new PricingValidationError("Listing has expired");
  }
}

type MissingListingSelection = {
  field: "selectedSize" | "selectedVolume" | "selectedWeight";
  message: string;
  availableOptions: string[];
};

export function getMissingListingSelection(
  product: ProductData,
  input: ListingSelectionInput
): MissingListingSelection | undefined {
  const inStockSizes = getInStockSizes(product);
  if (inStockSizes.length && !input.selectedSize) {
    return {
      field: "selectedSize",
      message: "Size selection is required",
      availableOptions: inStockSizes,
    };
  }
  if (product.volumes?.length && !input.selectedVolume) {
    return {
      field: "selectedVolume",
      message: "Volume selection is required",
      availableOptions: product.volumes,
    };
  }
  if (product.weights?.length && !input.selectedWeight) {
    return {
      field: "selectedWeight",
      message: "Weight selection is required",
      availableOptions: product.weights,
    };
  }
  return undefined;
}

/**
 * Effective listing-level stock: Gamma/NIP-99 `stock` takes precedence over
 * legacy `quantity`. Undefined means unlimited.
 */
export function getListingStock(
  product: Pick<ProductData, "stock" | "quantity">
): number | undefined {
  return product.stock ?? product.quantity;
}

/**
 * Stock left for an order: the selected size's stock when the listing gives
 * one, otherwise the listing stock. Undefined means unlimited.
 */
export function getAvailableStock(
  product: Pick<ProductData, "stock" | "quantity" | "sizeQuantities">,
  selectedSize?: string
): number | undefined {
  return (
    (selectedSize ? product.sizeQuantities?.get(selectedSize) : undefined) ??
    getListingStock(product)
  );
}

/**
 * Units of stock an order line takes. With a bulk tier the quantity counts
 * bundles, and each bundle holds that tier's number of units.
 */
export function getStockUnits(
  quantity: number,
  selectedBulkOption?: number
): number {
  return selectedBulkOption && selectedBulkOption > 1
    ? quantity * selectedBulkOption
    : quantity;
}

/**
 * Normalizes a raw selectedBulkOption value coming from an API request body.
 * Returns undefined for "no bulk tier" sentinels (empty, 1). Throws
 * PricingValidationError for malformed values.
 */
export function parseSelectedBulkOption(value: number | string | undefined) {
  if (value === undefined || value === "" || value === 1 || value === "1") {
    return undefined;
  }

  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new PricingValidationError("Invalid bulk tier");
  }

  return parsed;
}

/**
 * Form-type-free validation + unit pricing for a single listing. Verifies the
 * listing is purchasable, that required/provided selections are valid, and
 * resolves the unit price using the same precedence the client applies
 * (bulk tier > volume > weight > base price). Shared by the single-listing
 * checkout route and the cart checkout route.
 */
export function computeListingUnitPricing(
  product: ProductData,
  input: ListingSelectionInput = {}
): ListingUnitPricingResult {
  requireAvailableListing(product);

  const missingSelection = getMissingListingSelection(product, input);
  if (missingSelection) {
    throw new PricingValidationError(missingSelection.message);
  }

  if (input.selectedSize) {
    if (!product.sizes || !product.sizes.includes(input.selectedSize)) {
      throw new PricingValidationError(
        `Invalid size selection: "${input.selectedSize}"`
      );
    }

    const sizeStock = product.sizeQuantities?.get(input.selectedSize);
    if (sizeStock !== undefined && sizeStock < 1) {
      throw new PricingValidationError(
        `Insufficient stock for size "${input.selectedSize}"`
      );
    }
  }

  let unitPrice = product.price;

  if (input.selectedBulkOption && input.selectedBulkOption !== 1) {
    if (
      !Number.isInteger(input.selectedBulkOption) ||
      !product.bulkPrices?.has(input.selectedBulkOption)
    ) {
      throw new PricingValidationError(
        `Invalid bulk tier: ${input.selectedBulkOption}`
      );
    }
    unitPrice = product.bulkPrices.get(input.selectedBulkOption)!;
  } else if (input.selectedVolume) {
    if (!product.volumes || !product.volumes.includes(input.selectedVolume)) {
      throw new PricingValidationError(
        `Invalid volume selection: "${input.selectedVolume}"`
      );
    }
    const volumePrice = product.volumePrices?.get(input.selectedVolume);
    if (volumePrice !== undefined) {
      unitPrice = volumePrice;
    }
  } else if (input.selectedWeight) {
    if (!product.weights || !product.weights.includes(input.selectedWeight)) {
      throw new PricingValidationError(
        `Invalid weight selection: "${input.selectedWeight}"`
      );
    }
    const weightPrice = product.weightPrices?.get(input.selectedWeight);
    if (weightPrice !== undefined) {
      unitPrice = weightPrice;
    }
  }

  requireFiniteAmount(unitPrice, "Listing price");
  const validatedUnitPrice = unitPrice;

  return {
    unitPrice: validatedUnitPrice,
    currency: product.currency || "sats",
    selectedSize: input.selectedSize || undefined,
    selectedVolume: input.selectedVolume || undefined,
    selectedWeight: input.selectedWeight || undefined,
    selectedBulkOption:
      input.selectedBulkOption && input.selectedBulkOption !== 1
        ? input.selectedBulkOption
        : undefined,
  };
}

export function computeListingPricing(
  product: ProductData,
  input: ListingPricingInput = {}
): ListingPricingResult {
  const unitPricing = computeListingUnitPricing(product, input);

  const allowedFormTypes = getAllowedFormTypes(product);
  if (!input.formType || !allowedFormTypes.includes(input.formType)) {
    throw new PricingValidationError("Invalid order type for listing");
  }

  const { unitPrice, currency } = unitPricing;

  // A Buy Now order is one bundle, which needs its units in stock.
  const availableStock = getAvailableStock(product, unitPricing.selectedSize);
  if (
    availableStock !== undefined &&
    getStockUnits(1, unitPricing.selectedBulkOption) > availableStock
  ) {
    throw new PricingValidationError("Insufficient stock for this bundle");
  }

  const discountPercentage = input.discountPercentage ?? 0;
  if (
    !Number.isFinite(discountPercentage) ||
    discountPercentage < 0 ||
    discountPercentage > 100
  ) {
    throw new PricingValidationError("Discount percentage is invalid");
  }

  const discountAmount = computeDiscountAmount(unitPrice, discountPercentage);
  const subtotal = unitPrice - discountAmount;
  requireFiniteAmount(subtotal, "Listing subtotal");

  const shippingCost =
    input.formType === "shipping" ? (product.shippingCost ?? 0) : 0;
  requireFiniteAmount(shippingCost, "Shipping cost");

  const total = subtotal + shippingCost;
  requireFiniteAmount(total, "Listing total");

  return {
    unitPrice,
    subtotal,
    shippingCost,
    total,
    currency,
    selectedSize: unitPricing.selectedSize,
    selectedVolume: unitPricing.selectedVolume,
    selectedWeight: unitPricing.selectedWeight,
    selectedBulkOption: unitPricing.selectedBulkOption,
  };
}

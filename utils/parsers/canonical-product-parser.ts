// SOURCE OF TRUTH — copied into packages/shopstr-mcp/src/generated/ at build time. Do not duplicate this logic elsewhere.
import type { Event } from "nostr-tools";
import {
  buildPricingBlock,
  getEffectiveShippingCost,
  normalizeCurrency,
  parseShippingFromTags,
  parseShippingTag,
  type PricingBlock,
  type ShippingOptionsType,
} from "./product-tag-helpers.js";

export type NostrEvent = Event;
export type PriceStatus = "known" | "missing" | "invalid";

export type ProductImage = {
  url: string;
  dimensions?: string;
  order?: number;
};

export type ShippingOptionRef = {
  reference: string;
  extraCost?: number;
};

export type ProductParserLimits = {
  images?: number;
  categories?: number;
  sizes?: number;
  volumes?: number;
  weights?: number;
  bulk?: number;
  pickupLocations?: number;
  shippingOptions?: number;
};

export type ProductResponse = {
  id: string;
  pubkey: string;
  d?: string;
  title: string;
  summary: string;
  publishedAt?: string;
  images: ProductImage[];
  categories: string[];
  location: string;
  price?: number;
  currency?: string;
  priceStatus: PriceStatus;
  productType?: "simple" | "variable" | "variation";
  productFormat?: "digital" | "physical";
  visibility?: "hidden" | "on-sale" | "pre-order";
  shippingType?: ShippingOptionsType;
  shippingCost?: number;
  shippingOptions?: ShippingOptionRef[];
  stock?: number;
  quantity?: number;
  condition?: string;
  status?: string;
  sizes?: Array<{ size: string; quantity?: number }>;
  volumes?: Array<{ volume: string; price?: number }>;
  weights?: Array<{ weight: string; price?: number }>;
  bulk?: Array<{ units: number; price: number }>;
  pickupLocations?: string[];
  requiredCustomerInfo?: string;
  required?: string;
  restrictions?: string;
  expiration?: number;
  contentWarning?: boolean;
  /** Minimum buyer age when the listing is marked 18+ or 21+. */
  ageRestriction?: 18 | 21;
  createdAt: number;
  pricing?: PricingBlock;
  subscription: {
    enabled: boolean;
    discount?: number;
    frequencies: string[];
  };
};

export type ProfileResponse = {
  pubkey: string;
  kind: number;
  name: string;
  displayName: string;
  about: string;
  picture: string;
  banner: string;
  lud16: string;
  nip05: string;
  createdAt: number;
  website?: string;
  fiat_options?: unknown;
  payment_preference?: unknown;
  paymentMethodDiscounts?: unknown;
  freeShippingThreshold?: unknown;
  freeShippingCurrency?: string;
  storefront?: unknown;
  storefrontUrl?: string;
};

export type ReviewResponse = {
  id: string;
  pubkey: string;
  d?: string;
  content: string;
  ratings: Record<string, number>;
  createdAt: number;
  matchConfidence?: "legacy_fallback";
};

export {
  buildPricingBlock,
  getEffectiveShippingCost,
  normalizeCurrency,
  parseShippingFromTags,
  parseShippingTag,
};

const CATEGORY_TAG_MAX_LENGTH = 100;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function normalizeEventTags(rawTags: unknown): string[][] {
  if (!Array.isArray(rawTags)) return [];
  return rawTags.every(Array.isArray)
    ? (rawTags as string[][])
    : (rawTags.filter(Array.isArray) as string[][]);
}

function getTagValue(tags: string[][], key: string): string | undefined {
  const value = tags.find((tag) => tag[0] === key)?.[1];
  return typeof value === "string" ? value : undefined;
}

function getTagValues(tags: string[][], key: string, limit?: number): string[] {
  if (limit !== undefined && limit <= 0) return [];
  const results: string[] = [];
  for (const tag of tags) {
    if (tag[0] !== key || typeof tag[1] !== "string" || !tag[1].trim()) {
      continue;
    }
    results.push(tag[1]);
    if (limit !== undefined && results.length >= limit) break;
  }
  return results;
}

const AGE_RESTRICTION_REASONS = new Set([
  "age-restricted",
  "nsfw",
  "18",
  "18+",
  "21",
  "21+",
]);

function parseAgeYears(value: string | undefined): 18 | 21 | undefined {
  if (typeof value !== "string") return;
  const normalized = value.trim().toLowerCase().replace(/\+$/, "");
  if (normalized === "21") return 21;
  if (normalized === "18") return 18;
  return;
}

/**
 * Age-restricted listings use NIP-36 `content-warning` plus
 * `["age-restriction","18"]` or `["age-restriction","21"]`.
 * A content warning without an age tag is treated as 18+.
 */
export function parseAgeRestriction(tags: string[][]): 18 | 21 | undefined {
  let found: 18 | 21 | undefined;
  for (const tag of tags) {
    if (tag[0] === "age-restriction") {
      const years = parseAgeYears(tag[1]);
      if (years === 21) return 21;
      if (years === 18) found = 18;
    }
    if (tag[0] === "content-warning") {
      const years = parseAgeYears(tag[1]);
      if (years === 21) return 21;
      if (years === 18) found = 18;
    }
    if (tag[0] === "l" && tag[2] === "content-warning") {
      const years = parseAgeYears(tag[1]);
      if (years === 21) return 21;
      if (years === 18) found = 18;
    }
  }
  if (found) return found;
  const hasBareOrNsfwWarning = tags.some((tag) => {
    if (tag[0] !== "content-warning") return false;
    const reason =
      typeof tag[1] === "string" ? tag[1].trim().toLowerCase() : "";
    return reason === "" || reason === "nsfw" || reason === "age-restricted";
  });
  return hasBareOrNsfwWarning ? 18 : undefined;
}

export function isContentWarningNamespaceTag(tag: string[]): boolean {
  if (tag[0] === "content-warning") return true;
  if (tag[0] === "L" && tag[1] === "content-warning") return true;
  return tag[0] === "l" && tag[2] === "content-warning";
}

export function isAgeRelatedContentWarningTag(tag: string[]): boolean {
  if (tag[0] === "age-restriction") return true;
  if (tag[0] === "content-warning") {
    const reason =
      typeof tag[1] === "string" ? tag[1].trim().toLowerCase() : "";
    return reason === "" || AGE_RESTRICTION_REASONS.has(reason);
  }
  // NIP-32 labels such as ["l","21","content-warning"] set the listing age.
  if (tag[0] === "l" && tag[2] === "content-warning") {
    return parseAgeYears(tag[1]) !== undefined;
  }
  return false;
}

export function ageRestrictionTags(years: 18 | 21): string[][] {
  return [
    ["content-warning", "age-restricted"],
    ["age-restriction", String(years)],
  ];
}

function parseCategoryTags(tags: string[][], limit?: number): string[] {
  if (limit !== undefined && limit <= 0) return [];
  const results: string[] = [];
  for (const tag of tags) {
    if (tag[0] !== "t" || typeof tag[1] !== "string" || !tag[1]) continue;
    const raw = tag[1];
    const normalized = raw.trim();
    if (
      normalized.length === 0 ||
      normalized.length > CATEGORY_TAG_MAX_LENGTH ||
      CONTROL_CHARACTER_PATTERN.test(normalized)
    ) {
      continue;
    }
    results.push(normalized);
    if (limit !== undefined && results.length >= limit) break;
  }
  return results;
}

function parseNumber(value: string | undefined): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return parsed === 0 ? 0 : parsed;
}

function parseNonNegativeInteger(
  value: string | undefined
): number | undefined {
  const parsed = parseNumber(value);
  if (parsed === undefined || parsed < 0 || !Number.isInteger(parsed)) return;
  return parsed;
}

function getImages(tags: string[][], limit?: number): ProductImage[] {
  if (limit !== undefined && limit <= 0) return [];
  const images: ProductImage[] = [];
  for (const tag of tags) {
    if (tag[0] !== "image" || typeof tag[1] !== "string") continue;
    const url = tag[1].trim();
    if (!url) continue;
    const img: ProductImage = { url };
    if (typeof tag[2] === "string" && tag[2].trim() !== "") {
      img.dimensions = tag[2];
    }
    const order = parseNumber(tag[3]);
    if (order !== undefined) img.order = order;
    images.push(img);
    if (limit !== undefined && images.length >= limit) break;
  }
  return images;
}

function parseProductType(tags: string[][]): {
  productType: "simple" | "variable" | "variation";
  productFormat: "digital" | "physical";
} {
  const typeTag = tags.find((tag) => tag[0] === "type");
  const validTypes = ["simple", "variable", "variation"] as const;
  const validFormats = ["digital", "physical"] as const;

  const rawType =
    typeof typeTag?.[1] === "string" ? typeTag[1].toLowerCase() : undefined;
  const rawFormat =
    typeof typeTag?.[2] === "string" ? typeTag[2].toLowerCase() : undefined;

  return {
    productType: validTypes.includes(rawType as (typeof validTypes)[number])
      ? (rawType as (typeof validTypes)[number])
      : "simple",
    productFormat: validFormats.includes(
      rawFormat as (typeof validFormats)[number]
    )
      ? (rawFormat as (typeof validFormats)[number])
      : "digital",
  };
}

function parseSubscription(
  tags: string[][],
  priceTag: string[] | undefined
): { enabled: boolean; discount?: number; frequencies: string[] } {
  const gammaFrequency =
    typeof priceTag?.[3] === "string" ? priceTag[3].trim() : undefined;
  const legacyEnabled = getTagValue(tags, "subscription") === "true";
  const legacyFrequencyTag = tags.find(
    (tag) => tag[0] === "subscription_frequency"
  );
  const legacyFrequencies = legacyFrequencyTag
    ? legacyFrequencyTag
        .slice(1)
        .filter((f): f is string => typeof f === "string" && f.trim() !== "")
    : [];
  const parsedDiscount = parseNumber(
    getTagValue(tags, "subscription_discount")
  );
  const subscriptionDiscount =
    parsedDiscount !== undefined && parsedDiscount >= 0 && parsedDiscount <= 100
      ? parsedDiscount
      : undefined;

  if (gammaFrequency) {
    return {
      enabled: true,
      ...(subscriptionDiscount !== undefined && {
        discount: subscriptionDiscount,
      }),
      frequencies: [
        gammaFrequency,
        ...legacyFrequencies.filter((f) => f !== gammaFrequency),
      ],
    };
  }

  return {
    enabled: legacyEnabled,
    ...(subscriptionDiscount !== undefined && {
      discount: subscriptionDiscount,
    }),
    frequencies: legacyFrequencies,
  };
}

export function parseProductEvent(event: NostrEvent): ProductResponse {
  return parseProductEventWithLimits(event);
}

export function parseProductEventWithLimits(
  event: NostrEvent,
  limits: ProductParserLimits = {}
): ProductResponse {
  const tags = normalizeEventTags(event.tags);
  const priceTag = tags.find((tag) => tag[0] === "price");
  const parsedPrice = parseNumber(priceTag?.[1]);
  const validPrice =
    parsedPrice !== undefined && parsedPrice >= 0 ? parsedPrice : undefined;
  const hasValidPrice = validPrice !== undefined;
  const priceStatus: PriceStatus =
    priceTag === undefined ? "missing" : hasValidPrice ? "known" : "invalid";
  const currency =
    typeof priceTag?.[2] === "string"
      ? priceTag[2].trim() || undefined
      : undefined;
  const parsedShipping = parseShippingFromTags(tags);
  const effectiveShippingCost =
    getEffectiveShippingCost(
      parsedShipping?.shippingType,
      parsedShipping?.shippingCost
    ) ?? undefined;
  const gammaStock = parseNonNegativeInteger(getTagValue(tags, "stock"));
  const legacyQuantity = parseNonNegativeInteger(getTagValue(tags, "quantity"));
  const stock = gammaStock ?? legacyQuantity;

  const shippingOptions: ShippingOptionRef[] = [];
  if (limits.shippingOptions === undefined || limits.shippingOptions > 0) {
    for (const tag of tags) {
      if (
        tag[0] !== "shipping_option" ||
        typeof tag[1] !== "string" ||
        !tag[1].trim()
      ) {
        continue;
      }
      const ref: ShippingOptionRef = { reference: tag[1] };
      const extraCost = parseNumber(tag[2]);
      if (extraCost !== undefined && extraCost >= 0) ref.extraCost = extraCost;
      shippingOptions.push(ref);
      if (
        limits.shippingOptions !== undefined &&
        shippingOptions.length >= limits.shippingOptions
      ) {
        break;
      }
    }
  }

  const rawVisibility = getTagValue(tags, "visibility")?.toLowerCase();
  const visibility: "hidden" | "on-sale" | "pre-order" =
    rawVisibility === "hidden" || rawVisibility === "pre-order"
      ? rawVisibility
      : "on-sale";
  const { productType, productFormat } = parseProductType(tags);

  const sizes: NonNullable<ProductResponse["sizes"]> = [];
  const volumes: NonNullable<ProductResponse["volumes"]> = [];
  const weights: NonNullable<ProductResponse["weights"]> = [];
  const bulk: NonNullable<ProductResponse["bulk"]> = [];

  for (const tag of tags) {
    if (
      tag[0] === "size" &&
      typeof tag[1] === "string" &&
      tag[1].trim() !== ""
    ) {
      const quantity =
        tag[2] === undefined
          ? undefined
          : (parseNonNegativeInteger(tag[2]) ?? 0);
      if (limits.sizes === undefined || sizes.length < limits.sizes) {
        sizes.push({
          size: tag[1],
          ...(quantity !== undefined && { quantity }),
        });
      }
    } else if (
      tag[0] === "volume" &&
      typeof tag[1] === "string" &&
      tag[1].trim() !== ""
    ) {
      const price = parseNumber(tag[2]);
      if (limits.volumes === undefined || volumes.length < limits.volumes) {
        volumes.push({
          volume: tag[1],
          ...(price !== undefined && price >= 0 && { price }),
        });
      }
    } else if (
      tag[0] === "weight" &&
      typeof tag[1] === "string" &&
      tag[1].trim() !== ""
    ) {
      const price = parseNumber(tag[2]);
      if (limits.weights === undefined || weights.length < limits.weights) {
        weights.push({
          weight: tag[1],
          ...(price !== undefined && price >= 0 && { price }),
        });
      }
    } else if (tag[0] === "bulk" && tag[1] && tag[2]) {
      const units = parseNonNegativeInteger(tag[1]);
      const price = parseNumber(tag[2]);
      if (
        units !== undefined &&
        units > 0 &&
        price !== undefined &&
        price >= 0 &&
        (limits.bulk === undefined || bulk.length < limits.bulk)
      ) {
        bulk.push({ units, price });
      }
    }
  }

  const pickupLocations = getTagValues(
    tags,
    "pickup_location",
    limits.pickupLocations
  );
  const categories = parseCategoryTags(tags, limits.categories);
  const publishedAt = getTagValue(tags, "published_at");
  const expiration = parseNumber(getTagValue(tags, "valid_until"));
  const required = getTagValue(tags, "required") || undefined;
  const requiredCustomerInfo =
    getTagValue(tags, "required_customer_info") || undefined;
  const contentWarning = tags.some((tag) => {
    if (tag[0] === "content-warning") return true;
    if (tag[0] === "L" && tag[1] === "content-warning") return true;
    return tag[0] === "l" && tag[2] === "content-warning";
  });
  const ageRestriction = parseAgeRestriction(tags);

  const subscription = parseSubscription(tags, priceTag);
  const dTag = getTagValue(tags, "d");
  const condition = getTagValue(tags, "condition");
  const status = getTagValue(tags, "status");
  const restrictions = getTagValue(tags, "restrictions");

  return {
    id: event.id,
    pubkey: event.pubkey,
    ...(dTag && { d: dTag }),
    title: getTagValue(tags, "title") || "",
    summary: getTagValue(tags, "summary") || "",
    ...(publishedAt && { publishedAt }),
    images: getImages(tags, limits.images),
    categories,
    location: getTagValue(tags, "location") || "",
    ...(hasValidPrice && { price: validPrice }),
    ...(currency && { currency }),
    priceStatus,
    productType,
    productFormat,
    visibility,
    ...(parsedShipping && { shippingType: parsedShipping.shippingType }),
    ...(effectiveShippingCost !== undefined && {
      shippingCost: effectiveShippingCost,
    }),
    ...(shippingOptions.length > 0 && { shippingOptions }),
    ...(stock !== undefined && { stock }),
    ...(legacyQuantity !== undefined && { quantity: legacyQuantity }),
    ...(condition && { condition }),
    ...(status && { status }),
    ...(sizes.length > 0 && { sizes }),
    ...(volumes.length > 0 && { volumes }),
    ...(weights.length > 0 && { weights }),
    ...(bulk.length > 0 && { bulk }),
    ...(pickupLocations.length > 0 && { pickupLocations }),
    ...((requiredCustomerInfo || required) && {
      requiredCustomerInfo: requiredCustomerInfo || required,
    }),
    ...((required || requiredCustomerInfo) && {
      required: required || requiredCustomerInfo,
    }),
    ...(restrictions && { restrictions }),
    ...(expiration !== undefined && { expiration }),
    ...((contentWarning || ageRestriction) && { contentWarning: true }),
    ...(ageRestriction && { ageRestriction }),
    createdAt: event.created_at,
    ...(hasValidPrice && {
      pricing: buildPricingBlock(
        validPrice,
        currency ?? "sats",
        parsedShipping?.shippingType,
        parsedShipping?.shippingCost
      ),
    }),
    subscription,
  };
}

export function parseProfileEvent(event: NostrEvent): ProfileResponse {
  let content: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(event.content) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      content = parsed as Record<string, unknown>;
    }
  } catch {
    content = {};
  }

  const storefront = content.storefront;
  const response: ProfileResponse = {
    pubkey: event.pubkey,
    kind: event.kind,
    name: typeof content.name === "string" ? content.name : "",
    displayName:
      typeof content.display_name === "string" ? content.display_name : "",
    about: typeof content.about === "string" ? content.about : "",
    picture: typeof content.picture === "string" ? content.picture : "",
    banner: typeof content.banner === "string" ? content.banner : "",
    lud16: typeof content.lud16 === "string" ? content.lud16 : "",
    nip05: typeof content.nip05 === "string" ? content.nip05 : "",
    createdAt: event.created_at,
  };

  if (event.kind === 0) {
    if (typeof content.website === "string") response.website = content.website;
    if (content.fiat_options !== undefined)
      response.fiat_options = content.fiat_options;
    if (content.payment_preference !== undefined)
      response.payment_preference = content.payment_preference;
  }

  if (event.kind === 30019) {
    if (content.paymentMethodDiscounts !== undefined) {
      response.paymentMethodDiscounts = content.paymentMethodDiscounts;
    }
    if (content.freeShippingThreshold !== undefined) {
      response.freeShippingThreshold = content.freeShippingThreshold;
    }
    if (typeof content.freeShippingCurrency === "string") {
      response.freeShippingCurrency = content.freeShippingCurrency;
    }
    if (storefront !== undefined) {
      response.storefront = storefront;
      if (
        storefront &&
        typeof storefront === "object" &&
        !Array.isArray(storefront) &&
        typeof (storefront as { shopSlug?: unknown }).shopSlug === "string" &&
        (storefront as { shopSlug: string }).shopSlug.trim() !== ""
      ) {
        response.storefrontUrl = `/shop/${(
          storefront as { shopSlug: string }
        ).shopSlug.trim()}`;
      }
    }
  }

  return response;
}

export function parseReviewEvent(
  event: NostrEvent,
  matchConfidence?: ReviewResponse["matchConfidence"]
): ReviewResponse {
  const tags = normalizeEventTags(event.tags);
  const ratings: Record<string, number> = {};

  for (const ratingTag of tags) {
    if (ratingTag[0] !== "rating") continue;
    const ratingType = ratingTag[2];
    const ratingValue = parseNumber(ratingTag[1]);
    if (
      typeof ratingType === "string" &&
      ratingType.trim() !== "" &&
      !UNSAFE_OBJECT_KEYS.has(ratingType) &&
      ratingValue !== undefined
    ) {
      ratings[ratingType] = ratingValue;
    }
  }

  const dTag = getTagValue(tags, "d");
  return {
    id: event.id,
    pubkey: event.pubkey,
    ...(dTag && { d: dTag }),
    content: typeof event.content === "string" ? event.content : "",
    ratings,
    createdAt: event.created_at,
    ...(matchConfidence && { matchConfidence }),
  };
}

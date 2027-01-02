import { storage, STORAGE_KEYS } from "@/utils/storage";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import { isProductDiscoverable } from "@/utils/parsers/product-filter-helpers";

export type AgeRestrictionYears = 18 | 21;

export const AGE_CONFIRMATION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const RESTRICTED_OG_IMAGE = "/shopstr-2000x2000.png";

type AgeConfirmationRecord = {
  confirmedAge: AgeRestrictionYears;
  expiresAt: number;
};

export function getListingAgeThreshold(
  product:
    Pick<ProductData, "ageRestriction" | "contentWarning"> | null | undefined
): AgeRestrictionYears | undefined {
  if (!product) return;
  if (product.ageRestriction === 18 || product.ageRestriction === 21) {
    return product.ageRestriction;
  }
  if (product.contentWarning) return 18;
  return;
}

export function isAgeRestrictedListing(
  product:
    Pick<ProductData, "ageRestriction" | "contentWarning"> | null | undefined
): boolean {
  return getListingAgeThreshold(product) !== undefined;
}

export function sellerAgeThreshold(
  products: Array<
    Pick<ProductData, "ageRestriction" | "contentWarning" | "visibility">
  >
): AgeRestrictionYears | undefined {
  let threshold: AgeRestrictionYears | undefined;
  for (const product of products) {
    if (!isProductDiscoverable(product)) continue;
    const next = getListingAgeThreshold(product);
    if (next === 21) return 21;
    if (next === 18) threshold = 18;
  }
  return threshold;
}

export function confirmationSatisfies(
  confirmedAge: number | undefined,
  requiredAge: AgeRestrictionYears
): boolean {
  return typeof confirmedAge === "number" && confirmedAge >= requiredAge;
}

function parseConfirmation(raw: string | null): AgeConfirmationRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AgeConfirmationRecord>;
    if (
      (parsed.confirmedAge === 18 || parsed.confirmedAge === 21) &&
      typeof parsed.expiresAt === "number" &&
      parsed.expiresAt > Date.now()
    ) {
      return {
        confirmedAge: parsed.confirmedAge,
        expiresAt: parsed.expiresAt,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function readAgeConfirmation(): AgeRestrictionYears | undefined {
  if (typeof window === "undefined") return;
  const record = parseConfirmation(
    storage.getItem(STORAGE_KEYS.AGE_CONFIRMATION)
  );
  return record?.confirmedAge;
}

export function writeAgeConfirmation(age: AgeRestrictionYears): void {
  const existing = readAgeConfirmation();
  const confirmedAge: AgeRestrictionYears =
    existing === 21 || age === 21 ? 21 : 18;
  storage.setItem(
    STORAGE_KEYS.AGE_CONFIRMATION,
    JSON.stringify({
      confirmedAge,
      expiresAt: Date.now() + AGE_CONFIRMATION_TTL_MS,
    } satisfies AgeConfirmationRecord)
  );
  applyAgeConfirmationAttribute(confirmedAge);
}

export function applyAgeConfirmationAttribute(
  confirmedAge?: AgeRestrictionYears
): void {
  if (typeof document === "undefined") return;
  if (confirmedAge) {
    document.documentElement.setAttribute(
      "data-age-confirmed",
      String(confirmedAge)
    );
  } else {
    document.documentElement.removeAttribute("data-age-confirmed");
  }
}

export function restrictedOgMeta(threshold: AgeRestrictionYears): {
  description: string;
  image: string;
} {
  return {
    description: `${threshold}+ listing. Age confirmation is required to view this product.`,
    image: RESTRICTED_OG_IMAGE,
  };
}

// Keep this script fully static. The storage key is passed through a data
// attribute so the inline script is not built from a runtime string.
export const AGE_CONFIRMATION_BOOTSTRAP_SCRIPT = `(function(){try{var script=document.currentScript;var key=script&&script.getAttribute("data-age-confirmation-key");if(!key)return;var raw=localStorage.getItem(key);if(!raw)return;var parsed=JSON.parse(raw);if((parsed.confirmedAge===18||parsed.confirmedAge===21)&&typeof parsed.expiresAt==="number"&&parsed.expiresAt>Date.now()){document.documentElement.setAttribute("data-age-confirmed",String(parsed.confirmedAge));}}catch(e){}})();`;

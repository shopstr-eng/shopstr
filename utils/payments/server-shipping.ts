import { getSatoshiValue } from "@getalby/lightning-tools";
import currencySelection from "@/public/currencySelection.json";
import { fetchShopProfileByPubkeyFromDb } from "@/utils/db/db-service";
import type {
  getFreeShippingThresholdsToConvert,
  ShopProfileFreeShippingContent,
} from "@/utils/cart-totals";
import { PricingValidationError } from "@/utils/payments/listing-pricing";

export async function fetchShopFreeShippingContent(
  pubkey: string
): Promise<ShopProfileFreeShippingContent | undefined> {
  const event = await fetchShopProfileByPubkeyFromDb(pubkey, { rethrow: true });
  if (!event) return undefined;

  try {
    const parsed = JSON.parse(event.content);
    if (
      parsed &&
      Number.isFinite(parsed.freeShippingThreshold) &&
      (parsed.freeShippingCurrency == null ||
        typeof parsed.freeShippingCurrency === "string")
    ) {
      return {
        freeShippingThreshold: parsed.freeShippingThreshold,
        freeShippingCurrency: parsed.freeShippingCurrency ?? undefined,
        name: typeof parsed.name === "string" ? parsed.name : undefined,
      };
    }
  } catch {
    // A malformed profile does not offer a shipping waiver.
  }

  return undefined;
}

// Match the cart's sat conversion when comparing a subtotal and threshold.
export async function convertCartAmountToSats(
  amount: number,
  currency: string
): Promise<number> {
  const lower = currency.toLowerCase();
  if (lower === "sats" || lower === "sat") {
    return amount;
  }

  if (
    !Object.prototype.hasOwnProperty.call(
      currencySelection,
      currency.toUpperCase()
    )
  ) {
    throw new PricingValidationError(
      `${currency} is not a supported currency.`
    );
  }

  const sats = await getSatoshiValue({ amount, currency });
  if (!Number.isFinite(sats)) {
    throw new Error(`Currency conversion failed for ${currency}`);
  }
  return Math.round(sats);
}

export async function convertFreeShippingThresholdsToSats(
  thresholds: ReturnType<typeof getFreeShippingThresholdsToConvert>
): Promise<Record<string, number>> {
  const converted: Record<string, number> = {};
  for (const { pubkey, threshold, currency } of thresholds) {
    try {
      converted[pubkey] = await convertCartAmountToSats(threshold, currency);
    } catch (error) {
      // Keep the normal shipping fee if the threshold cannot be converted.
      console.warn(
        `Could not convert free-shipping threshold for ${pubkey}:`,
        error
      );
    }
  }
  return converted;
}

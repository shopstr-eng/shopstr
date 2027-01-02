import currencySelection from "@/public/currencySelection.json";
import { NostrEvent } from "@/utils/types/types";
import { ProductData } from "./product-parser-functions";
import { normalizeProductImageUrl } from "@/utils/images";
import { parseAgeRestriction } from "@/utils/parsers/canonical-product-parser";

const SUPPORTED_CURRENCIES = new Set(Object.keys(currencySelection));
const FREEFORM_CASE_INSENSITIVE_CURRENCIES = new Set(["USD", "EUR"]);

const parseZapsnagCurrency = (
  rawCurrency: string | undefined,
  fromPriceLine: boolean
): string | null => {
  if (!rawCurrency) return null;
  const lower = rawCurrency.toLowerCase();
  if (
    lower === "sat" ||
    lower === "sats" ||
    lower === "satoshi" ||
    lower === "satoshis"
  ) {
    return "sats";
  }
  const upper = rawCurrency.toUpperCase();
  if (!SUPPORTED_CURRENCIES.has(upper)) return null;
  if (
    fromPriceLine ||
    rawCurrency === upper ||
    FREEFORM_CASE_INSENSITIVE_CURRENCIES.has(upper)
  ) {
    return upper;
  }
  return null;
};

export const parseZapsnagNote = (event: NostrEvent): ProductData => {
  const content = event.content;

  const priceRegex =
    /((?:price|cost|⚡)\s*[:=-]?\s*(\d[\d,]*(?:\.\d+)?))(?:\s*([a-zA-Z]{2,8})\b(?![:/]))?/i;
  // The listing form writes its price line last, right before the hashtag. The
  // description can mention other prices, even a whole earlier flash sale.
  const priceLines = [...content.matchAll(/^Price: .*(?=\n\n#zapsnag$)/gm)];
  const priceLine = priceLines[priceLines.length - 1];
  const match = (priceLine?.[0] ?? content).match(priceRegex);

  let price = 0;
  let currency = "sats";
  let matchedCurrency: string | null = null;

  if (match && match[2]) {
    const parsedPrice = Number.parseFloat(match[2].replace(/,/g, ""));
    if (Number.isFinite(parsedPrice)) {
      price = parsedPrice;
    }
    matchedCurrency = parseZapsnagCurrency(match[3], Boolean(priceLine));
    if (matchedCurrency) {
      currency = matchedCurrency;
    }
  }

  const imageRegex = /(https?:\/\/[^\s]+\.(?:png|jpg|jpeg|gif|webp))/i;
  const imageMatch = content.match(imageRegex);
  let image = imageMatch ? imageMatch[0] : `https://robohash.org/${event.id}`;

  if (!image.startsWith("http")) {
    image = `https://robohash.org/${event.id}`;
  }

  let withoutPrice = content;
  if (priceLine) {
    withoutPrice =
      content.slice(0, priceLine.index) +
      content.slice(priceLine.index + priceLine[0].length);
  } else if (match && match.index !== undefined) {
    let stripLen = matchedCurrency ? match[0].length : match[1]!.length;
    if (
      content[match.index - 1] === " " &&
      content[match.index + stripLen] === " "
    ) {
      stripLen += 1;
    }
    withoutPrice =
      content.slice(0, match.index) + content.slice(match.index + stripLen);
  }

  const cleanContent = withoutPrice
    .replace(/#zapsnag/gi, "")
    .replace(imageRegex, "")
    .trim();

  const title =
    cleanContent.length > 0
      ? cleanContent.length > 50
        ? cleanContent.substring(0, 50) + "..."
        : cleanContent
      : "Flash Sale Item";

  const quantity = Number(
    event.tags.find(([name]) => name === "quantity")?.[1]
  );

  return {
    id: event.id,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    title: title,
    summary: content,
    publishedAt: String(event.created_at),
    images: [normalizeProductImageUrl(image)],
    categories: ["zapsnag"],
    location: "Global",
    price: price,
    priceStatus: "known",
    currency: currency,
    totalCost: price,
    ...(Number.isSafeInteger(quantity) && quantity > 0 && { quantity }),
    shippingType: "Free",
    d: "zapsnag",
    status: "active",
    rawEvent: event,
    ...(parseAgeRestriction(event.tags)
      ? {
          ageRestriction: parseAgeRestriction(event.tags),
          contentWarning: true,
        }
      : {}),
  };
};

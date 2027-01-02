import { NostrEvent } from "@/utils/types/types";
import { ProductData } from "./product-parser-functions";
import { normalizeProductImageUrl } from "@/utils/images";
import { parseAgeRestriction } from "@/utils/parsers/canonical-product-parser";

export const parseZapsnagNote = (event: NostrEvent): ProductData => {
  const content = event.content;

  const priceRegex =
    /(?:price|cost|⚡)\s*[:=-]?\s*(\d+[\d,]*)\s*(sats?|satoshis?|usd|eur)?/i;
  // The listing form writes its price line last, right before the hashtag. The
  // description can mention other prices, even a whole earlier flash sale.
  const priceLines = [...content.matchAll(/^Price: .*(?=\n\n#zapsnag$)/gm)];
  const priceLine = priceLines[priceLines.length - 1];
  const match = (priceLine?.[0] ?? content).match(priceRegex);

  let price = 0;
  let currency = "sats";

  if (match && match[1]) {
    price = parseInt(match[1].replace(/,/g, ""));
    if (match[2]) {
      const curr = match[2].toLowerCase();
      if (curr.includes("usd")) currency = "USD";
      else if (curr.includes("eur")) currency = "EUR";
    }
  }

  const imageRegex = /(https?:\/\/[^\s]+\.(?:png|jpg|jpeg|gif|webp))/i;
  const imageMatch = content.match(imageRegex);
  let image = imageMatch ? imageMatch[0] : `https://robohash.org/${event.id}`;

  if (!image.startsWith("http")) {
    image = `https://robohash.org/${event.id}`;
  }

  const withoutPrice = priceLine
    ? content.slice(0, priceLine.index) +
      content.slice(priceLine.index + priceLine[0].length)
    : content.replace(priceRegex, "");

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
  const expiration = Number(
    event.tags.find(([name]) => name === "valid_until")?.[1]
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
    ...(Number.isSafeInteger(expiration) && expiration > 0 && { expiration }),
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

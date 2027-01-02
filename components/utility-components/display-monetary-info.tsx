import {
  calculateTotalCost,
  type ProductMonetaryInfo,
} from "@/utils/parsers/product-tag-helpers";

export { calculateTotalCost };

const compactPriceFormatter = new Intl.NumberFormat("en-GB", {
  notation: "compact",
  compactDisplay: "short",
  maximumFractionDigits: 2,
});

const exactPriceFormatter = new Intl.NumberFormat("en-GB", {
  maximumFractionDigits: 8,
});

// Compact notation rounds to two significant digits (19.99 became "20", 1,049
// became "1k"), so a card showed a different price from the one charged. Use
// it only when no digit is lost ("11.7k", "50k", "1.23m"); otherwise show the
// full number.
export function formatCardAmount(amount: number): string {
  const size = Math.abs(amount);
  const unit =
    size >= 1e12
      ? 1e12
      : size >= 1e9
        ? 1e9
        : size >= 1e6
          ? 1e6
          : size >= 1e3
            ? 1e3
            : 0;
  // Two decimals of the unit are kept: 11,710 is "11.71k", 1,049 is not.
  if (unit && amount % (unit / 100) === 0) {
    return compactPriceFormatter.format(amount);
  }
  return exactPriceFormatter.format(amount);
}

function formatCardPrice(price: number | undefined, currency: string) {
  return price === undefined
    ? "No price"
    : `${formatCardAmount(Number(price))} ${currency}`.trim();
}

function getShippingLabel({
  shippingType,
  shippingCost,
  currency,
}: ProductMonetaryInfo) {
  if (shippingType === "Added Cost")
    return `+ ${formatCardAmount(Number(shippingCost))} ${currency} Shipping`;
  else if (shippingType === "Free") return "- Free Shipping";
  else if (shippingType === "Pickup") return "- Pickup Only";
  else if (shippingType == "Free/Pickup") return "- Free / Pickup";
  else return "";
}

/** The price of a listing with its shipping option, e.g. "20 USD + 5 USD Shipping". */
export function formatListingPrice(monetaryInfo: ProductMonetaryInfo): string {
  const { price, currency } = monetaryInfo;
  return `${formatCardPrice(price, currency)} ${getShippingLabel(monetaryInfo)}`.trim();
}

export default function CompactPriceDisplay({
  monetaryInfo,
}: {
  monetaryInfo: ProductMonetaryInfo;
}) {
  return (
    <div className="inline-block h-[30px] max-w-[70%] overflow-hidden rounded-md bg-black px-3 text-ellipsis whitespace-nowrap text-cyan-50 opacity-50">
      <span className="font-semibold">{formatListingPrice(monetaryInfo)}</span>
    </div>
  );
}

export function DisplayCheckoutCost({
  monetaryInfo,
}: {
  monetaryInfo: ProductMonetaryInfo;
}) {
  const { shippingType, price, currency } = monetaryInfo;

  const formattedPrice = formatWithCommas(price ?? 0, currency);

  return (
    <div>
      <p className="text-light-text dark:text-dark-text text-lg font-semibold">
        {formattedPrice}
      </p>
      {shippingType && (
        <p className="text-light-text dark:text-dark-text mb-4 text-sm">
          Shipping: {shippingType}
        </p>
      )}
    </div>
  );
}

export function formatWithCommas(amount: number, currency: string) {
  if (!amount || amount === 0) {
    // If the amount is 0, directly return "0" followed by the currency
    return `0 ${currency}`;
  }
  const [integerPart, fractionalPart] = amount.toString().split(".");
  // Add commas to the integer part
  const integerWithCommas = integerPart!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  // Concatenate the fractional part if it exists
  const formattedAmount = fractionalPart
    ? `${integerWithCommas}.${fractionalPart}`
    : integerWithCommas;
  return `${formattedAmount} ${currency}`;
}

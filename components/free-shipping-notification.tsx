import { useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { XMarkIcon, TruckIcon } from "@heroicons/react/24/outline";
import { getSatoshiValue } from "@getalby/lightning-tools";
import currencySelection from "@/public/currencySelection.json";
import { ShopProfile } from "@/utils/types/types";
import { ProductData } from "@/utils/parsers/product-parser-functions";
import {
  computeProductPricing,
  computeSellerFreeShippingStatus,
  getFreeShippingThresholdsToConvert,
} from "@/utils/cart-totals";

interface SellerProgress {
  sellerPubkey: string;
  sellerName: string;
  currentTotal: number;
  threshold: number;
  currency: string;
  percentage: number;
  amountAway: number;
}

interface SatsConversion {
  // The thresholds the amounts were converted for, so a conversion made for
  // an earlier cart is never applied to the current one.
  thresholdsToConvert: ThresholdToConvert[];
  productTotalsInSats: Record<string, number>;
  freeShippingThresholdsInSats: Record<string, number>;
}

type ThresholdToConvert = ReturnType<
  typeof getFreeShippingThresholdsToConvert
>[number];

// Same conversion as the cart page: sats pass through and supported fiat
// currencies go through getSatoshiValue, rounded to whole sats.
const convertToSats = async (
  amount: number,
  currency: string
): Promise<number> => {
  const lower = currency.toLowerCase();
  if (lower === "sats" || lower === "sat") return amount;
  if (!currencySelection.hasOwnProperty(currency.toUpperCase())) {
    throw new Error(`${currency} is not a supported currency.`);
  }
  return Math.round(await getSatoshiValue({ amount, currency }));
};

const getBasePrice = (product: ProductData): number =>
  product.bulkPrice ??
  product.volumePrice ??
  product.weightPrice ??
  product.price ??
  0;

export default function FreeShippingNotification({
  isVisible,
  onClose,
  shopData,
  cart,
}: {
  isVisible: boolean;
  onClose: () => void;
  shopData: Map<string, ShopProfile>;
  cart: ProductData[];
}) {
  const [satsConversion, setSatsConversion] = useState<SatsConversion>();

  const quantities = useMemo(
    () =>
      Object.fromEntries(
        cart.map((item) => [item.id, item.selectedQuantity || 1])
      ),
    [cart]
  );

  // A seller whose threshold is in another currency than one of their items
  // is compared in sats, like the cart does.
  const thresholdsToConvert = useMemo(
    () =>
      getFreeShippingThresholdsToConvert({
        products: cart,
        getShopProfileContent: (pubkey) => shopData.get(pubkey)?.content,
      }),
    [cart, shopData]
  );

  useEffect(() => {
    if (!isVisible || thresholdsToConvert.length === 0) return;
    let cancelled = false;
    const convert = async () => {
      const freeShippingThresholdsInSats: Record<string, number> = {};
      const productTotalsInSats: Record<string, number> = {};
      for (const { pubkey, threshold, currency } of thresholdsToConvert) {
        try {
          freeShippingThresholdsInSats[pubkey] = await convertToSats(
            threshold,
            currency
          );
          for (const item of cart.filter((i) => i.pubkey === pubkey)) {
            const pricing = computeProductPricing({
              id: item.id,
              priceSats: await convertToSats(getBasePrice(item), item.currency),
              shippingSats: 0,
              discountPercent: 0,
              quantity: quantities[item.id],
            });
            if (pricing.status === "priced") {
              productTotalsInSats[item.id] = pricing.price;
            }
          }
        } catch (err) {
          // Without a rate the progress for this seller can't be shown.
          console.warn("Failed to convert free-shipping amounts:", err);
          delete freeShippingThresholdsInSats[pubkey];
        }
      }
      if (!cancelled) {
        setSatsConversion({
          thresholdsToConvert,
          productTotalsInSats,
          freeShippingThresholdsInSats,
        });
      }
    };
    convert();
    return () => {
      cancelled = true;
    };
  }, [isVisible, thresholdsToConvert, cart, quantities]);

  const sellerProgresses = useMemo(() => {
    if (!isVisible) return [];

    const isCurrent =
      satsConversion?.thresholdsToConvert === thresholdsToConvert;
    const productTotalsInSats = isCurrent
      ? satsConversion.productTotalsInSats
      : {};
    const freeShippingThresholdsInSats = isCurrent
      ? satsConversion.freeShippingThresholdsInSats
      : {};
    // Leave out a seller that needs converting until every amount for them is
    // in sats, so the popup never shows a progress based on missing totals.
    const unconvertedSellers = new Set(
      thresholdsToConvert
        .map(({ pubkey }) => pubkey)
        .filter(
          (pubkey) =>
            freeShippingThresholdsInSats[pubkey] === undefined ||
            cart.some(
              (item) =>
                item.pubkey === pubkey &&
                productTotalsInSats[item.id] === undefined
            )
        )
    );

    const statusBySeller = computeSellerFreeShippingStatus({
      products: cart
        .filter((item) => !unconvertedSellers.has(item.pubkey))
        .map((item) => ({ ...item, price: item.price ?? 0 })),
      quantities,
      appliedDiscounts: {},
      getShopProfileContent: (pubkey) => shopData.get(pubkey)?.content,
      productTotalsInSats,
      freeShippingThresholdsInSats,
    });

    const progresses: SellerProgress[] = [];
    for (const [pubkey, status] of Object.entries(statusBySeller)) {
      progresses.push({
        sellerPubkey: pubkey,
        sellerName: shopData.get(pubkey)?.content.name || "",
        currentTotal: status.sellerSubtotal,
        threshold: status.threshold,
        currency: status.currency,
        percentage: status.qualifies
          ? 100
          : Math.min((status.sellerSubtotal / status.threshold) * 100, 100),
        amountAway: status.qualifies
          ? 0
          : Math.max(status.threshold - status.sellerSubtotal, 0),
      });
    }

    return progresses;
  }, [
    isVisible,
    shopData,
    cart,
    quantities,
    thresholdsToConvert,
    satsConversion,
  ]);

  useEffect(() => {
    if (!isVisible) return;
    const timer = setTimeout(() => {
      onClose();
    }, 6000);
    return () => clearTimeout(timer);
  }, [isVisible, onClose]);

  if (sellerProgresses.length === 0 && isVisible) {
    return null;
  }

  return (
    <AnimatePresence>
      {isVisible && sellerProgresses.length > 0 && (
        <motion.div
          initial={{ opacity: 0, x: 50, y: -10 }}
          animate={{ opacity: 1, x: 0, y: 0 }}
          exit={{ opacity: 0, x: 50, y: -10 }}
          transition={{ type: "spring", stiffness: 300, damping: 25 }}
          className="bg-light-fg dark:bg-dark-fg fixed top-20 right-4 z-50 w-80 rounded-lg border border-gray-200 p-4 shadow-lg dark:border-gray-700"
        >
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TruckIcon className="text-light-text dark:text-dark-text h-5 w-5" />
              <span className="text-light-text dark:text-dark-text text-sm font-bold">
                Free Shipping Progress
              </span>
            </div>
            <button
              onClick={onClose}
              className="rounded-md p-0.5 transition-colors hover:bg-gray-200 dark:hover:bg-gray-600"
            >
              <XMarkIcon className="text-light-text dark:text-dark-text h-4 w-4" />
            </button>
          </div>
          <div className="space-y-3">
            {sellerProgresses.map((progress) => (
              <div key={progress.sellerPubkey}>
                {progress.sellerName && (
                  <p className="text-light-text dark:text-dark-text mb-1 text-xs font-semibold">
                    {progress.sellerName}
                  </p>
                )}
                {progress.amountAway > 0 ? (
                  <p className="mb-1 text-xs text-gray-600 dark:text-gray-400">
                    {progress.amountAway.toFixed(2)} {progress.currency} away
                    from free shipping!
                  </p>
                ) : (
                  <p className="mb-1 text-xs font-bold text-green-600 dark:text-green-400">
                    Free shipping unlocked!
                  </p>
                )}
                <div className="h-2 w-full overflow-hidden rounded-full border border-gray-300 bg-gray-200 dark:border-gray-600 dark:bg-gray-700">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${progress.percentage}%` }}
                    transition={{ duration: 0.5, ease: "easeOut" }}
                    className={`h-full rounded-full ${
                      progress.percentage >= 100
                        ? "bg-green-500"
                        : "bg-shopstr-purple dark:bg-shopstr-yellow"
                    }`}
                  />
                </div>
              </div>
            ))}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

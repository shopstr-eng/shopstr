import { useEffect, useState, useContext, useMemo, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import {
  Button,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  Input,
} from "@heroui/react";
import {
  PlusIcon,
  MinusIcon,
  ShoppingBagIcon,
  XCircleIcon,
  TruckIcon,
} from "@heroicons/react/24/outline";
import {
  SHOPSTRBUTTONCLASSNAMES,
  ShippingOptionsType,
} from "@/utils/STATIC-VARIABLES";
import {
  parseTags,
  type ProductData,
} from "@/utils/parsers/product-parser-functions";
import CartInvoiceCard from "../../components/cart-invoice-card";
import { getSatoshiValue } from "@getalby/lightning-tools";
import currencySelection from "../../public/currencySelection.json";
import { ShopMapContext, ProfileMapContext } from "@/utils/context/context";
import { nip19 } from "nostr-tools";
import StorefrontThemeWrapper from "@/components/storefront/storefront-theme-wrapper";
import ConfirmationModal from "@/components/utility-components/confirmation-modal";
import ProtectedRoute from "@/components/utility-components/protected-route";
import RestrictedMedia from "@/components/age-restriction/restricted-media";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { CartDiscountsMap, isCartDiscountsMap } from "@/utils/cart-discounts";
import { isSellerP2pkEscrowActive } from "@/utils/cashu/p2pk-checkout";
import { mapWithConcurrency } from "@/utils/concurrency";
import {
  computeProductPricing,
  computeSellerFreeShippingStatus,
  getCartUnitShippingCost,
  getFreeShippingThresholdsToConvert,
  ProductPricingResult,
  summarizeSellerCartGroup,
} from "@/utils/cart-totals";
import { normalizeStoredProductImages } from "@/utils/images";
import {
  refreshCartListings,
  type CartListingUpdate,
} from "@/utils/payments/cart-listing-updates";
import {
  getAvailableStock,
  getListingStock,
} from "@/utils/payments/listing-pricing";

const CART_PRICE_CONVERSION_CONCURRENCY = 6;

function getCartItemStock(product: ProductData): number | undefined {
  const listingStock = getListingStock(product);
  if (
    !product.selectedSize ||
    (listingStock !== undefined && listingStock < 1)
  ) {
    return listingStock;
  }

  if (product.sizeQuantities instanceof Map) {
    return getAvailableStock(product, product.selectedSize);
  }

  // JSON storage drops the Map entries. The saved event still has the size tags.
  const savedListing = product.rawEvent && parseTags(product.rawEvent);
  return savedListing
    ? getAvailableStock(savedListing, product.selectedSize)
    : undefined;
}

interface QuantitySelectorProps {
  product: ProductData;
  value: number;
  onChange: (newValue: number) => void;
}

function QuantitySelector({ product, value, onChange }: QuantitySelectorProps) {
  const stock = useMemo(() => getCartItemStock(product), [product]);
  // The typed text is only checked when the buyer leaves the field, so they
  // can clear it or start with 0 without it jumping back to 1 mid-typing.
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState("");
  if (stock === undefined) return null;

  // With a bundle selected, the quantity counts bundles and each one takes
  // its units from the stock.
  const bundleUnits =
    product.selectedBulkOption && product.selectedBulkOption > 1
      ? product.selectedBulkOption
      : 1;
  const max = Math.floor(stock / bundleUnits);
  if (max < 1) {
    return <p className="mt-2 text-sm text-red-500">Out of stock</p>;
  }
  const inStock =
    bundleUnits > 1
      ? `${max} ${max === 1 ? "bundle" : "bundles"} in stock`
      : `${max} in stock`;

  const changeQuantity = (next: number) => {
    setNote("");
    onChange(Math.min(Math.max(next, 1), max));
  };

  const commitDraft = () => {
    if (draft === null) return;
    // Number reads the whole value, so pasted forms like 1e1 count as 10.
    const typed = Number(draft);
    const quantity = Math.floor(typed);
    if (!(quantity >= 1)) {
      setNote("Quantity set to 1");
      onChange(1);
    } else if (quantity > max) {
      setNote(`Only ${inStock}, quantity set to ${max}`);
      onChange(max);
    } else {
      if (quantity !== typed) setNote(`Quantity set to ${quantity}`);
      onChange(quantity);
    }
    setDraft(null);
  };

  return (
    <div className="mt-2">
      <p className="mb-2 text-sm text-green-600">{inStock}</p>
      <div className="mt-2 flex items-center space-x-2 rounded-full px-2 py-1">
        <button
          aria-label="Decrease quantity"
          onClick={() => changeQuantity(value - 1)}
          disabled={value <= 1}
          className="flex h-8 w-8 items-center justify-center rounded-full text-black disabled:opacity-50 dark:text-white"
        >
          <MinusIcon className="h-4 w-4" />
        </button>
        <input
          aria-label="Quantity"
          type="number"
          // A string makes React rewrite leftover text like 05 or 1e1 after a commit.
          value={draft ?? String(value)}
          onChange={(e) => {
            setNote("");
            setDraft(e.target.value);
          }}
          onBlur={commitDraft}
          min={1}
          max={max}
          className="w-12 rounded-md bg-white text-center text-gray-900 outline-none dark:bg-gray-800 dark:text-gray-100 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <button
          aria-label="Increase quantity"
          onClick={() => changeQuantity(value + 1)}
          disabled={value >= max}
          className="flex h-8 w-8 items-center justify-center rounded-full text-black disabled:opacity-50 dark:text-white"
        >
          <PlusIcon className="h-4 w-4" />
        </button>
      </div>
      {note ? (
        <p className="mt-1 text-xs text-red-500">{note}</p>
      ) : (
        value === max &&
        max > 1 && (
          <p className="mt-1 text-xs text-red-500">Maximum quantity reached</p>
        )
      )}
    </div>
  );
}

export default function Component() {
  const shopContext = useContext(ShopMapContext);
  const profileContext = useContext(ProfileMapContext);

  const renderP2pkCartBadge = (sellerPubkey: string) => {
    const p2pk = profileContext.profileData.get(sellerPubkey)?.content.p2pk;
    if (!isSellerP2pkEscrowActive(p2pk)) return null;
    return (
      <div className="mt-2 inline-flex items-center gap-1 rounded-full border border-yellow-500/30 bg-yellow-500/10 px-2 py-1 text-[11px] font-medium text-yellow-700 dark:text-yellow-300">
        🔒 P2PK Escrow · {p2pk!.refundDelayDays}d reclaim opens
      </div>
    );
  };

  const [products, setProducts] = useState<ProductData[]>([]);
  const [satPrices, setSatPrices] = useState<{ [key: string]: number | null }>(
    {}
  );
  const [productTotalsInSats, setProductTotalsInSats] = useState<{
    [key: string]: number;
  }>({});
  const [subtotal, setSubtotal] = useState<number>(0);
  const [shippingTypes, setShippingTypes] = useState<{
    [key: string]: ShippingOptionsType;
  }>({});

  // Initialize quantities state
  const initializeQuantities = (products: ProductData[]) => {
    const initialQuantities: { [key: string]: number } = {};
    products.forEach((product) => {
      initialQuantities[product.id] = 1;
    });
    return initialQuantities;
  };

  // Use the initialized quantities
  const [quantities, setQuantities] = useState<{ [key: string]: number }>(() =>
    initializeQuantities(products)
  );
  const [isBeingPaid, setIsBeingPaid] = useState(false);
  const [listingUpdates, setListingUpdates] = useState<CartListingUpdate[]>([]);
  const [listingReview, setListingReview] = useState<
    ReturnType<typeof refreshCartListings>["needsReview"]
  >(new Map());
  const [cartUpdateMessage, setCartUpdateMessage] = useState("");
  const [isRepricingCart, setIsRepricingCart] = useState(false);
  const [showClearCartModal, setShowClearCartModal] = useState(false);
  const clearCartGenerationRef = useRef(0);
  const [sfSellerPubkey, setSfSellerPubkey] = useState("");
  const [sfShopSlug, setSfShopSlug] = useState("");
  const [excludedItemCount, setExcludedItemCount] = useState(0);

  const [invoiceIsPaid, setInvoiceIsPaid] = useState(false);
  const [invoiceGenerationFailed, setInvoiceGenerationFailed] = useState(false);
  const [cashuPaymentSent, setCashuPaymentSent] = useState(false);
  const [cashuPaymentFailed, setCashuPaymentFailed] = useState(false);

  const [discountCodes, setDiscountCodes] = useState<{
    [pubkey: string]: string;
  }>({});
  const [appliedDiscounts, setAppliedDiscounts] = useState<{
    [pubkey: string]: number;
  }>({});
  const [discountErrors, setDiscountErrors] = useState<{
    [pubkey: string]: string;
  }>({});
  const [isValidatingDiscounts, setIsValidatingDiscounts] = useState(false);

  // Group products by seller pubkey
  const productsBySeller = products.reduce(
    (acc, product) => {
      if (!acc[product.pubkey]) {
        acc[product.pubkey] = [];
      }
      acc[product.pubkey]!.push(product);
      return acc;
    },
    {} as { [pubkey: string]: ProductData[] }
  );

  const getSellerName = (pubkey: string): string => {
    const shopProfile = shopContext.shopData.get(pubkey);
    if (shopProfile?.content?.name) return shopProfile.content.name;
    const profile = profileContext.profileData.get(pubkey);
    if (profile?.content?.name) return profile.content.name;
    return nip19.npubEncode(pubkey).slice(0, 12) + "...";
  };

  const getSellerNpub = (pubkey: string): string => {
    return nip19.npubEncode(pubkey);
  };

  const [freeShippingThresholdsInSats, setFreeShippingThresholdsInSats] =
    useState<Record<string, number>>({});

  // Thresholds in a different currency than the seller's products are
  // compared in sats, matching the server-side cart pricing route.
  useEffect(() => {
    let cancelled = false;
    const convertThresholds = async () => {
      const converted: Record<string, number> = {};
      const thresholds = getFreeShippingThresholdsToConvert({
        products,
        getShopProfileContent: (pubkey) =>
          shopContext.shopData.get(pubkey)?.content,
      });
      for (const { pubkey, threshold, currency } of thresholds) {
        const lower = currency.toLowerCase();
        if (lower === "sats" || lower === "sat") {
          converted[pubkey] = threshold;
          continue;
        }
        if (!currencySelection.hasOwnProperty(currency.toUpperCase())) {
          continue;
        }
        try {
          converted[pubkey] = Math.round(
            await getSatoshiValue({ amount: threshold, currency })
          );
        } catch (err) {
          // Without a rate the seller simply doesn't qualify, so shipping is
          // charged rather than silently waived.
          console.warn("Failed to convert free-shipping threshold:", err);
        }
      }
      if (!cancelled) setFreeShippingThresholdsInSats(converted);
    };
    convertThresholds();
    return () => {
      cancelled = true;
    };
  }, [products, shopContext.shopData]);

  const sellerFreeShippingStatus = computeSellerFreeShippingStatus({
    products: products.map((product) => ({
      ...product,
      price: product.price ?? 0,
    })),
    quantities,
    appliedDiscounts,
    getShopProfileContent: (pubkey) =>
      shopContext.shopData.get(pubkey)?.content,
    productTotalsInSats,
    freeShippingThresholdsInSats,
  });

  const router = useRouter();

  // Once payment lands, let the inline "Payment confirmed!" GIF play through
  // once and then push straight to the order summary page. Avoids the prior
  // friction of a "click X to dismiss" success modal.
  useEffect(() => {
    if (!invoiceIsPaid && !cashuPaymentSent) return;
    const timer = setTimeout(() => {
      setInvoiceIsPaid(false);
      setCashuPaymentSent(false);
      router.push("/order-summary");
    }, 2500);
    return () => clearTimeout(timer);
  }, [invoiceIsPaid, cashuPaymentSent, router]);

  useEffect(() => {
    const stored =
      storage.getSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY) ||
      storage.getItem(STORAGE_KEYS.SF_SELLER_PUBKEY);
    if (stored) setSfSellerPubkey(stored);
    const storedSlug =
      storage.getSessionItem(STORAGE_KEYS.SF_SHOP_SLUG) ||
      storage.getItem(STORAGE_KEYS.SF_SHOP_SLUG);
    if (storedSlug) setSfShopSlug(storedSlug);
  }, []);

  useEffect(() => {
    let isCancelled = false;
    const loadCart = async () => {
      if (typeof window === "undefined") return;

      const sfPk =
        storage.getSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY) ||
        storage.getItem(STORAGE_KEYS.SF_SELLER_PUBKEY) ||
        "";
      const storedCart = storage.getJson<ProductData[]>(STORAGE_KEYS.CART, []);
      const fullCart = normalizeStoredProductImages(storedCart);
      if (JSON.stringify(fullCart) !== JSON.stringify(storedCart)) {
        storage.setJson(STORAGE_KEYS.CART, fullCart);
      }

      let cartList = fullCart;
      if (sfPk) {
        const filtered = fullCart.filter((item) => item.pubkey === sfPk);
        if (!isCancelled) {
          setExcludedItemCount(fullCart.length - filtered.length);
        }
        cartList = filtered;
      }

      if (!isCancelled && cartList.length > 0) {
        setProducts(cartList);
        for (const item of cartList as ProductData[]) {
          if (item.selectedQuantity) {
            setQuantities((prev) => ({
              ...prev,
              [item.id]: item.selectedQuantity || 1,
            }));
          }
        }
      }

      if (cartList.length === 0) return;

      const discounts = storage.getJson<CartDiscountsMap>(
        STORAGE_KEYS.CART_DISCOUNTS,
        {}
      );
      if (!isCartDiscountsMap(discounts)) {
        storage.removeItem(STORAGE_KEYS.CART_DISCOUNTS);
        return;
      }

      if (Object.keys(discounts).length === 0) {
        return;
      }

      if (!isCancelled) {
        setIsValidatingDiscounts(true);
      }

      const clearGenerationAtStart = clearCartGenerationRef.current;

      const validatedDiscounts = await Promise.all(
        Object.entries(discounts).map(async ([pubkey, data]) => {
          if (!data || typeof data !== "object") return null;

          const code = (data as { code?: unknown }).code;
          if (typeof code !== "string" || !code.trim()) return null;

          try {
            const response = await fetch(
              `/api/db/discount-codes?validate=true&code=${encodeURIComponent(
                code
              )}&pubkey=${pubkey}`
            );

            if (!response.ok) {
              console.warn(
                `Could not verify discount code for ${pubkey} (server error ${response.status}); keeping for next load.`
              );
              return { pubkey, code, percentage: null as null };
            }

            const result = await response.json();
            if (
              result.valid &&
              typeof result.discount_percentage === "number" &&
              result.discount_percentage > 0
            ) {
              return { pubkey, code, percentage: result.discount_percentage };
            }

            return null;
          } catch (error) {
            console.error(
              `Network error revalidating discount code for ${pubkey}; keeping for next load.`,
              error
            );
            return { pubkey, code, percentage: null as null };
          }
        })
      );

      if (
        isCancelled ||
        clearCartGenerationRef.current !== clearGenerationAtStart
      ) {
        if (!isCancelled) {
          setIsValidatingDiscounts(false);
        }
        return;
      }

      const codes: { [pubkey: string]: string } = {};
      const applied: { [pubkey: string]: number } = {};
      const refreshedDiscounts: CartDiscountsMap = {};

      validatedDiscounts.forEach((entry) => {
        if (!entry) return;

        refreshedDiscounts[entry.pubkey] = { code: entry.code };

        if (entry.percentage !== null) {
          codes[entry.pubkey] = entry.code;
          applied[entry.pubkey] = entry.percentage;
        }
      });

      setDiscountCodes(codes);
      setAppliedDiscounts(applied);
      setIsValidatingDiscounts(false);

      if (Object.keys(refreshedDiscounts).length > 0) {
        storage.setJson(STORAGE_KEYS.CART_DISCOUNTS, refreshedDiscounts);
      } else {
        storage.removeItem(STORAGE_KEYS.CART_DISCOUNTS);
      }
    };

    loadCart();

    return () => {
      isCancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const fetchSatPrices = async () => {
      const prices: { [key: string]: number | null } = {};
      const shipping: { [key: string]: number } = {};
      const totals: { [key: string]: number } = {};
      let subtotalAmount = 0;
      const results = await mapWithConcurrency(
        products,
        CART_PRICE_CONVERSION_CONCURRENCY,
        async (product): Promise<ProductPricingResult> => {
          try {
            const priceSats = await convertPriceToSats(product);
            const shippingSats = await convertShippingToSats(product);
            return computeProductPricing({
              id: product.id,
              priceSats,
              shippingSats,
              discountPercent: appliedDiscounts[product.pubkey] || 0,
              quantity: quantities[product.id],
            });
          } catch (error) {
            // Outer guard for any unexpected failure during cart pricing.
            // console.warn (not console.error) keeps the Next.js dev overlay
            // from popping for a benign per-row failure — the row simply
            // renders as un-priced and is excluded from checkout.
            console.warn(
              `Error converting price for product ${product.id}:`,
              error
            );
            return { id: product.id, status: "error" };
          }
        }
      );

      for (const result of results) {
        if (result.status === "priced") {
          prices[result.id] = result.price;
          shipping[result.id] = result.shipping;
          // Store per-product totals so checkout can apply shipping later.
          totals[result.id] = result.price;
          subtotalAmount += result.price;
        } else if (result.status === "error") {
          prices[result.id] = null;
          shipping[result.id] = 0;
        }
      }

      if (!cancelled) {
        setSatPrices(prices);
        setSubtotal(subtotalAmount);
        setProductTotalsInSats(totals);
        setIsRepricingCart(false);
      }
    };

    fetchSatPrices();
    return () => {
      cancelled = true;
    };
  }, [products, quantities, appliedDiscounts]);

  useEffect(() => {
    const shippingTypeMap: { [key: string]: ShippingOptionsType } = {};
    products.forEach((product) => {
      if (product.shippingType !== undefined) {
        shippingTypeMap[product.id] = product.shippingType;
      }
    });
    setShippingTypes(shippingTypeMap);
  }, [products]);

  const updateVisibleCart = (fullCart: ProductData[]) => {
    const visibleCart = sfSellerPubkey
      ? fullCart.filter((product) => product.pubkey === sfSellerPubkey)
      : fullCart;
    setProducts(visibleCart);
    setExcludedItemCount(fullCart.length - visibleCart.length);
  };

  const toggleCheckout = () => {
    if (isBeingPaid) {
      const savedCart = storage.getJson<ProductData[]>(STORAGE_KEYS.CART, []);
      updateVisibleCart(normalizeStoredProductImages(savedCart));
    }
    setIsBeingPaid(!isBeingPaid);
  };

  const saveCart = (fullCart: ProductData[]) => {
    storage.setJson(STORAGE_KEYS.CART, fullCart);
    updateVisibleCart(fullCart);
  };

  const handleListingsChanged = (updates: CartListingUpdate[]) => {
    setListingUpdates(updates);
    setCartUpdateMessage(
      "A listing in your cart changed. Review the updates before paying."
    );
    setIsBeingPaid(false);
  };

  const handleReviewListingUpdates = () => {
    try {
      const storedCart = storage.getJson<ProductData[]>(STORAGE_KEYS.CART, []);
      const refreshed = refreshCartListings(
        storedCart,
        listingUpdates,
        quantities
      );
      saveCart(refreshed.products);
      setQuantities(refreshed.quantities);
      setListingReview(refreshed.needsReview);
      setListingUpdates([]);
      setIsRepricingCart(true);
      setCartUpdateMessage(
        refreshed.needsReview.size
          ? "Check the items marked below before continuing."
          : "Cart updated. Review the new details before paying."
      );
    } catch {
      setCartUpdateMessage("Could not update your cart. Please try again.");
    }
  };

  const handleQuantityChange = (productId: string, quantity: number) => {
    // The visible cart can exclude other shops or lag behind another tab.
    const cart = storage.getJson<ProductData[]>(STORAGE_KEYS.CART, [], {
      validate: Array.isArray,
    });
    const item = cart.find((product) => product.id === productId);
    if (!item) {
      updateVisibleCart(cart);
      return;
    }
    item.selectedQuantity = quantity;
    storage.setJson(STORAGE_KEYS.CART, cart);
    setQuantities((previous) => ({ ...previous, [productId]: quantity }));
  };

  const handleRemoveFromCart = (productId: string) => {
    const cartContent = storage.getJson<ProductData[]>(STORAGE_KEYS.CART, []);
    if (cartContent.length > 0) {
      saveCart(cartContent.filter((product) => product.id !== productId));
      const remainingUpdates = listingUpdates.filter(
        (update) => update.productId !== productId
      );
      if (remainingUpdates.length !== listingUpdates.length) {
        setListingUpdates(remainingUpdates);
        if (!remainingUpdates.length) setCartUpdateMessage("");
      }
      if (listingReview.has(productId)) {
        const remainingReview = new Map(listingReview);
        remainingReview.delete(productId);
        setListingReview(remainingReview);
        if (!remainingReview.size) setCartUpdateMessage("");
      }
    }
  };

  const handleClearCart = () => {
    clearCartGenerationRef.current += 1;
    if (sfSellerPubkey) {
      const cartContent = storage.getJson<ProductData[]>(STORAGE_KEYS.CART, []);
      saveCart(
        cartContent.filter((product) => product.pubkey !== sfSellerPubkey)
      );
      const discounts = storage.getJson<CartDiscountsMap>(
        STORAGE_KEYS.CART_DISCOUNTS,
        {}
      );
      if (discounts[sfSellerPubkey]) {
        delete discounts[sfSellerPubkey];
        storage.setJson(STORAGE_KEYS.CART_DISCOUNTS, discounts);
      }
      setDiscountCodes((prev) => ({ ...prev, [sfSellerPubkey]: "" }));
      setAppliedDiscounts((prev) => ({ ...prev, [sfSellerPubkey]: 0 }));
      setDiscountErrors((prev) => ({ ...prev, [sfSellerPubkey]: "" }));
    } else {
      saveCart([]);
      storage.removeItem(STORAGE_KEYS.CART_DISCOUNTS);
      setQuantities({});
      setDiscountCodes({});
      setAppliedDiscounts({});
      setDiscountErrors({});
    }
    setListingUpdates([]);
    setListingReview(new Map());
    setCartUpdateMessage("");
    setShowClearCartModal(false);
  };

  const renderListingReview = (productId: string) => {
    const review = listingReview.get(productId);
    return (
      review && (
        <p className="mt-2 text-sm">
          {review.message}{" "}
          <Link href={review.href} className="underline">
            View updated listing
          </Link>
        </p>
      )
    );
  };

  // The server rejects the whole cart quote for any code it does not accept.
  const appliedDiscountCodes = Object.fromEntries(
    Object.entries(discountCodes).filter(
      ([pubkey]) => (appliedDiscounts[pubkey] ?? 0) > 0
    )
  );

  const handleApplyDiscount = async (pubkey: string) => {
    const code = discountCodes[pubkey];
    if (!code?.trim()) {
      setDiscountErrors({
        ...discountErrors,
        [pubkey]: "Please enter a discount code",
      });
      return;
    }

    const clearGenerationAtStart = clearCartGenerationRef.current;

    try {
      const response = await fetch(
        `/api/db/discount-codes?validate=true&code=${encodeURIComponent(
          code
        )}&pubkey=${pubkey}`
      );

      if (clearCartGenerationRef.current !== clearGenerationAtStart) {
        return;
      }

      if (!response.ok) {
        setDiscountErrors({
          ...discountErrors,
          [pubkey]: "Failed to validate discount code",
        });
        return;
      }

      const result = await response.json();

      if (clearCartGenerationRef.current !== clearGenerationAtStart) {
        return;
      }

      if (result.valid && result.discount_percentage) {
        setAppliedDiscounts({
          ...appliedDiscounts,
          [pubkey]: result.discount_percentage,
        });
        setDiscountErrors({ ...discountErrors, [pubkey]: "" });

        // Save to storage
        const discounts = storage.getJson<CartDiscountsMap>(
          STORAGE_KEYS.CART_DISCOUNTS,
          {}
        );
        discounts[pubkey] = {
          code: code,
        };
        storage.setJson(STORAGE_KEYS.CART_DISCOUNTS, discounts);
      } else {
        setDiscountErrors({
          ...discountErrors,
          [pubkey]: "Invalid or expired discount code",
        });
        setAppliedDiscounts({ ...appliedDiscounts, [pubkey]: 0 });
      }
    } catch (error) {
      if (clearCartGenerationRef.current !== clearGenerationAtStart) {
        return;
      }
      console.error("Failed to apply discount:", error);
      setDiscountErrors({
        ...discountErrors,
        [pubkey]: "Failed to apply discount code",
      });
      setAppliedDiscounts({ ...appliedDiscounts, [pubkey]: 0 });
    }
  };

  const handleRemoveDiscount = (pubkey: string) => {
    setDiscountCodes({ ...discountCodes, [pubkey]: "" });
    setAppliedDiscounts({ ...appliedDiscounts, [pubkey]: 0 });
    setDiscountErrors({ ...discountErrors, [pubkey]: "" });

    // Remove from storage
    const discounts = storage.getJson<CartDiscountsMap>(
      STORAGE_KEYS.CART_DISCOUNTS,
      {}
    );
    if (Object.keys(discounts).length > 0) {
      delete discounts[pubkey];
      storage.setJson(STORAGE_KEYS.CART_DISCOUNTS, discounts);
    }
  };

  const convertPriceToSats = async (product: ProductData): Promise<number> => {
    const basePrice =
      product.bulkPrice !== undefined
        ? product.bulkPrice
        : product.volumePrice !== undefined
          ? product.volumePrice
          : product.weightPrice !== undefined
            ? product.weightPrice
            : (product.price ?? 0);

    if (
      product.currency.toLowerCase() === "sats" ||
      product.currency.toLowerCase() === "sat"
    ) {
      return basePrice;
    }
    let price = 0;
    if (!currencySelection.hasOwnProperty(product.currency.toUpperCase())) {
      throw new Error(`${product.currency} is not a supported currency.`);
    } else if (
      currencySelection.hasOwnProperty(product.currency.toUpperCase()) &&
      product.currency.toLowerCase() !== "sats" &&
      product.currency.toLowerCase() !== "sat"
    ) {
      try {
        const currencyData = {
          amount: basePrice,
          currency: product.currency,
        };
        const numSats = await getSatoshiValue(currencyData);
        price = Math.round(numSats);
      } catch (err) {
        // Use console.warn (not console.error) so the Next.js dev overlay
        // doesn't escalate this expected, already-handled fallback into a
        // Runtime Error popup. The product simply renders without a sats
        // price and is excluded from checkout downstream.
        console.warn("Failed to convert price to sats:", err);
      }
    } else if (product.currency.toLowerCase() === "btc") {
      price = basePrice * 100000000;
    }
    return price;
  };

  const convertShippingToSats = async (
    product: ProductData
  ): Promise<number> => {
    const shippingCost = getCartUnitShippingCost(product);
    if (
      product.currency.toLowerCase() === "sats" ||
      product.currency.toLowerCase() === "sat"
    ) {
      return shippingCost;
    }
    let cost = 0;
    if (!currencySelection.hasOwnProperty(product.currency.toUpperCase())) {
      throw new Error(`${product.currency} is not a supported currency.`);
    } else if (
      currencySelection.hasOwnProperty(product.currency.toUpperCase()) &&
      product.currency.toLowerCase() !== "sats" &&
      product.currency.toLowerCase() !== "sat"
    ) {
      try {
        const currencyData = {
          amount: shippingCost,
          currency: product.currency,
        };
        const numSats = await getSatoshiValue(currencyData);
        cost = Math.round(numSats);
      } catch (err) {
        // Use console.warn (not console.error) so the Next.js dev overlay
        // doesn't escalate this expected, already-handled fallback into a
        // Runtime Error popup. Shipping falls back to 0 sats and the
        // outer try/catch on the caller side prevents an inconsistent row.
        console.warn("Failed to convert shipping cost to sats:", err);
      }
    } else if (product.currency.toLowerCase() === "btc") {
      cost = shippingCost * 100000000;
    }
    return cost;
  };

  return (
    <ProtectedRoute>
      <StorefrontThemeWrapper sellerPubkey={sfSellerPubkey}>
        {excludedItemCount > 0 && sfSellerPubkey && (
          <div className="mx-auto mt-20 max-w-4xl px-4">
            <div className="rounded-lg border-2 border-yellow-400 bg-yellow-50 p-3 text-sm text-yellow-800 dark:border-yellow-600 dark:bg-yellow-900/20 dark:text-yellow-200">
              {excludedItemCount} item(s) from other sellers are not shown
              because you are checking out from a storefront. Visit your{" "}
              <a
                href="/cart"
                className="font-bold underline"
                onClick={() => {
                  for (const key of [
                    STORAGE_KEYS.SF_SELLER_PUBKEY,
                    STORAGE_KEYS.SF_SHOP_SLUG,
                  ]) {
                    storage.removeSessionItem(key);
                    storage.removeItem(key);
                  }
                }}
              >
                full cart
              </a>{" "}
              to see all items.
            </div>
          </div>
        )}
        {!isBeingPaid ? (
          <div className="bg-light-bg text-light-text dark:bg-dark-bg dark:text-dark-text flex min-h-screen flex-col p-4">
            <div className="mx-auto w-full max-w-4xl pt-20">
              <div className="mb-6 flex items-center justify-between gap-4">
                <h1 className="text-left text-2xl font-bold">Shopping Cart</h1>
                {products.length > 0 && (
                  <Button
                    color="danger"
                    variant="light"
                    onClick={() => setShowClearCartModal(true)}
                  >
                    Clear Cart
                  </Button>
                )}
              </div>
              {cartUpdateMessage && (
                <div className="mb-6 space-y-2 rounded-lg border border-yellow-500 p-4">
                  <p role="status">{cartUpdateMessage}</p>
                  {listingUpdates.length > 0 && (
                    <Button onClick={handleReviewListingUpdates}>
                      Review listing updates
                    </Button>
                  )}
                </div>
              )}
              {products.length > 0 ? (
                <>
                  <div className="space-y-6">
                    {Object.entries(productsBySeller).map(
                      ([sellerPubkey, sellerProducts]) => {
                        const sellerName = getSellerName(sellerPubkey);
                        const sellerSummary = summarizeSellerCartGroup({
                          sellerProducts,
                          quantities,
                          productTotalsInSats,
                          satPrices,
                        });
                        return (
                          <div key={sellerPubkey} className="space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-300 pb-2 dark:border-gray-700">
                              <h2 className="text-base font-semibold">
                                Seller: {sellerName}
                              </h2>
                              <span className="text-sm font-medium text-gray-600 dark:text-gray-300">
                                {sellerSummary.itemCount}{" "}
                                {sellerSummary.itemCount === 1
                                  ? "item"
                                  : "items"}
                                {sellerSummary.allPriced
                                  ? ` · ${sellerSummary.subtotalSats} sats`
                                  : ""}
                              </span>
                            </div>
                            {sellerProducts.map((product) => (
                              <div
                                key={product.id}
                                className="flex flex-col rounded-lg border border-gray-300 p-4 shadow-sm md:flex-row md:items-start md:justify-between dark:border-gray-700"
                              >
                                <div className="flex w-full md:w-auto">
                                  <RestrictedMedia product={product}>
                                    <img
                                      src={product.images[0]}
                                      alt={product.title}
                                      className="mr-4 h-24 w-24 rounded-md object-cover"
                                    />
                                  </RestrictedMedia>
                                  <div className="flex-1">
                                    <div className="flex flex-col md:flex-row md:items-start md:justify-between md:gap-5">
                                      <h2 className="mb-2 text-lg md:mb-0">
                                        {product.title}
                                      </h2>
                                      <div className="flex flex-col items-end">
                                        <p className="text-lg font-bold">
                                          {product.bulkPrice !== undefined
                                            ? `${product.bulkPrice} ${product.currency}`
                                            : product.volumePrice !== undefined
                                              ? `${product.volumePrice} ${product.currency}`
                                              : product.weightPrice !==
                                                  undefined
                                                ? `${product.weightPrice} ${product.currency}`
                                                : `${product.price} ${product.currency}`}
                                        </p>
                                        {product.currency.toLowerCase() !==
                                          "sats" &&
                                          product.currency.toLowerCase() !==
                                            "sat" && (
                                            <p className="text-sm text-gray-500">
                                              {satPrices[product.id] !==
                                              undefined
                                                ? satPrices[product.id] !== null
                                                  ? `≈ ${
                                                      satPrices[product.id]
                                                    } sats`
                                                  : ""
                                                : "Loading..."}
                                            </p>
                                          )}
                                      </div>
                                    </div>
                                    {product.selectedBulkOption && (
                                      <p className="text-sm text-purple-600 dark:text-yellow-400">
                                        Bundle: {product.selectedBulkOption}{" "}
                                        units
                                      </p>
                                    )}
                                    {product.selectedSize && (
                                      <p className="text-sm">
                                        Size {product.selectedSize}
                                      </p>
                                    )}
                                    <QuantitySelector
                                      product={product}
                                      value={quantities[product.id] || 1}
                                      onChange={(quantity) =>
                                        handleQuantityChange(
                                          product.id,
                                          quantity
                                        )
                                      }
                                    />
                                    {renderP2pkCartBadge(product.pubkey)}
                                    {renderListingReview(product.id)}
                                  </div>
                                </div>
                                <div className="mt-4 flex md:mt-0 md:items-center">
                                  <Button
                                    size="sm"
                                    color="danger"
                                    variant="light"
                                    className="ml-auto"
                                    onClick={() =>
                                      handleRemoveFromCart(product.id)
                                    }
                                  >
                                    Remove
                                  </Button>
                                </div>
                              </div>
                            ))}

                            {/* Discount code section for this seller */}
                            <div className="rounded-lg border border-gray-300 p-4 shadow-sm dark:border-gray-700">
                              <h3 className="mb-3 font-semibold">
                                Have a discount code from this seller?
                              </h3>
                              {isValidatingDiscounts ? (
                                <p className="text-sm text-gray-500 dark:text-gray-400">
                                  Verifying saved discount codes&hellip;
                                </p>
                              ) : (
                                <>
                                  <div className="flex gap-2">
                                    <Input
                                      label="Discount Code"
                                      placeholder="Enter code"
                                      value={discountCodes[sellerPubkey] || ""}
                                      onChange={(e) =>
                                        setDiscountCodes({
                                          ...discountCodes,
                                          [sellerPubkey]:
                                            e.target.value.toUpperCase(),
                                        })
                                      }
                                      className="text-light-text dark:text-dark-text flex-1"
                                      disabled={
                                        appliedDiscounts[sellerPubkey]! > 0
                                      }
                                      isInvalid={!!discountErrors[sellerPubkey]}
                                      errorMessage={
                                        discountErrors[sellerPubkey]
                                      }
                                    />
                                    {appliedDiscounts[sellerPubkey]! > 0 ? (
                                      <Button
                                        color="warning"
                                        onClick={() =>
                                          handleRemoveDiscount(sellerPubkey)
                                        }
                                      >
                                        Remove
                                      </Button>
                                    ) : (
                                      <Button
                                        className={SHOPSTRBUTTONCLASSNAMES}
                                        onClick={() =>
                                          handleApplyDiscount(sellerPubkey)
                                        }
                                      >
                                        Apply
                                      </Button>
                                    )}
                                  </div>
                                  {appliedDiscounts[sellerPubkey]! > 0 && (
                                    <p className="mt-2 text-sm text-green-600 dark:text-green-400">
                                      {appliedDiscounts[sellerPubkey]}% discount
                                      applied to all items from this seller!
                                    </p>
                                  )}
                                </>
                              )}
                            </div>
                            {(() => {
                              const freeShippingStatus =
                                sellerFreeShippingStatus[sellerPubkey];
                              if (!freeShippingStatus) return null;
                              const {
                                threshold,
                                currency: thresholdCurrency,
                                sellerSubtotal,
                              } = freeShippingStatus;
                              const progress = Math.min(
                                (sellerSubtotal / threshold) * 100,
                                100
                              );
                              const remaining = Math.max(
                                threshold - sellerSubtotal,
                                0
                              );
                              const isFreeShipping =
                                freeShippingStatus.qualifies;
                              return (
                                <div className="bg-light-fg dark:bg-dark-fg rounded-lg border border-gray-300 p-4 shadow-sm dark:border-gray-700">
                                  <div className="mb-2 flex items-center gap-2">
                                    <TruckIcon className="text-shopstr-purple dark:text-shopstr-yellow h-5 w-5" />
                                    {isFreeShipping ? (
                                      <p className="text-sm font-bold text-green-600 dark:text-green-400">
                                        Free shipping from {sellerName}!
                                      </p>
                                    ) : (
                                      <p className="text-light-text dark:text-dark-text text-sm font-bold">
                                        You&apos;re {remaining.toFixed(2)}{" "}
                                        {thresholdCurrency} away from free
                                        shipping from {sellerName}!
                                      </p>
                                    )}
                                  </div>
                                  <div className="h-3 w-full overflow-hidden rounded-full border border-gray-300 bg-gray-200 dark:border-gray-600 dark:bg-gray-700">
                                    <div
                                      className={`h-full rounded-full transition-all duration-500 ${
                                        isFreeShipping
                                          ? "bg-green-500"
                                          : "bg-shopstr-purple dark:bg-shopstr-yellow"
                                      }`}
                                      style={{ width: `${progress}%` }}
                                    />
                                  </div>
                                  <div className="mt-2 flex items-center justify-between">
                                    <p className="text-xs text-gray-500 dark:text-gray-400">
                                      {sellerSubtotal.toFixed(2)} /{" "}
                                      {threshold.toFixed(2)} {thresholdCurrency}
                                    </p>
                                    {!isFreeShipping && (
                                      <Button
                                        size="sm"
                                        className={
                                          SHOPSTRBUTTONCLASSNAMES + " text-xs"
                                        }
                                        onClick={() =>
                                          router.push(
                                            sfShopSlug
                                              ? `/shop/${sfShopSlug}`
                                              : `/marketplace/${getSellerNpub(
                                                  sellerPubkey
                                                )}`
                                          )
                                        }
                                      >
                                        Shop More from {sellerName}
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              );
                            })()}
                          </div>
                        );
                      }
                    )}
                  </div>
                  <div className="mt-6 flex flex-col items-end border-t border-gray-300 pt-4 dark:border-gray-700">
                    <p className="mb-4 text-xl font-bold">
                      Subtotal ({products.length}{" "}
                      {products.length === 1 ? "item" : "items"}): {subtotal}{" "}
                      sats
                    </p>
                    <Button
                      className={SHOPSTRBUTTONCLASSNAMES}
                      onClick={toggleCheckout}
                      isDisabled={
                        isRepricingCart ||
                        listingUpdates.length > 0 ||
                        listingReview.size > 0
                      }
                      size="lg"
                    >
                      Proceed To Checkout
                    </Button>
                  </div>
                </>
              ) : (
                <div className="flex min-h-[60vh] flex-col items-center justify-center rounded-lg border border-gray-300 py-16 shadow-sm dark:border-gray-700 dark:shadow-none">
                  <div className="mb-8 flex items-center justify-center rounded-full border border-gray-300 bg-gray-100 p-6 dark:border-gray-600 dark:bg-gray-700">
                    <ShoppingBagIcon className="h-16 w-16 text-gray-800 dark:text-gray-200" />
                  </div>
                  <h2 className="text-light-text dark:text-dark-text mb-2 text-center text-3xl font-bold">
                    Your cart is empty . . .
                  </h2>
                  <p className="mb-6 max-w-md text-center text-gray-500 dark:text-gray-400">
                    Go add some items to your cart!
                  </p>
                  <Button
                    className={SHOPSTRBUTTONCLASSNAMES}
                    size="lg"
                    onClick={() =>
                      router.push(
                        sfShopSlug ? `/shop/${sfShopSlug}` : "/marketplace"
                      )
                    }
                  >
                    Continue Shopping
                  </Button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-light-bg text-light-text dark:bg-dark-bg dark:text-dark-text flex min-h-screen w-full sm:items-center sm:justify-center">
            <div className="mx-auto flex w-full flex-col pt-20">
              <div className="flex flex-col items-center">
                <CartInvoiceCard
                  products={products}
                  quantities={quantities}
                  shippingTypes={shippingTypes}
                  productTotalsInSats={productTotalsInSats}
                  subtotalCost={subtotal}
                  appliedDiscounts={appliedDiscounts}
                  discountCodes={appliedDiscountCodes}
                  shopProfiles={shopContext.shopData}
                  freeShippingThresholdsInSats={freeShippingThresholdsInSats}
                  onBackToCart={toggleCheckout}
                  onListingsChanged={handleListingsChanged}
                  setInvoiceIsPaid={setInvoiceIsPaid}
                  setInvoiceGenerationFailed={setInvoiceGenerationFailed}
                  setCashuPaymentSent={setCashuPaymentSent}
                  setCashuPaymentFailed={setCashuPaymentFailed}
                />
              </div>
            </div>
          </div>
        )}

        {/* Invoice Generation Failed Modal */}
        {invoiceGenerationFailed ? (
          <>
            <Modal
              backdrop="blur"
              isOpen={invoiceGenerationFailed}
              onClose={() => setInvoiceGenerationFailed(false)}
              classNames={{
                body: "py-6 ",
                backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
                header: "border-b-[1px] border-[#292f46]",
                footer: "border-t-[1px] border-[#292f46]",
                closeButton: "hover:bg-black/5 active:bg-white/10",
              }}
              isDismissable={true}
              scrollBehavior={"normal"}
              placement={"center"}
              size="2xl"
            >
              <ModalContent>
                <ModalHeader className="text-light-text dark:text-dark-text flex items-center justify-center">
                  <XCircleIcon className="h-6 w-6 text-red-500" />
                  <div className="ml-2">Invoice generation failed!</div>
                </ModalHeader>
                <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                  <div className="flex items-center justify-center">
                    The price and/or currency set for this listing was invalid.
                  </div>
                </ModalBody>
              </ModalContent>
            </Modal>
          </>
        ) : null}

        {/* Cashu Payment Failed Modal */}
        {cashuPaymentFailed ? (
          <>
            <Modal
              backdrop="blur"
              isOpen={cashuPaymentFailed}
              onClose={() => setCashuPaymentFailed(false)}
              classNames={{
                body: "py-6 ",
                backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
                header: "border-b-[1px] border-[#292f46]",
                footer: "border-t-[1px] border-[#292f46]",
                closeButton: "hover:bg-black/5 active:bg-white/10",
              }}
              isDismissable={true}
              scrollBehavior={"normal"}
              placement={"center"}
              size="2xl"
            >
              <ModalContent>
                <ModalHeader className="text-light-text dark:text-dark-text flex items-center justify-center">
                  <XCircleIcon className="h-6 w-6 text-red-500" />
                  <div className="ml-2">Purchase failed!</div>
                </ModalHeader>
                <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                  <div className="flex items-center justify-center">
                    You didn&apos;t have enough balance in your wallet to pay.
                  </div>
                </ModalBody>
              </ModalContent>
            </Modal>
          </>
        ) : null}
        {showClearCartModal ? (
          <ConfirmationModal
            isOpen={showClearCartModal}
            title="Clear shopping cart?"
            message={
              sfSellerPubkey
                ? `Remove all items and any applied discount code from ${getSellerName(
                    sfSellerPubkey
                  )} in your cart? Items from other shops will be kept.`
                : "Remove all items and applied discount codes from your cart? This cannot be undone."
            }
            confirmText="Clear Cart"
            cancelText="Keep Items"
            isDangerous={true}
            onConfirm={handleClearCart}
            onCancel={() => setShowClearCartModal(false)}
          />
        ) : null}
      </StorefrontThemeWrapper>
    </ProtectedRoute>
  );
}

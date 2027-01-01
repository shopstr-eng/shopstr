import { useContext, useEffect, useRef, useState } from "react";
import { isP2pkEscrowFeatureEnabled } from "@/utils/cashu/p2pk-checkout";
import { Event, nip19 } from "nostr-tools";
import parseTags, {
  ProductData,
} from "@/utils/parsers/product-parser-functions";
import { getListingSlug } from "@/utils/url-slugs";
import { useCopyToClipboard } from "@/utils/hooks/useCopyToClipboard";
import { useLocalStorageSubscription } from "@/utils/hooks/useLocalStorageSubscription";
import { ProfileWithDropdown } from "./profile/profile-dropdown";
import { DisplayCheckoutCost } from "./display-monetary-info";
import {
  toDisplayAmount,
  toDisplaySavings,
} from "@/utils/payments/display-amounts";
import { computeDiscountAmount } from "@/utils/payments/discount-amount";
import { getAvailableStock } from "@/utils/payments/listing-pricing";
import ProductInvoiceCard from "../product-invoice-card";
import { useRouter } from "next/router";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import {
  Button,
  Chip,
  Input,
  Modal,
  ModalContent,
  ModalBody,
  useDisclosure,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  Tooltip,
} from "@heroui/react";
import { locationAvatar } from "./dropdowns/location-dropdown";
import {
  FaceFrownIcon,
  FaceSmileIcon,
  ArrowLongDownIcon,
  ArrowLongUpIcon,
  EllipsisVerticalIcon,
} from "@heroicons/react/24/outline";
import {
  ReviewsContext,
  ProductContext,
  ShopMapContext,
} from "@/utils/context/context";
import FreeShippingNotification from "../free-shipping-notification";
import FailureModal from "../utility-components/failure-modal";
import SuccessModal from "../utility-components/success-modal";
import SignInModal from "../sign-in/SignInModal";
import currencySelection from "../../public/currencySelection.json";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import VolumeSelector from "./volume-selector";
import WeightSelector from "./weight-selector";
import BulkSelector from "./bulk-selector";
import ZapsnagButton from "@/components/ZapsnagButton";
import ProductRatingSummary from "@/components/product-rating-summary";
import { RawEventModal, EventIdModal } from "./modals/event-modals";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import useReportEventFlow from "./use-report-event-flow";
import { getListingReportAddress } from "@/utils/nostr/report-moderation";
import { CartDiscountsMap, isCartDiscountsMap } from "@/utils/cart-discounts";

const SUMMARY_CHARACTER_LIMIT = 100;

function readCart() {
  return storage.getJson<ProductData[]>(STORAGE_KEYS.CART, [], {
    validate: Array.isArray,
  });
}

export default function CheckoutCard({
  productData,
  setInvoiceIsPaid,
  setInvoiceGenerationFailed,
  setCashuPaymentSent,
  setCashuPaymentFailed,
  uniqueKey,
  rawEvent,
  p2pk,
}: {
  productData: ProductData;
  setInvoiceIsPaid: (invoiceIsPaid: boolean) => void;
  setInvoiceGenerationFailed: (invoiceGenerationFailed: boolean) => void;
  setCashuPaymentSent: (cashuPaymentSent: boolean) => void;
  setCashuPaymentFailed: (cashuPaymentFailed: boolean) => void;
  uniqueKey?: string;
  rawEvent?: Event;
  p2pk?: {
    enabled: boolean;
    refundDelayDays?: number;
    reclaimKeys?: string[];
  };
}) {
  const { pubkey: userPubkey, isLoggedIn } = useContext(SignerContext);
  const productEventContext = useContext(ProductContext);
  const shopMapContext = useContext(ShopMapContext);
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [showFreeShippingNotification, setShowFreeShippingNotification] =
    useState(false);
  const [showRawEventModal, setShowRawEventModal] = useState(false);
  const [showEventIdModal, setShowEventIdModal] = useState(false);

  const router = useRouter();

  const { openReportFlow, reportFlowUi } = useReportEventFlow({
    targetLabel: "listing",
    reportedPubkey: productData.pubkey,
    reportedEventId: productData.id,
    reportedAddress: getListingReportAddress(productData),
    onRequireLogin: onOpen,
  });

  const [isExpanded, setIsExpanded] = useState(false);
  const [isBeingPaid, setIsBeingPaid] = useState(false);
  const [visibleImages, setVisibleImages] = useState<string[]>([]);
  const [showAllImages, setShowAllImages] = useState(false);
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);

  const images = productData.images ?? [];
  const activeImageIndex =
    images.length > 0
      ? Math.min(Math.max(selectedImageIndex, 0), images.length - 1)
      : 0;
  const selectedImage = images[activeImageIndex];

  const showPrevImage = () => {
    if (images.length <= 1) return;
    setSelectedImageIndex((prev) => {
      const current = Math.min(Math.max(prev, 0), images.length - 1);
      return (current - 1 + images.length) % images.length;
    });
  };

  const showNextImage = () => {
    if (images.length <= 1) return;
    setSelectedImageIndex((prev) => {
      const current = Math.min(Math.max(prev, 0), images.length - 1);
      return (current + 1) % images.length;
    });
  };

  useEffect(() => {
    if (!isLightboxOpen || images.length <= 1) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        showPrevImage();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        showNextImage();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isLightboxOpen, images.length]);
  const [selectedSize, setSelectedSize] = useState<string | undefined>(
    undefined
  );
  const [hasSizes, setHasSizes] = useState(false);
  const cart = useLocalStorageSubscription<ProductData[]>(
    STORAGE_KEYS.CART,
    readCart,
    []
  );
  const isAdded = cart.some((item) => item?.id === productData.id);

  const [merchantReview, setMerchantReview] = useState(0);

  const [merchantQuality, setMerchantQuality] = useState("");

  const [showFailureModal, setShowFailureModal] = useState(false);
  const [failureText, setFailureText] = useState("");
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [successText, setSuccessText] = useState(
    "Listing URL copied to clipboard!"
  );
  const { copy } = useCopyToClipboard();

  const [selectedVolume, setSelectedVolume] = useState<string>("");
  const [selectedWeight, setSelectedWeight] = useState<string>("");
  const [selectedBulkOption, setSelectedBulkOption] = useState<string>("1");
  const [currentPrice, setCurrentPrice] = useState(productData.price ?? 0);
  const [discountCode, setDiscountCode] = useState("");
  const [appliedDiscount, setAppliedDiscount] = useState<number>(0);
  const [discountError, setDiscountError] = useState("");

  const reviewsContext = useContext(ReviewsContext);

  const hasVolumes = productData.volumes && productData.volumes.length > 0;
  const hasWeights = productData.weights && productData.weights.length > 0;
  const hasBulkPrices =
    productData.bulkPrices && productData.bulkPrices.size > 0;
  // Stock for the chosen size (or the listing), so bundles that need more
  // units than that can't be bought.
  const bundleStock = getAvailableStock(productData, selectedSize);

  useEffect(() => {
    // The invoice may already be for this bundle, so keep it during checkout.
    if (isBeingPaid) return;
    if (bundleStock !== undefined && Number(selectedBulkOption) > bundleStock) {
      setSelectedBulkOption("1");
    }
  }, [bundleStock, isBeingPaid, selectedBulkOption]);

  const isExpired = productData.expiration
    ? Date.now() / 1000 > productData.expiration
    : false;

  const isZapsnag =
    productData.d === "zapsnag" || productData.categories?.includes("zapsnag");

  useEffect(() => {
    if (
      selectedBulkOption &&
      selectedBulkOption !== "1" &&
      productData.bulkPrices
    ) {
      const bulkPrice = productData.bulkPrices.get(
        parseInt(selectedBulkOption)
      );
      if (bulkPrice !== undefined) {
        setCurrentPrice(bulkPrice);
      }
    } else if (selectedVolume && productData.volumePrices) {
      const volumePrice = productData.volumePrices.get(selectedVolume);
      if (volumePrice !== undefined) {
        setCurrentPrice(volumePrice);
      }
    } else if (selectedWeight && productData.weightPrices) {
      const weightPrice = productData.weightPrices.get(selectedWeight);
      if (weightPrice !== undefined) {
        setCurrentPrice(weightPrice);
      }
    } else {
      setCurrentPrice(productData.price ?? 0);
    }
  }, [
    selectedVolume,
    selectedWeight,
    selectedBulkOption,
    productData.price,
    productData.volumePrices,
    productData.weightPrices,
    productData.bulkPrices,
  ]);

  const p2pkIndicator = () => {
    if (!isP2pkEscrowFeatureEnabled() || !p2pk?.enabled) return null;

    const days = p2pk.refundDelayDays;

    if (!days || days <= 0) return null;

    const reclaimOpensAfter = new Date(
      Date.now() + days * 24 * 60 * 60 * 1000
    ).toLocaleDateString(undefined, {
      month: "long",
      day: "numeric",
      year: "numeric",
    });

    return (
      <div className="mb-3 rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-yellow-700 dark:text-yellow-300">
          <span>🔒</span>
          <span>P2PK Escrow Enabled</span>
        </div>

        <p className="mt-1 text-xs leading-relaxed text-gray-700 dark:text-gray-300">
          Payment ecash is locked to the seller&apos;s pubkey while the lock is
          active. After{" "}
          <span className="font-semibold">
            {days} day{days > 1 ? "s" : ""}
          </span>
          , you gain an additional reclaim spend path (manual wallet action).
          The seller may still be able to claim under Cashu rules.
        </p>

        <p className="mt-2 text-[11px] text-gray-500 dark:text-gray-400">
          Reclaim path opens after {reclaimOpensAfter}
        </p>
      </div>
    );
  };

  const toggleExpand = () => {
    setIsExpanded(!isExpanded);
  };

  const renderSummary = () => {
    if (productData.summary.length <= SUMMARY_CHARACTER_LIMIT || isExpanded) {
      return productData.summary;
    }
    return `${productData.summary.slice(0, SUMMARY_CHARACTER_LIMIT)}...`;
  };

  const calculateVisibleImages = (containerHeight: number) => {
    const imageHeight = containerHeight / 3;
    const visibleCount = Math.max(3, Math.floor(containerHeight / imageHeight));
    setVisibleImages(productData.images.slice(0, visibleCount));
  };

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (
      productData.pubkey &&
      reviewsContext.merchantReviewsData.has(productData.pubkey) &&
      typeof reviewsContext.merchantReviewsData.get(productData.pubkey) !=
        "undefined" &&
      reviewsContext.productReviewsData.has(productData.pubkey) &&
      typeof reviewsContext.productReviewsData.get(productData.pubkey) !=
        "undefined"
    ) {
      const merchantScoresMap = reviewsContext.merchantReviewsData;
      if (merchantScoresMap) {
        for (const [productPubkey, scores] of merchantScoresMap.entries()) {
          if (productPubkey === productData.pubkey) {
            const averageScore =
              scores.reduce((a, b) => a + b, 0) / scores.length;
            setMerchantReview(averageScore);
          }
        }
      }
    }
  }, [productData.pubkey, reviewsContext]);

  useEffect(() => {
    if (containerRef.current) {
      const resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          calculateVisibleImages(entry.contentRect.height);
        }
      });

      resizeObserver.observe(containerRef.current);

      return () => {
        resizeObserver.disconnect();
      };
    }
    return;
  }, [selectedImage, isBeingPaid]);

  useEffect(() => {
    setHasSizes(
      !!(
        productData.sizes &&
        productData.sizes.length > 0 &&
        productData.sizes.some(
          (size) => (productData.sizeQuantities?.get(size) || 0) > 0
        )
      )
    );
  }, [productData.sizes, productData.sizeQuantities]);

  useEffect(() => {
    if (!reviewsContext.merchantReviewsData.has(productData.pubkey)) {
      setMerchantQuality("");
    } else if (merchantReview >= 0.75) {
      setMerchantQuality("Trustworthy seller");
    } else if (merchantReview >= 0.5) {
      setMerchantQuality("Solid seller");
    } else if (merchantReview >= 0.25) {
      setMerchantQuality("Questionable seller");
    } else {
      setMerchantQuality("Don't trust, don't bother verifying");
    }
  }, [reviewsContext, merchantReview, productData.pubkey]);

  // The badge rates the seller across all their products, not this listing.
  const merchantReviewCount =
    reviewsContext.merchantReviewsData.get(productData.pubkey)?.length ?? 0;
  const merchantReviewsTooltip = `Based on ${merchantReviewCount} ${
    merchantReviewCount === 1 ? "review" : "reviews"
  } across this seller's products`;

  const toggleBuyNow = () => {
    if (isLoggedIn) {
      setIsBeingPaid(!isBeingPaid);
    } else {
      onOpen();
    }
  };

  const handleAddToCart = () => {
    if (isLoggedIn) {
      if (
        !currencySelection.hasOwnProperty(productData.currency.toUpperCase()) ||
        productData.totalCost < 1
      ) {
        setFailureText(
          "The price and/or currency set for this listing was invalid."
        );
        setShowFailureModal(true);
        return;
      }
      const productToAdd = { ...productData };

      if (selectedSize) {
        productToAdd.selectedSize = selectedSize;
      }
      if (selectedVolume) {
        productToAdd.selectedVolume = selectedVolume;
        if (productData.volumePrices) {
          const volumePrice = productData.volumePrices.get(selectedVolume);
          if (volumePrice !== undefined) {
            productToAdd.volumePrice = volumePrice;
          }
        }
      }
      if (selectedWeight) {
        productToAdd.selectedWeight = selectedWeight;
        if (productData.weightPrices) {
          const weightPrice = productData.weightPrices.get(selectedWeight);
          if (weightPrice !== undefined) {
            productToAdd.weightPrice = weightPrice;
          }
        }
      }
      if (selectedBulkOption && selectedBulkOption !== "1") {
        productToAdd.selectedBulkOption = parseInt(selectedBulkOption);
        if (productData.bulkPrices) {
          const bulkPrice = productData.bulkPrices.get(
            parseInt(selectedBulkOption)
          );
          if (bulkPrice !== undefined) {
            productToAdd.bulkPrice = bulkPrice;
          }
        }
      }

      const currentCart = readCart();
      if (currentCart.some((item) => item?.id === productToAdd.id)) {
        return;
      }
      storage.setJson(STORAGE_KEYS.CART, [...currentCart, productToAdd]);

      const sellerShop = shopMapContext.shopData.get(productData.pubkey);
      if (
        sellerShop &&
        sellerShop.content.freeShippingThreshold &&
        sellerShop.content.freeShippingThreshold > 0
      ) {
        setShowFreeShippingNotification(true);
      }

      // Store discount code if applied
      if (appliedDiscount > 0 && discountCode) {
        const discounts = storage.getJson<CartDiscountsMap>(
          STORAGE_KEYS.CART_DISCOUNTS,
          {},
          {
            removeOnError: true,
            validate: isCartDiscountsMap,
          }
        );
        discounts[productData.pubkey] = {
          code: discountCode,
        };
        storage.setJson(STORAGE_KEYS.CART_DISCOUNTS, discounts);
      }
    } else {
      onOpen();
    }
  };

  const handleShare = async () => {
    const allParsed = productEventContext.productEvents
      .filter((e: Event) => e.kind !== 1)
      .map((e: Event) => parseTags(e))
      .filter((p: ProductData | undefined): p is ProductData => !!p);

    const slug = getListingSlug(productData, allParsed);
    const listingPath = slug || productData.id;
    const shareData = {
      title: productData.title,
      url: `${window.location.origin}/listing/${listingPath}`,
    };
    if (navigator.share) {
      await navigator.share(shareData);
    } else {
      const didCopy = await copy(shareData.url);
      if (didCopy) {
        setSuccessText("Listing URL copied to clipboard!");
        setShowSuccessModal(true);
      }
    }
  };

  const handleSendMessage = (pubkeyToOpenChatWith: string) => {
    if (isLoggedIn) {
      const allParsed = productEventContext.productEvents
        .filter((e: Event) => e.kind !== 1)
        .map((e: Event) => parseTags(e))
        .filter((p: ProductData | undefined): p is ProductData => !!p);
      const slug = getListingSlug(productData, allParsed);
      const listingPath = slug || productData.id;
      const productUrl = `${window.location.origin}/listing/${listingPath}`;
      router.push({
        pathname: "/orders",
        query: {
          pk: nip19.npubEncode(pubkeyToOpenChatWith),
          isInquiry: true,
          productTitle: productData.title,
          productUrl,
        },
      });
    } else {
      onOpen();
    }
  };

  const handleApplyDiscount = async () => {
    if (!discountCode.trim()) {
      setDiscountError("Please enter a discount code");
      return;
    }

    try {
      const response = await fetch(
        `/api/db/discount-codes?validate=true&code=${encodeURIComponent(
          discountCode
        )}&pubkey=${productData.pubkey}`
      );

      if (!response.ok) {
        setDiscountError("Failed to validate discount code");
        return;
      }

      const result = await response.json();

      if (result.valid && result.discount_percentage) {
        setAppliedDiscount(result.discount_percentage);
        setDiscountError("");
      } else {
        setDiscountError("Invalid or expired discount code");
        setAppliedDiscount(0);
      }
    } catch (error) {
      console.error("Failed to apply discount:", error);
      setDiscountError("Failed to apply discount code");
      setAppliedDiscount(0);
    }
  };

  const handleRemoveDiscount = () => {
    setDiscountCode("");
    setAppliedDiscount(0);
    setDiscountError("");
  };

  const renderSizeGrid = () => {
    return (
      <div className="grid grid-cols-3 gap-2 py-1">
        {productData.sizes?.map((size) =>
          (productData.sizeQuantities?.get(size) || 0) > 0 ? (
            <button
              key={size}
              className={`rounded-md border p-2 text-sm ${
                selectedSize === size
                  ? "bg-shopstr-purple dark:bg-shopstr-yellow text-white dark:text-black"
                  : "bg-white text-black dark:bg-black dark:text-white"
              }`}
              onClick={() => setSelectedSize(size)}
            >
              {size}
            </button>
          ) : null
        )}
      </div>
    );
  };

  // Same discount as the server charges (utils/payments/listing-pricing.ts).
  const discountAmount = computeDiscountAmount(currentPrice, appliedDiscount);

  const discountedPrice =
    appliedDiscount > 0 ? currentPrice - discountAmount : currentPrice;

  const discountedTotal = discountedPrice + (productData.shippingCost ?? 0);

  const updatedProductData = {
    ...productData,
    price: discountedPrice,
    totalCost: discountedTotal,
    originalPrice: currentPrice,
    discountPercentage: appliedDiscount,
    volumePrice:
      selectedVolume && productData.volumePrices
        ? productData.volumePrices.get(selectedVolume)
        : undefined,
    weightPrice:
      selectedWeight && productData.weightPrices
        ? productData.weightPrices.get(selectedWeight)
        : undefined,
    selectedBulkOption:
      selectedBulkOption && selectedBulkOption !== "1"
        ? parseInt(selectedBulkOption)
        : undefined,
    bulkPrice:
      selectedBulkOption && selectedBulkOption !== "1" && productData.bulkPrices
        ? productData.bulkPrices.get(parseInt(selectedBulkOption))
        : undefined,
  };

  return (
    <div className="bg-light-bg dark:bg-dark-bg flex w-full items-center justify-center">
      <div className="mx-auto flex w-full flex-col">
        {!isBeingPaid ? (
          <>
            <div className="max-w-screen pt-4">
              <div
                className="mx-3 my-3 flex max-w-screen flex-row break-words whitespace-normal"
                key={uniqueKey}
              >
                <div className="w-1/2 pr-4">
                  <div className="flex w-full flex-row">
                    <div className="flex w-1/4 flex-col pr-4">
                      <div
                        ref={containerRef}
                        className="flex-1 overflow-hidden"
                      >
                        <div
                          className={`flex flex-col space-y-2 ${
                            showAllImages ? "overflow-y-auto" : ""
                          }`}
                        >
                          {(showAllImages
                            ? productData.images
                            : visibleImages
                          ).map((image, index) => (
                            <img
                              key={index}
                              src={image}
                              alt={`Product image ${index + 1}`}
                              className={`w-full cursor-pointer rounded-xl object-cover ${
                                index === activeImageIndex
                                  ? "border-shopstr-purple dark:border-shopstr-yellow border-2"
                                  : ""
                              }`}
                              style={{ aspectRatio: "1 / 1" }}
                              onClick={() => setSelectedImageIndex(index)}
                            />
                          ))}
                        </div>
                      </div>
                      {productData.images.length > 3 && (
                        <button
                          onClick={() => setShowAllImages(!showAllImages)}
                          className="mt-2 flex flex-col items-center text-sm text-purple-500 hover:text-purple-700 dark:text-yellow-500 dark:hover:text-yellow-700"
                        >
                          {showAllImages ? (
                            <ArrowLongUpIcon className="h-5 w-5" />
                          ) : (
                            <ArrowLongDownIcon className="h-5 w-5" />
                          )}
                        </button>
                      )}
                    </div>
                    <div className="relative w-3/4">
                      {selectedImage ? (
                        <button
                          type="button"
                          onClick={() => setIsLightboxOpen(true)}
                          aria-label="Enlarge product image"
                          className="focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow group block w-full cursor-zoom-in overflow-hidden rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2"
                        >
                          <img
                            src={selectedImage}
                            alt="Selected product image"
                            className="w-full rounded-xl object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                            style={{ aspectRatio: "1 / 1" }}
                          />
                        </button>
                      ) : (
                        <img
                          src={selectedImage}
                          alt="Selected product image"
                          className="w-full rounded-xl object-cover"
                          style={{ aspectRatio: "1 / 1" }}
                        />
                      )}
                      {selectedImage && (
                        <button
                          type="button"
                          onClick={() => setIsLightboxOpen(true)}
                          aria-label="Open full-size image view"
                          className="focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow absolute right-3 bottom-3 rounded-lg bg-black/65 p-2 text-white shadow-md transition hover:bg-black/85 focus-visible:outline-2"
                        >
                          <svg
                            aria-hidden="true"
                            xmlns="http://www.w3.org/2000/svg"
                            fill="none"
                            viewBox="0 0 24 24"
                            strokeWidth={1.8}
                            stroke="currentColor"
                            className="h-5 w-5"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15"
                            />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <div className="w-1/2 px-3">
                  <div className="flex w-full flex-col gap-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <ProfileWithDropdown
                        pubkey={productData.pubkey}
                        dropDownKeys={
                          productData.pubkey === userPubkey
                            ? ["shop_profile"]
                            : [
                                "shop",
                                "inquiry",
                                "copy_npub",
                                "report_profile",
                                "follow",
                              ]
                        }
                      />
                      {merchantQuality !== "" && (
                        <Tooltip
                          content={merchantReviewsTooltip}
                          placement="bottom"
                          delay={300}
                          closeDelay={0}
                        >
                          <span
                            tabIndex={0}
                            aria-label={`${merchantQuality}. ${merchantReviewsTooltip}`}
                            className="focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow inline-flex rounded-full focus-visible:outline-2 focus-visible:outline-offset-2"
                          >
                            <Chip
                              variant="flat"
                              startContent={
                                merchantReview >= 0.5 ? (
                                  <FaceSmileIcon
                                    aria-hidden="true"
                                    className={`h-4 w-4 ${
                                      merchantReview >= 0.75
                                        ? "text-green-500"
                                        : "text-green-300"
                                    }`}
                                  />
                                ) : (
                                  <FaceFrownIcon
                                    aria-hidden="true"
                                    className={`h-4 w-4 ${
                                      merchantReview >= 0.25
                                        ? "text-red-300"
                                        : "text-red-500"
                                    }`}
                                  />
                                )
                              }
                              classNames={{ base: "gap-0.5 px-2" }}
                            >
                              {merchantQuality}
                            </Chip>
                          </span>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex w-full items-start justify-between">
                    <h2 className="text-light-text dark:text-dark-text text-left text-2xl font-bold">
                      {productData.title}
                      {isExpired && (
                        <Chip color="warning" variant="flat" className="ml-2">
                          Outdated
                        </Chip>
                      )}
                    </h2>
                    {rawEvent && (
                      <Dropdown>
                        <DropdownTrigger>
                          <Button
                            isIconOnly
                            variant="light"
                            size="sm"
                            className="h-8 min-w-8"
                          >
                            <EllipsisVerticalIcon className="h-6 w-6 text-gray-500" />
                          </Button>
                        </DropdownTrigger>
                        <DropdownMenu aria-label="Event Actions">
                          {[
                            <DropdownItem
                              key="view-raw"
                              onPress={() => setShowRawEventModal(true)}
                            >
                              View Raw Event
                            </DropdownItem>,
                            <DropdownItem
                              key="view-id"
                              onPress={() => setShowEventIdModal(true)}
                            >
                              View Event ID
                            </DropdownItem>,
                            ...(productData.pubkey !== userPubkey
                              ? [
                                  <DropdownItem
                                    key="report-listing"
                                    color="danger"
                                    className="text-danger"
                                    onPress={openReportFlow}
                                  >
                                    Report Listing
                                  </DropdownItem>,
                                ]
                              : []),
                          ]}
                        </DropdownMenu>
                      </Dropdown>
                    )}
                  </div>
                  {!isZapsnag && (
                    <ProductRatingSummary
                      merchantPubkey={productData.pubkey}
                      productDTag={productData.d}
                    />
                  )}
                  {productData.expiration && (
                    <p
                      className={`mt-1 text-left text-sm ${
                        isExpired ? "font-medium text-red-500" : "text-gray-500"
                      }`}
                    >
                      {isExpired ? "Expired on: " : "Valid until: "}{" "}
                      {new Date(
                        productData.expiration * 1000
                      ).toLocaleDateString()}
                    </p>
                  )}
                  {productData.condition && (
                    <div className="text-light-text dark:text-dark-text text-left text-xs">
                      <span>Condition: {productData.condition}</span>
                    </div>
                  )}
                  {productData.restrictions && (
                    <div className="text-light-text dark:text-dark-text text-left text-xs">
                      <span>Restrictions: </span>
                      <span className="text-red-500">
                        {productData.restrictions}
                      </span>
                    </div>
                  )}
                  <div className="hidden sm:block">
                    <p className="text-light-text dark:text-dark-text mt-4 w-full text-left text-lg break-words whitespace-pre-wrap">
                      {renderSummary()}
                    </p>
                    {productData.summary.length > SUMMARY_CHARACTER_LIMIT && (
                      <button
                        onClick={toggleExpand}
                        className="mt-2 text-purple-500 hover:text-purple-700 dark:text-yellow-500 dark:hover:text-yellow-700"
                      >
                        {isExpanded ? "Show less" : "Show more"}
                      </button>
                    )}
                  </div>
                  {hasVolumes && (
                    <VolumeSelector
                      volumes={productData.volumes!}
                      volumePrices={productData.volumePrices!}
                      currency={productData.currency}
                      selectedVolume={selectedVolume}
                      onVolumeChange={setSelectedVolume}
                      isRequired={true}
                    />
                  )}
                  {hasWeights && (
                    <WeightSelector
                      weights={productData.weights!}
                      weightPrices={productData.weightPrices!}
                      currency={productData.currency}
                      selectedWeight={selectedWeight}
                      onWeightChange={setSelectedWeight}
                      isRequired={true}
                    />
                  )}
                  {hasBulkPrices && (
                    <BulkSelector
                      bulkPrices={productData.bulkPrices!}
                      basePrice={productData.price ?? 0}
                      currency={productData.currency}
                      selectedBulkOption={selectedBulkOption}
                      onBulkChange={setSelectedBulkOption}
                      availableStock={bundleStock}
                    />
                  )}
                  <div className="mt-4">
                    <DisplayCheckoutCost
                      monetaryInfo={{
                        ...updatedProductData,
                        price: toDisplayAmount(
                          discountedPrice,
                          productData.currency
                        ),
                      }}
                    />
                    {selectedBulkOption && selectedBulkOption !== "1" && (
                      <p className="text-light-text dark:text-dark-text mt-1 text-sm">
                        Bundle: {selectedBulkOption} units
                      </p>
                    )}
                  </div>

                  {isZapsnag ? (
                    <div className="mt-4">
                      <ZapsnagButton product={productData} />
                    </div>
                  ) : (
                    <>
                      {productData.pubkey !== userPubkey && (
                        <div className="mt-4 space-y-2">
                          <div className="flex gap-2">
                            <Input
                              label="Discount Code"
                              placeholder="Enter code"
                              value={discountCode}
                              onChange={(e) =>
                                setDiscountCode(e.target.value.toUpperCase())
                              }
                              className="text-light-text dark:text-dark-text flex-1"
                              disabled={appliedDiscount > 0}
                              isInvalid={!!discountError}
                              errorMessage={discountError}
                            />
                            {appliedDiscount > 0 ? (
                              <Button
                                color="warning"
                                className="h-14"
                                onClick={handleRemoveDiscount}
                              >
                                Remove
                              </Button>
                            ) : (
                              <Button
                                className={`${SHOPSTRBUTTONCLASSNAMES} h-14`}
                                onClick={handleApplyDiscount}
                              >
                                Apply
                              </Button>
                            )}
                          </div>
                          {appliedDiscount > 0 && (
                            <p className="text-sm text-green-600 dark:text-green-400">
                              {appliedDiscount}% discount applied! You save{" "}
                              {toDisplaySavings(
                                currentPrice,
                                discountAmount,
                                productData.currency
                              )}{" "}
                              {productData.currency}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="mt-3">
                        <Chip
                          key={productData.location}
                          startContent={locationAvatar(productData.location)}
                          className="min-h-fit max-w-full"
                          classNames={{
                            base: "h-auto py-1",
                            content: "whitespace-normal break-words text-wrap",
                          }}
                        >
                          {productData.location}
                        </Chip>
                      </div>
                      {p2pkIndicator()}
                      {renderSizeGrid()}
                      <div className="mt-3 flex w-full flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {productData.status !== "sold" ? (
                            <>
                              <Button
                                className={`text-dark-text dark:text-light-text min-w-fit bg-gradient-to-tr from-purple-700 via-purple-500 to-purple-700 shadow-lg dark:from-yellow-700 dark:via-yellow-500 dark:to-yellow-700 ${
                                  (hasSizes && !selectedSize) ||
                                  (hasVolumes && !selectedVolume) ||
                                  (hasWeights && !selectedWeight)
                                    ? "cursor-not-allowed opacity-50"
                                    : ""
                                }`}
                                onClick={toggleBuyNow}
                                disabled={
                                  (hasSizes && !selectedSize) ||
                                  (hasVolumes && !selectedVolume) ||
                                  (hasWeights && !selectedWeight) ||
                                  isExpired
                                }
                              >
                                Buy Now
                              </Button>
                              <Button
                                className={`${SHOPSTRBUTTONCLASSNAMES} ${
                                  isAdded ||
                                  (hasSizes && !selectedSize) ||
                                  (hasVolumes && !selectedVolume) ||
                                  (hasWeights && !selectedWeight)
                                    ? "cursor-not-allowed opacity-50"
                                    : ""
                                }`}
                                onClick={handleAddToCart}
                                disabled={
                                  isAdded ||
                                  (hasSizes && !selectedSize) ||
                                  (hasVolumes && !selectedVolume) ||
                                  (hasWeights && !selectedWeight) ||
                                  isExpired
                                }
                              >
                                Add To Cart
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button
                                className={`${SHOPSTRBUTTONCLASSNAMES} cursor-not-allowed opacity-50`}
                                disabled
                              >
                                Sold Out
                              </Button>
                            </>
                          )}
                          <Button
                            type="submit"
                            className={SHOPSTRBUTTONCLASSNAMES}
                            onClick={handleShare}
                          >
                            Share
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                  {productData.pubkey !== userPubkey && (
                    <span
                      onClick={() => {
                        handleSendMessage(productData.pubkey);
                      }}
                      className="mt-2 inline-block cursor-pointer text-gray-500"
                    >
                      or{" "}
                      <span className="hover:text-light-text dark:hover:text-dark-text underline">
                        contact
                      </span>{" "}
                      seller
                    </span>
                  )}
                </div>
              </div>
              <div className="mx-3 my-3 max-w-full max-w-screen overflow-hidden sm:hidden">
                <p className="text-light-text dark:text-dark-text w-full text-left text-lg break-words whitespace-pre-wrap">
                  {renderSummary()}
                </p>
                {productData.summary.length > SUMMARY_CHARACTER_LIMIT && (
                  <button
                    onClick={toggleExpand}
                    className="mt-2 text-purple-500 hover:text-purple-700 dark:text-yellow-500 dark:hover:text-yellow-700"
                  >
                    {isExpanded ? "Show less" : "Show more"}
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center">
            <ProductInvoiceCard
              productData={updatedProductData}
              setIsBeingPaid={setIsBeingPaid}
              setInvoiceIsPaid={setInvoiceIsPaid}
              setInvoiceGenerationFailed={setInvoiceGenerationFailed}
              setCashuPaymentSent={setCashuPaymentSent}
              setCashuPaymentFailed={setCashuPaymentFailed}
              selectedSize={selectedSize}
              selectedVolume={selectedVolume}
              selectedWeight={selectedWeight}
              selectedBulkOption={
                selectedBulkOption && selectedBulkOption !== "1"
                  ? parseInt(selectedBulkOption)
                  : undefined
              }
              discountCode={appliedDiscount > 0 ? discountCode : undefined}
              discountPercentage={
                appliedDiscount > 0 ? appliedDiscount : undefined
              }
              originalPrice={currentPrice}
            />
          </div>
        )}
        <SignInModal isOpen={isOpen} onClose={onClose} />
        <FailureModal
          bodyText={failureText}
          isOpen={showFailureModal}
          onClose={() => setShowFailureModal(false)}
        />
        <SuccessModal
          bodyText={successText}
          isOpen={showSuccessModal}
          onClose={() => setShowSuccessModal(false)}
        />
        {reportFlowUi}
        <RawEventModal
          isOpen={showRawEventModal}
          onClose={() => setShowRawEventModal(false)}
          rawEvent={rawEvent}
        />
        <EventIdModal
          isOpen={showEventIdModal}
          onClose={() => setShowEventIdModal(false)}
          rawEvent={rawEvent}
        />
        <Modal
          isOpen={isLightboxOpen && Boolean(selectedImage)}
          onClose={() => setIsLightboxOpen(false)}
          size="4xl"
          placement="center"
        >
          <ModalContent className="bg-light-fg dark:bg-dark-fg text-light-text dark:text-dark-text">
            <ModalBody className="p-4 sm:p-6">
              <div className="relative flex flex-col items-center gap-4">
                <div className="flex w-full items-center justify-between">
                  <span className="text-sm font-medium text-zinc-500 dark:text-zinc-400">
                    {images.length > 0
                      ? `${activeImageIndex + 1} / ${images.length}`
                      : ""}
                  </span>
                </div>

                <div className="relative flex w-full items-center justify-center">
                  {images.length > 1 && (
                    <button
                      type="button"
                      onClick={showPrevImage}
                      aria-label="Previous image"
                      className="focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow absolute left-2 z-10 rounded-full bg-black/60 p-2 text-white transition hover:bg-black/80 focus-visible:outline-2"
                    >
                      <svg
                        aria-hidden="true"
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                        strokeWidth={2}
                        stroke="currentColor"
                        className="h-5 w-5"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M15.75 19.5 8.25 12l7.5-7.5"
                        />
                      </svg>
                    </button>
                  )}

                  <img
                    src={selectedImage}
                    alt={`${productData.title} image ${activeImageIndex + 1}`}
                    className="max-h-[75vh] w-full rounded-lg object-contain"
                  />

                  {images.length > 1 && (
                    <button
                      type="button"
                      onClick={showNextImage}
                      aria-label="Next image"
                      className="focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow absolute right-2 z-10 rounded-full bg-black/60 p-2 text-white transition hover:bg-black/80 focus-visible:outline-2"
                    >
                      <svg
                        aria-hidden="true"
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                        strokeWidth={2}
                        stroke="currentColor"
                        className="h-5 w-5"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="m8.25 4.5 7.5 7.5-7.5 7.5"
                        />
                      </svg>
                    </button>
                  )}
                </div>

                {images.length > 1 && (
                  <div className="flex max-w-full gap-2 overflow-x-auto pb-1">
                    {images.map((image, index) => (
                      <button
                        key={`${image}-${index}`}
                        type="button"
                        onClick={() => setSelectedImageIndex(index)}
                        aria-label={`View image ${index + 1}`}
                        className={`h-14 w-14 flex-shrink-0 overflow-hidden rounded-lg border-2 transition ${
                          index === activeImageIndex
                            ? "border-shopstr-purple dark:border-shopstr-yellow"
                            : "border-transparent opacity-70 hover:opacity-100"
                        }`}
                      >
                        <img
                          src={image}
                          alt={`Thumbnail ${index + 1}`}
                          className="h-full w-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </ModalBody>
          </ModalContent>
        </Modal>
        <FreeShippingNotification
          isVisible={showFreeShippingNotification}
          onClose={() => setShowFreeShippingNotification(false)}
          shopData={shopMapContext.shopData}
          cart={cart}
        />
      </div>
    </div>
  );
}

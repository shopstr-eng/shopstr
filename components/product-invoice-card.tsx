import HodlOrderDetails from "@/components/hodl/hodl-order-details";
import {
  useCallback,
  useContext,
  useState,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { useCopyToClipboard } from "@/utils/hooks/useCopyToClipboard";
import {
  hasValidShippingPostcode,
  isShippingPostcodeRequired,
} from "@/utils/payments/shipping-postcode";
import {
  CashuWalletContext,
  ChatsContext,
  ProfileMapContext,
} from "../utils/context/context";
import { useForm } from "react-hook-form";
import {
  Button,
  Image,
  useDisclosure,
  Select,
  SelectItem,
  Input,
} from "@heroui/react";
import {
  BanknotesIcon,
  BoltIcon,
  CheckIcon,
  ClipboardIcon,
  ShieldCheckIcon,
  WalletIcon,
} from "@heroicons/react/24/outline";
import { getSatoshiValue } from "@getalby/lightning-tools";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  getEncodedToken,
  Keyset as MintKeyset,
  Proof,
} from "@cashu/cashu-ts";
import { safeSwap } from "@/utils/cashu/swap-retry-service";
import {
  resolveP2pkCheckoutOutputConfig,
  resolveSellerCheckoutProfile,
} from "@/utils/cashu/p2pk-checkout";
import { executeSellerLightningPayout } from "@/utils/payments/lightning-payout";
import {
  isUnresolvedSellerLightningPayoutError,
  recordPendingSellerLightningPayout,
  UnresolvedSellerLightningPayoutError,
} from "@/utils/payments/pending-lightning-payouts";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import { toCashuMintAmountSats } from "@/utils/cashu/payment-amount";
import { getDonationRecipientPubkey } from "@/utils/payments/donation-recipient";
import {
  buildProductDetailsSuffix,
  splitDonationAndSellerAmount,
  isEligibleForLightningPayout,
  buildLightningPaymentMessage,
  buildEcashPaymentMessage,
  buildHodlEscrowPaymentMessage,
  buildShipProductMessage,
  buildShippingAddressTag,
  buildOrderProcessedReceiptMessage,
  buildThankYouReceiptMessage,
  buildPaymentEventOptions,
} from "@/utils/payments/checkout-messages";
import {
  isHodlEscrowFeatureEnabled,
  registerHodlOrder,
  getHodlOrder,
  startNewHodlCheckout,
  getHodlOrderStatus,
} from "@/utils/lightning/hodl-order-client";
import {
  recordPendingMintQuote,
  markMintQuoteClaimed,
  updatePendingMintQuote,
  getPendingMintQuotes,
} from "@/utils/cashu/pending-mint-operations";
import {
  formatInvoiceCountdown,
  getInvoiceExpiresAtMs,
  getInvoicePollDelayMs,
  verifyAndCleanupCancelledMintQuote,
  waitForPollInterval,
} from "@/utils/cashu/invoice-polling";
import {
  recoverProofsToBuyerWallet,
  withDeadline,
  isTimeoutError,
} from "@/utils/cashu/wallet-recovery";
import {
  createBuyerP2pkEscrowRecord,
  persistBuyerP2pkEscrowRecord,
} from "@/utils/cashu/p2pk-escrow-records";
import { generateKeys } from "@/utils/nostr/key-utilities";
import {
  getLocalStorageData,
  publishProofEvent,
  getSavedAddresses,
} from "@/utils/nostr/nostr-helper-functions";
import {
  sendOrderMessageWithRetries,
  type OrderMessageEphemeralKeys,
} from "@/utils/payments/send-order-message";
import { sendListingInquiry } from "@/utils/payments/send-inquiry-message";
import QRCode from "qrcode";
import { v4 as uuidv4 } from "uuid";
import { registerOrderParticipantsOnServer } from "@/utils/db/order-participants-client";
import { nip19 } from "nostr-tools";
import { NostrWebLNProvider } from "@getalby/sdk";
import { ProductData } from "@/utils/parsers/product-parser-functions";
import type { ListingPricingResult } from "@/utils/payments/listing-pricing";
import { formatWithCommas } from "./utility-components/display-monetary-info";
import {
  toDisplayAmount,
  toDisplaySavings,
} from "@/utils/payments/display-amounts";
import { computeDiscountAmount } from "@/utils/payments/discount-amount";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import SignInModal from "./sign-in/SignInModal";
import currencySelection from "../public/currencySelection.json";
import FailureModal from "@/components/utility-components/failure-modal";
import CountryDropdown from "./utility-components/dropdowns/country-dropdown";
import AddressPicker from "./utility-components/address-picker";
import {
  NostrContext,
  NWCContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import {
  ShippingFormData,
  ContactFormData,
  SavedAddress,
  TRANSACTION_TYPES,
} from "@/utils/types/types";
import { Controller } from "react-hook-form";
import { storage, STORAGE_KEYS } from "@/utils/storage";

type ListingMintQuoteResponse = {
  request: string;
  quote: string;
  amount: number;
  mintUrl: string;
  pricing: ListingPricingResult;
};

type ListingPriceOnlyResponse = Omit<
  ListingMintQuoteResponse,
  "request" | "quote"
>;

function normalizeOptionalSelection(value?: string) {
  return value?.trim() || undefined;
}

function normalizeBulkSelection(value?: number) {
  return value && value !== 1 ? value : undefined;
}

export default function ProductInvoiceCard({
  productData,
  setIsBeingPaid,
  setInvoiceIsPaid,
  setInvoiceGenerationFailed,
  setCashuPaymentSent,
  setCashuPaymentFailed,
  selectedSize,
  selectedVolume,
  selectedWeight,
  selectedBulkOption,
  discountCode,
  discountPercentage,
  originalPrice,
}: {
  productData: ProductData;
  setIsBeingPaid: (isBeingPaid: boolean) => void;
  setInvoiceIsPaid: (invoiceIsPaid: boolean) => void;
  setInvoiceGenerationFailed: (invoiceGenerationFailed: boolean) => void;
  setCashuPaymentSent: (cashuPaymentSent: boolean) => void;
  setCashuPaymentFailed: (cashuPaymentFailed: boolean) => void;
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number;
  discountCode?: string;
  discountPercentage?: number;
  originalPrice?: number;
}) {
  const { mints, tokens } = getLocalStorageData();
  const {
    pubkey: userPubkey,
    npub: userNPub,
    isLoggedIn,
    signer,
  } = useContext(SignerContext);

  // Check if there are tokens available for Cashu payment
  const hasTokensAvailable = tokens && tokens.length > 0;
  const chatsContext = useContext(ChatsContext);
  const profileContext = useContext(ProfileMapContext);

  const { nostr } = useContext(NostrContext);
  const { nwcInfo, hasStoredConnection, ensureUnlocked } =
    useContext(NWCContext);

  const [showInvoiceCard, setShowInvoiceCard] = useState(false);

  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [qrCodeUrl, setQrCodeUrl] = useState<string | null>(null);
  const [invoice, setInvoice] = useState("");
  const [invoiceExpiresAt, setInvoiceExpiresAt] = useState<number | null>(null);
  const [invoiceExpired, setInvoiceExpired] = useState(false);
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const { copied: copiedToClipboard, copy: copyToClipboard } =
    useCopyToClipboard();
  // Escrow reaches the same "paid" state by a different route, and saying
  // "Payment confirmed!" there would be wrong: the sats are locked, not
  // released. The seller is not paid until the buyer confirms receipt.
  const [isHodlCheckout, setIsHodlCheckout] = useState(false);
  const [hodlCheckoutError, setHodlCheckoutError] = useState("");
  const [hodlActiveHash, setHodlActiveHash] = useState<string | null>(null);
  const hodlCheckoutParams = useRef<
    Parameters<typeof registerHodlOrder>[1] | null
  >(null);

  // Tracks the in-flight invoice polling so a "Back" click or unmount can
  // signal the polling loop to exit cleanly instead of letting it complete
  // a payment the user has already abandoned.
  const invoicePollRef = useRef<{
    cancelled: boolean;
    activeQuoteId: string | null;
    mintUrl: string | null;
    wallet: CashuWallet | null;
    abortController: AbortController | null;
  }>({
    cancelled: false,
    activeQuoteId: null,
    mintUrl: null,
    wallet: null,
    abortController: null,
  });

  // Hold-invoice escrow polls a status endpoint rather than a mint quote, so
  // it needs its own flag — but it is cancelled by the same "Back"/unmount
  // path below, so abandoning either kind of checkout stops either loop.
  const hodlPollRef = useRef<{ cancelled: boolean }>({ cancelled: false });

  useEffect(() => {
    if (
      !showInvoiceCard ||
      !invoiceExpiresAt ||
      paymentConfirmed ||
      invoiceExpired ||
      isHodlCheckout
    ) {
      return;
    }
    const updateRemaining = () => {
      const next = Math.max(0, invoiceExpiresAt - Date.now());
      setRemainingMs(next);
    };
    updateRemaining();
    const id = setInterval(updateRemaining, 1000);
    return () => clearInterval(id);
  }, [
    showInvoiceCard,
    invoiceExpiresAt,
    paymentConfirmed,
    invoiceExpired,
    isHodlCheckout,
  ]);

  // Cancels any in-flight invoice polling. Verifies the quote state with the
  // mint before deleting the local record so a late payment made right as the
  // buyer backs out is promoted to paid_unclaimed for MintRecoveryBoot.
  const cancelInvoicePolling = useCallback(() => {
    // No durable record to clean up on the escrow side: the order row lives
    // server-side and the unpaid hold invoice simply expires on its own.
    hodlPollRef.current.cancelled = true;
    const state = invoicePollRef.current;
    state.cancelled = true;
    state.abortController?.abort();
    const quoteId = state.activeQuoteId;
    const mintUrl = state.mintUrl;
    const wallet = state.wallet;
    state.activeQuoteId = null;
    state.mintUrl = null;
    state.wallet = null;
    state.abortController = null;
    if (!quoteId) return;
    void verifyAndCleanupCancelledMintQuote({
      quoteId,
      mintUrl: mintUrl ?? undefined,
      wallet: wallet ?? undefined,
    });
  }, []);

  // Defensive: if the user navigates away mid-polling (route change, modal
  // close), still signal cancellation so the loop doesn't keep working in
  // the background.
  useEffect(() => {
    return () => {
      cancelInvoicePolling();
    };
  }, [cancelInvoicePolling]);

  const pendingOrderRef = useRef<{
    orderId: string;
    productTitle: string;
    amount: string;
    currency: string;
    paymentMethod: string;
    sellerPubkey: string;
    shippingAddress?: string;
    pickupLocation?: string;
    selectedSize?: string;
    selectedVolume?: string;
    selectedWeight?: string;
    selectedBulkOption?: number;
  } | null>(null);

  const walletContext = useContext(CashuWalletContext);
  const { cashuPubkey } = walletContext;

  const randomNpubForSenderRef = useRef<string>("");
  const randomNsecForSenderRef = useRef<string>("");
  const randomNpubForReceiverRef = useRef<string>("");
  const randomNsecForReceiverRef = useRef<string>("");

  const { isOpen, onOpen, onClose } = useDisclosure();

  const [formType, setFormType] = useState<"shipping" | "contact" | null>(null);
  const [showOrderTypeSelection, setShowOrderTypeSelection] = useState(true);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);

  // Shared with cart-invoice-card via sendListingInquiry so the two
  // checkout inquiry flows (message text, retry policy, chat filing) can't
  // drift apart again.
  const sendInquiryDM = async (sellerPubkey: string, productTitle: string) => {
    await sendListingInquiry({
      nostr: nostr!,
      signer,
      userPubkey,
      sellerPubkey,
      productTitle,
      addNewlyCreatedMessageEvent: chatsContext.addNewlyCreatedMessageEvent,
    });
  };

  const [isNwcLoading, setIsNwcLoading] = useState(false);

  // State for failure modal
  const [showFailureModal, setShowFailureModal] = useState(false);
  const [failureText, setFailureText] = useState("");

  useEffect(() => {
    if (paymentConfirmed && pendingOrderRef.current) {
      try {
        storage.setSessionJson(STORAGE_KEYS.ORDER_SUMMARY, {
          productTitle: pendingOrderRef.current.productTitle,
          productImage: productData.images[0] || "",
          amount: pendingOrderRef.current.amount,
          currency: pendingOrderRef.current.currency,
          paymentMethod: pendingOrderRef.current.paymentMethod,
          orderId: pendingOrderRef.current.orderId,
          shippingCost: productData.shippingCost
            ? String(productData.shippingCost)
            : undefined,
          selectedSize,
          selectedVolume,
          selectedWeight,
          selectedBulkOption: selectedBulkOption
            ? String(selectedBulkOption)
            : undefined,
          shippingAddress: pendingOrderRef.current.shippingAddress,
          pickupLocation: selectedPickupLocation || undefined,
          sellerPubkey: pendingOrderRef.current.sellerPubkey,
        });
      } catch {}
    }
  }, [paymentConfirmed]);

  const [isFormValid, setIsFormValid] = useState(false);

  const {
    handleSubmit: handleFormSubmit,
    control: formControl,
    watch,
    setValue,
  } = useForm();

  // Watch form values to validate completion
  const watchedValues = watch();
  const postcodeRequired = isShippingPostcodeRequired(watchedValues.Country);
  const [selectedPickupLocation, setSelectedPickupLocation] = useState<
    string | null
  >(null);

  const normalizedShippingType = (productData.shippingType || "")
    .toLowerCase()
    .trim();
  const supportsShipping =
    normalizedShippingType.includes("free") ||
    normalizedShippingType.includes("added cost") ||
    (productData.shippingCost ?? 0) > 0;
  const supportsPickup = normalizedShippingType.includes("pickup");

  // Check if product requires pickup location selection (pickup-type shipping with pickup locations defined)
  const requiresPickupLocation =
    supportsPickup &&
    productData.pickupLocations &&
    productData.pickupLocations.length > 0;

  // Extract discount and current price from props
  const appliedDiscount = discountPercentage || 0;
  const listingPrice =
    originalPrice !== undefined ? originalPrice : (productData.price ?? 0);

  useEffect(() => {
    const fetchKeys = async () => {
      const { nsec: nsecForSender, npub: npubForSender } = await generateKeys();
      randomNpubForSenderRef.current = npubForSender;
      randomNsecForSenderRef.current = nsecForSender;
      const { nsec: nsecForReceiver, npub: npubForReceiver } =
        await generateKeys();
      randomNpubForReceiverRef.current = npubForReceiver;
      randomNsecForReceiverRef.current = nsecForReceiver;
    };

    fetchKeys();
  }, []);

  // Load saved addresses on mount
  useEffect(() => {
    const loadSavedAddresses = () => {
      setSavedAddresses(getSavedAddresses());
    };
    loadSavedAddresses();
    window.addEventListener("storage", loadSavedAddresses);
    return () => window.removeEventListener("storage", loadSavedAddresses);
  }, []);

  // Validate form completion
  useEffect(() => {
    if (!formType || !watchedValues) {
      setIsFormValid(false);
      return;
    }

    let isValid = false;

    if (formType === "shipping") {
      isValid = !!(
        watchedValues.Name?.trim() &&
        watchedValues.Address?.trim() &&
        watchedValues.City?.trim() &&
        hasValidShippingPostcode(
          watchedValues.Country,
          watchedValues["Postal Code"]
        ) &&
        watchedValues["State/Province"]?.trim() &&
        watchedValues.Country?.trim() &&
        (!productData.required || watchedValues.Required?.trim())
      );
    } else if (formType === "contact") {
      // For contact orders, check if pickup location is required and selected
      if (requiresPickupLocation) {
        isValid = !!selectedPickupLocation;
      } else {
        isValid = true;
      }
    }

    setIsFormValid(isValid);
  }, [
    watchedValues,
    formType,
    productData.required,
    requiresPickupLocation,
    selectedPickupLocation,
  ]);

  // Takes an options object — with this many fields, positional parameters
  // can be silently swapped at a call site.
  type SendPaymentAndContactMessageOptions = {
    pubkeyToReceiveMessage: string;
    message: string;
    isPayment?: boolean;
    isReceipt?: boolean;
    isDonation?: boolean;
    orderId?: string;
    paymentType?: string;
    paymentReference?: string;
    paymentProof?: string;
    messageAmount?: number;
    contact?: string;
    address?: string;
    pickup?: string;
    donationAmountValue?: number;
    donationPercentageValue?: number;
    retryCount?: number;
  };

  const sendPaymentAndContactMessage = async (
    options: SendPaymentAndContactMessageOptions
  ) => {
    const {
      pubkeyToReceiveMessage,
      message,
      isPayment,
      isReceipt,
      isDonation,
      orderId,
      paymentType,
      paymentReference,
      paymentProof,
      messageAmount,
      contact,
      address,
      pickup,
      donationAmountValue,
      donationPercentageValue,
      retryCount = 3,
    } = options;
    const keys: OrderMessageEphemeralKeys = {
      senderPubkey: nip19.decode(randomNpubForSenderRef.current).data as string,
      senderPrivkey: nip19.decode(randomNsecForSenderRef.current)
        .data as Uint8Array,
      receiverPubkey: nip19.decode(randomNpubForReceiverRef.current)
        .data as string,
      receiverPrivkey: nip19.decode(randomNsecForReceiverRef.current)
        .data as Uint8Array,
    };

    const buyerPubkey = signer ? await signer.getPubKey?.() : keys.senderPubkey;

    let messageSubject = "";
    let messageOptions: any = {};
    if (isPayment) {
      messageSubject = "order-payment";
      messageOptions = buildPaymentEventOptions({
        orderAmount: messageAmount
          ? messageAmount
          : formType === "shipping"
            ? productData.totalCost
            : (productData.price ?? 0),
        orderId,
        productData: {
          ...productData,
          selectedSize,
          selectedVolume,
          selectedWeight,
          selectedBulkOption,
        },
        quantity: 1,
        paymentType,
        paymentReference,
        paymentProof,
        contact,
        address,
        pickup,
        selectedSize,
        selectedVolume,
        selectedWeight,
        selectedBulkOption,
        buyerPubkey,
        donationAmount: donationAmountValue,
        donationPercentage: donationPercentageValue,
      });
    } else if (isReceipt) {
      messageSubject = "order-receipt";
      messageOptions = {
        isOrder: true,
        type: 4,
        orderAmount: messageAmount ?? productData.totalCost ?? 0,
        orderId,
        productData: {
          ...productData,
          selectedSize,
          selectedVolume,
          selectedWeight,
          selectedBulkOption,
        },
        status: "confirmed",
        paymentType,
        paymentReference,
        paymentProof,
        address,
        pickup,
        selectedSize,
        selectedVolume,
        selectedWeight,
        selectedBulkOption,
        buyerPubkey,
        donationAmount: donationAmountValue,
        donationPercentage: donationPercentageValue,
      };
    } else if (isDonation) {
      messageSubject = "donation";
    } else if (orderId) {
      messageSubject = "order-info";
      messageOptions = {
        isOrder: true,
        type: 1,
        orderAmount: messageAmount ?? productData.totalCost ?? 0,
        orderId,
        productData: {
          ...productData,
          selectedSize,
          selectedVolume,
          selectedWeight,
          selectedBulkOption,
        },
        quantity: 1,
        contact,
        address,
        pickup,
        selectedSize,
        selectedVolume,
        selectedWeight,
        selectedBulkOption,
        buyerPubkey,
        donationAmount: donationAmountValue,
        donationPercentage: donationPercentageValue,
      };
    }

    try {
      await sendOrderMessageWithRetries({
        nostr: nostr!,
        signer,
        recipientPubkey: pubkeyToReceiveMessage,
        message,
        subject: messageSubject,
        messageOptions,
        keys,
        strictDelivery: false,
        maxAttempts: retryCount,
        failureLabel: "Order message",
        onSuccess: (rumor) => {
          if (isReceipt) {
            chatsContext.addNewlyCreatedMessageEvent(
              {
                ...rumor,
                sig: "",
                read: false,
              },
              true
            );
          }
        },
      });
    } catch (error) {
      // This was the last attempt, log the error but don't throw — continue
      // with the checkout flow instead of breaking it.
      console.error("Failed to send message after all retries:", error);
    }
  };

  const validatePaymentData = (
    price: number,
    data?: ShippingFormData | ContactFormData
  ) => {
    toCashuMintAmountSats(price);

    if (data) {
      // Type guard to check which form data we received
      if ("Name" in data) {
        const shippingData = data as ShippingFormData;
        if (
          !shippingData.Name?.trim() ||
          !shippingData.Address?.trim() ||
          !shippingData.City?.trim() ||
          !hasValidShippingPostcode(
            shippingData.Country,
            shippingData["Postal Code"]
          ) ||
          !shippingData["State/Province"]?.trim() ||
          !shippingData.Country?.trim()
        ) {
          throw new Error("Required shipping fields are missing");
        }
      } else if ("Contact" in data) {
        const contactData = data as ContactFormData;
        if (
          !contactData.Contact?.trim() ||
          !contactData["Contact Type"]?.trim() ||
          !contactData.Instructions?.trim()
        ) {
          throw new Error("Required contact fields are missing");
        }
      }
      if ("Required" in data && data["Required"] !== "") {
        if (!data["Required"]?.trim()) {
          throw new Error("Required fields are missing");
        }
      }
    }
  };

  const validateQuoteMatchesSelectedListingOptions = useCallback(
    (quote: Pick<ListingMintQuoteResponse, "pricing">) => {
      if (!quote.pricing) {
        throw new Error(
          "Listing quote did not include validated pricing details"
        );
      }

      const expected = {
        selectedSize: normalizeOptionalSelection(selectedSize),
        selectedVolume: normalizeOptionalSelection(selectedVolume),
        selectedWeight: normalizeOptionalSelection(selectedWeight),
        selectedBulkOption: normalizeBulkSelection(selectedBulkOption),
      };
      const received = {
        selectedSize: normalizeOptionalSelection(quote.pricing.selectedSize),
        selectedVolume: normalizeOptionalSelection(
          quote.pricing.selectedVolume
        ),
        selectedWeight: normalizeOptionalSelection(
          quote.pricing.selectedWeight
        ),
        selectedBulkOption: normalizeBulkSelection(
          quote.pricing.selectedBulkOption
        ),
      };

      const matches =
        expected.selectedSize === received.selectedSize &&
        expected.selectedVolume === received.selectedVolume &&
        expected.selectedWeight === received.selectedWeight &&
        expected.selectedBulkOption === received.selectedBulkOption;

      if (!matches) {
        throw new Error(
          "Listing quote did not match the selected listing options. Please try again."
        );
      }
    },
    [selectedSize, selectedVolume, selectedWeight, selectedBulkOption]
  );

  const quoteInputs = useMemo(
    () => ({
      productId: productData.id,
      formType,
      selectedSize,
      selectedVolume,
      selectedWeight,
      selectedBulkOption,
      discountCode,
    }),
    [
      productData.id,
      formType,
      selectedSize,
      selectedVolume,
      selectedWeight,
      selectedBulkOption,
      discountCode,
    ]
  );

  const fetchListingQuote = useCallback(
    async <T extends ListingPriceOnlyResponse>(
      priceOnly: boolean,
      signal?: AbortSignal
    ): Promise<T> => {
      const response = await fetch("/api/listing/mint-quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...quoteInputs,
          priceOnly: priceOnly || undefined,
        }),
        signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(
          typeof payload.error === "string"
            ? payload.error
            : "Failed to verify the listing price"
        );
      }
      const quote = payload as T;
      validateQuoteMatchesSelectedListingOptions(quote);
      return quote;
    },
    [quoteInputs, validateQuoteMatchesSelectedListingOptions]
  );

  const requiresShippingQuote =
    formType === "shipping" && (productData.shippingCost ?? 0) > 0;
  const [shippingPreview, setShippingPreview] = useState<{
    inputs: typeof quoteInputs;
    pricing?: ListingPricingResult;
    error?: string;
    changed?: boolean;
  }>();
  const [shippingQuoteAttempt, setShippingQuoteAttempt] = useState(0);
  const currentShippingPreview =
    requiresShippingQuote && shippingPreview?.inputs === quoteInputs
      ? shippingPreview
      : undefined;
  const confirmedShippingPricing = currentShippingPreview?.pricing;
  const submittingPayment = useRef(false);
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  const canPay =
    isFormValid &&
    !isSubmittingPayment &&
    (!requiresShippingQuote || !!confirmedShippingPricing);

  useEffect(() => {
    if (!requiresShippingQuote) return;
    const controller = new AbortController();
    void fetchListingQuote(true, controller.signal)
      .then((quote) => {
        if (!controller.signal.aborted) {
          setShippingPreview({ inputs: quoteInputs, pricing: quote.pricing });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setShippingPreview({
            inputs: quoteInputs,
            error:
              error instanceof Error
                ? error.message
                : "Could not check shipping.",
          });
        }
      });
    return () => controller.abort();
  }, [
    requiresShippingQuote,
    fetchListingQuote,
    quoteInputs,
    shippingQuoteAttempt,
  ]);

  const reviewShippingQuote = (quote: ListingPriceOnlyResponse) => {
    if (!confirmedShippingPricing) return true;
    const shown = confirmedShippingPricing;
    const { pricing } = quote;
    const changed =
      shown.shippingCost !== pricing.shippingCost ||
      shown.currency !== pricing.currency ||
      shown.total !== pricing.total;
    setShippingPreview({ inputs: quoteInputs, pricing, changed });
    return !changed;
  };

  /**
   * Guards automatic payment paths (NWC / Cashu) against paying more than
   * the buyer was shown. Listings can be repriced between page load and
   * checkout; a small tolerance — max(2 sats, 1%) — absorbs rounding and
   * exchange-rate drift, anything above it aborts before funds move.
   */
  const assertServerAmountWithinTolerance = (
    serverAmount: number,
    displayedAmount: number
  ) => {
    const tolerance = Math.max(2, Math.ceil(displayedAmount * 0.01));
    if (serverAmount - displayedAmount > tolerance) {
      throw new Error(
        `The verified price (${serverAmount} sats) is higher than the displayed price (${displayedAmount} sats). The listing may have been updated — please refresh and try again.`
      );
    }
  };

  const updatePendingOrderAmount = (amount: number) => {
    if (pendingOrderRef.current) {
      pendingOrderRef.current.amount = String(amount);
      pendingOrderRef.current.currency = "sats";
    }
  };

  const onFormSubmit = async (
    data: { [x: string]: string },
    paymentType?: "lightning" | "cashu" | "nwc" | "hodl"
  ) => {
    if (
      submittingPayment.current ||
      (requiresShippingQuote && !confirmedShippingPricing)
    )
      return;
    submittingPayment.current = true;
    setIsSubmittingPayment(true);
    try {
      const currency = displayCurrency;
      const normalizedCurrency = currency.toLowerCase();
      if (
        !Object.prototype.hasOwnProperty.call(
          currencySelection,
          currency.toUpperCase()
        )
      ) {
        throw new Error(`${currency} is not a supported currency.`);
      }

      // The shipping preview confirms the total in the listing currency.
      // Convert it at payment time so an older exchange rate cannot block checkout.
      let price = discountedTotal;
      if (normalizedCurrency !== "sats" && normalizedCurrency !== "sat") {
        try {
          const numSats = await getSatoshiValue({ amount: price, currency });
          price = Math.round(numSats);
        } catch (err) {
          console.warn("Failed to convert price to sats:", err);
          throw new Error(
            `Could not look up the current ${currency} → sats exchange rate. Please try again in a moment.`
          );
        }
      }

      const invoiceAmount = toCashuMintAmountSats(price);

      const commonData = {
        additionalInfo: data["Required"],
      };

      let paymentData: any = commonData;

      if (formType === "shipping") {
        paymentData = {
          ...paymentData,
          shippingName: data["Name"],
          shippingAddress: data["Address"],
          shippingUnitNo: data["Unit"],
          shippingCity: data["City"],
          shippingPostalCode: data["Postal Code"],
          shippingState: data["State/Province"],
          shippingCountry: data["Country"],
        };
      }

      const emailAddressTag =
        paymentData.shippingName && paymentData.shippingAddress
          ? buildShippingAddressTag({
              name: paymentData.shippingName,
              address: paymentData.shippingAddress,
              city: paymentData.shippingCity,
              state: paymentData.shippingState,
              postalCode: paymentData.shippingPostalCode,
              country: paymentData.shippingCountry,
            })
          : undefined;
      pendingOrderRef.current = {
        orderId: "",
        productTitle: productData.title,
        amount: String(invoiceAmount),
        currency: "sats",
        paymentMethod: paymentType || "lightning",
        sellerPubkey: productData.pubkey,
        shippingAddress: emailAddressTag,
        pickupLocation: selectedPickupLocation || undefined,
      };

      if (paymentType === "cashu") {
        await handleCashuPayment(invoiceAmount, paymentData);
      } else if (paymentType === "nwc") {
        await handleNWCPayment(invoiceAmount, paymentData);
      } else if (paymentType === "hodl") {
        await handleHodlEscrowPayment(invoiceAmount, paymentData);
      } else {
        await handleLightningPayment(invoiceAmount, paymentData);
      }
    } catch (err: any) {
      // Surface a real, accurate failure modal instead of always claiming
      // "cashu payment failed" regardless of payment type or root cause.
      const message =
        typeof err?.message === "string" && err.message
          ? err.message
          : "Something went wrong while preparing your order. Please try again.";
      setFailureText(message);
      setShowFailureModal(true);
    } finally {
      submittingPayment.current = false;
      setIsSubmittingPayment(false);
    }
  };

  const handleOrderTypeSelection = (selectedOrderType: string) => {
    setShowOrderTypeSelection(false);
    setSelectedPickupLocation(null); // Reset pickup location when form type changes

    if (selectedOrderType === "shipping") {
      setFormType("shipping");
    } else if (selectedOrderType === "contact") {
      setFormType("contact");
      // For contact orders, only set valid if no pickup location is required
      setIsFormValid(!requiresPickupLocation);
    }
  };

  const applySavedAddress = (addr: SavedAddress) => {
    setValue("Name", addr.name);
    setValue("Address", addr.address);
    setValue("Unit", addr.unit);
    setValue("City", addr.city);
    setValue("State/Province", addr.state);
    setValue("Postal Code", addr.zip);
    setValue("Country", addr.country);
  };

  const handleNWCError = (error: any) => {
    console.error("NWC Payment failed:", error);
    let message = "Payment failed. Please try again.";
    if (error && typeof error === "object" && "code" in error) {
      switch (error.code) {
        case "INSUFFICIENT_BALANCE":
          message = "Payment failed: Insufficient balance in your wallet.";
          break;
        case "QUOTA_EXCEEDED":
          message =
            "Payment failed: Your wallet's spending quota has been exceeded.";
          break;
        case "PAYMENT_FAILED":
          message =
            "The payment failed. Please check your wallet and try again.";
          break;
        case "RATE_LIMITED":
          message =
            "You are sending payments too quickly. Please wait a moment.";
          break;
        default:
          message = error.message || "An unknown wallet error occurred.";
      }
    } else if (error instanceof Error) {
      message = error.message;
    }
    setFailureText(`NWC Error: ${message}`);
    setShowFailureModal(true);
  };

  const handleNWCPayment = async (convertedPrice: number, data: any) => {
    setIsNwcLoading(true);
    let nwc: NostrWebLNProvider | null = null;

    try {
      const invoiceAmount = toCashuMintAmountSats(convertedPrice);
      if (data.shippingName || data.shippingAddress) {
        validatePaymentData(invoiceAmount, {
          Name: data.shippingName || "",
          Address: data.shippingAddress || "",
          Unit: data.shippingUnitNo || "",
          City: data.shippingCity || "",
          "Postal Code": data.shippingPostalCode || "",
          "State/Province": data.shippingState || "",
          Country: data.shippingCountry || "",
          Required: data.additionalInfo || "",
        });
      } else if (data.contact || data.contactType) {
        validatePaymentData(invoiceAmount, {
          Contact: data.contact || "",
          "Contact Type": data.contactType || "",
          Instructions: data.contactInstructions || "",
          Required: data.additionalInfo || "",
        });
      } else {
        validatePaymentData(invoiceAmount);
      }

      const mintQuote =
        await fetchListingQuote<ListingMintQuoteResponse>(false);
      if (!reviewShippingQuote(mintQuote)) return;
      const { request: pr, quote: hash, amount, mintUrl } = mintQuote;
      const serverInvoiceAmount = toCashuMintAmountSats(amount);
      // NWC pays automatically without showing the buyer an invoice, so a
      // silent server-side repricing above the displayed price must abort
      // before the wallet is charged.
      assertServerAmountWithinTolerance(serverInvoiceAmount, invoiceAmount);
      updatePendingOrderAmount(serverInvoiceAmount);
      const wallet = new CashuWallet(new CashuMint(mintUrl));
      await wallet.loadMint();
      const expiresAtMs = getInvoiceExpiresAtMs(pr);
      invoicePollRef.current.abortController?.abort();
      const abortController = new AbortController();
      recordPendingMintQuote({
        quoteId: hash,
        mintUrl,
        amount: serverInvoiceAmount,
        invoice: pr,
      });
      invoicePollRef.current = {
        cancelled: false,
        activeQuoteId: hash,
        mintUrl,
        wallet,
        abortController,
      };

      const nwcString = await ensureUnlocked?.();
      if (!nwcString) throw new Error("NWC connection not found.");

      nwc = new NostrWebLNProvider({ nostrWalletConnectUrl: nwcString });
      await nwc.enable();

      await nwc.sendPayment(pr);

      await invoiceHasBeenPaid(
        wallet,
        serverInvoiceAmount,
        hash,
        mintUrl,
        data.shippingName ? data.shippingName : undefined,
        data.shippingAddress ? data.shippingAddress : undefined,
        data.shippingUnitNo ? data.shippingUnitNo : undefined,
        data.shippingCity ? data.shippingCity : undefined,
        data.shippingPostalCode ? data.shippingPostalCode : undefined,
        data.shippingState ? data.shippingState : undefined,
        data.shippingCountry ? data.shippingCountry : undefined,
        data.additionalInfo ? data.additionalInfo : undefined,
        expiresAtMs,
        abortController.signal
      );
    } catch (error: any) {
      handleNWCError(error);
    } finally {
      nwc?.close();
      setIsNwcLoading(false);
    }
  };

  const handleLightningPayment = async (convertedPrice: number, data: any) => {
    try {
      const invoiceAmount = toCashuMintAmountSats(convertedPrice);
      if (
        data.shippingName ||
        data.shippingAddress ||
        data.shippingCity ||
        data.shippingPostalCode ||
        data.shippingState ||
        data.shippingCountry
      ) {
        validatePaymentData(invoiceAmount, {
          Name: data.shippingName || "",
          Address: data.shippingAddress || "",
          Unit: data.shippingUnitNo || "",
          City: data.shippingCity || "",
          "Postal Code": data.shippingPostalCode || "",
          "State/Province": data.shippingState || "",
          Country: data.shippingCountry || "",
          Required: data.additionalInfo || "",
        });
      } else if (data.contact || data.contactType || data.contactInstructions) {
        validatePaymentData(invoiceAmount, {
          Contact: data.contact || "",
          "Contact Type": data.contactType || "",
          Instructions: data.contactInstructions || "",
          Required: data.additionalInfo || "",
        });
      } else {
        validatePaymentData(invoiceAmount);
      }

      const mintQuote =
        await fetchListingQuote<ListingMintQuoteResponse>(false);
      if (!reviewShippingQuote(mintQuote)) return;
      const { request: pr, quote: hash, amount, mintUrl } = mintQuote;
      const serverInvoiceAmount = toCashuMintAmountSats(amount);
      if (confirmedShippingPricing) {
        assertServerAmountWithinTolerance(serverInvoiceAmount, invoiceAmount);
      }
      setShowInvoiceCard(true);
      updatePendingOrderAmount(serverInvoiceAmount);
      const wallet = new CashuWallet(new CashuMint(mintUrl));
      await wallet.loadMint();
      const expiresAtMs = getInvoiceExpiresAtMs(pr);
      setInvoiceExpired(false);
      setInvoiceExpiresAt(expiresAtMs);
      setRemainingMs(Math.max(0, expiresAtMs - Date.now()));
      invoicePollRef.current.abortController?.abort();
      const abortController = new AbortController();
      recordPendingMintQuote({
        quoteId: hash,
        mintUrl,
        amount: serverInvoiceAmount,
        invoice: pr,
      });
      invoicePollRef.current = {
        cancelled: false,
        activeQuoteId: hash,
        mintUrl,
        wallet,
        abortController,
      };

      setInvoice(pr);

      QRCode.toDataURL(pr)
        .then((url: string) => {
          setQrCodeUrl(url);
        })
        .catch((err: unknown) => {
          console.error("ERROR", err);
        });

      if (typeof window.webln !== "undefined") {
        try {
          await window.webln.enable();
          const isEnabled = await window.webln.isEnabled();
          if (!isEnabled) {
            throw new Error("WebLN is not enabled");
          }
          try {
            const res = await window.webln.sendPayment(pr);
            if (!res) {
              throw new Error("Payment failed");
            }
          } catch (e) {
            console.error(e);
          }
        } catch (e) {
          console.error(e);
        }
      }
      await invoiceHasBeenPaid(
        wallet,
        serverInvoiceAmount,
        hash,
        mintUrl,
        data.shippingName ? data.shippingName : undefined,
        data.shippingAddress ? data.shippingAddress : undefined,
        data.shippingUnitNo ? data.shippingUnitNo : undefined,
        data.shippingCity ? data.shippingCity : undefined,
        data.shippingPostalCode ? data.shippingPostalCode : undefined,
        data.shippingState ? data.shippingState : undefined,
        data.shippingCountry ? data.shippingCountry : undefined,
        data.additionalInfo ? data.additionalInfo : undefined,
        expiresAtMs,
        abortController.signal
      );
    } catch {
      setInvoiceGenerationFailed(true);
      setShowInvoiceCard(false);
      setInvoice("");
      setQrCodeUrl(null);
    }
  };

  /**
   * Buys through a Lightning hold invoice held in escrow.
   *
   * The shape mirrors handleLightningPayment, with two differences that matter:
   * the sats are locked rather than captured — the seller is paid only once the
   * buyer confirms receipt — and there is no WebLN auto-pay attempt, because
   * the only backend implemented so far issues invoices no wallet can pay and
   * handing one to a wallet produces a confusing failure rather than a clear
   * "waiting for payment".
   */
  const handleHodlEscrowPayment = async (convertedPrice: number, data: any) => {
    try {
      const displayedAmount = toCashuMintAmountSats(convertedPrice);
      if (
        data.shippingName ||
        data.shippingAddress ||
        data.shippingCity ||
        data.shippingPostalCode ||
        data.shippingState ||
        data.shippingCountry
      ) {
        validatePaymentData(displayedAmount, {
          Name: data.shippingName || "",
          Address: data.shippingAddress || "",
          Unit: data.shippingUnitNo || "",
          City: data.shippingCity || "",
          "Postal Code": data.shippingPostalCode || "",
          "State/Province": data.shippingState || "",
          Country: data.shippingCountry || "",
          Required: data.additionalInfo || "",
        });
      } else if (data.contact || data.contactType || data.contactInstructions) {
        validatePaymentData(displayedAmount, {
          Contact: data.contact || "",
          "Contact Type": data.contactType || "",
          Instructions: data.contactInstructions || "",
          Required: data.additionalInfo || "",
        });
      } else {
        validatePaymentData(displayedAmount);
      }

      if (!signer || !userPubkey) {
        throw new Error(
          "A Nostr identity is required to pay through Lightning escrow."
        );
      }

      // register-hodl-order treats amountSats as an untrusted claim: it
      // re-prices the listing from the same selection inputs the mint-quote
      // call uses and rejects a mismatch. Repricing here as well keeps the
      // displayed-price tolerance check that guards against a stale listing.
      const priceQuote = await fetchListingQuote(true);
      if (!reviewShippingQuote(priceQuote)) return;
      const serverAmount = toCashuMintAmountSats(priceQuote.amount);
      assertServerAmountWithinTolerance(serverAmount, displayedAmount);
      setShowInvoiceCard(true);
      setIsHodlCheckout(true);
      hodlPollRef.current = { cancelled: false };
      updatePendingOrderAmount(serverAmount);

      hodlCheckoutParams.current = {
        productId: productData.id,
        amountSats: serverAmount,
        formType,
        selectedSize,
        selectedVolume,
        selectedWeight,
        selectedBulkOption,
        discountCode,
        fulfillment: {
          address: pendingOrderRef.current?.shippingAddress,
          pickupLocation: selectedPickupLocation || undefined,
          contact: [data.contactType, data.contact, data.contactInstructions]
            .filter(Boolean)
            .join("\n"),
          additionalInfo: data.additionalInfo,
        },
      };
      const registered = await registerHodlOrder(
        signer,
        hodlCheckoutParams.current
      );
      const { invoice: holdInvoice, paymentHash } = registered;
      setHodlActiveHash(paymentHash);
      setHodlCheckoutError("");
      if (registered.reused) {
        const existing = await getHodlOrder(signer, paymentHash);
        if (
          existing.status !== "open" ||
          (existing.expiresAt ?? 0) * 1000 <= Date.now()
        )
          throw new Error(
            "This checkout already has a saved order. Review it in Orders before choosing a separate new purchase."
          );
      }

      setInvoice(holdInvoice);
      QRCode.toDataURL(holdInvoice)
        .then((url: string) => {
          setQrCodeUrl(url);
        })
        .catch((err: unknown) => {
          console.error("ERROR", err);
        });

      await hodlInvoiceHasBeenAccepted(
        paymentHash,
        serverAmount,
        data.shippingName ? data.shippingName : undefined,
        data.shippingAddress ? data.shippingAddress : undefined,
        data.shippingUnitNo ? data.shippingUnitNo : undefined,
        data.shippingCity ? data.shippingCity : undefined,
        data.shippingPostalCode ? data.shippingPostalCode : undefined,
        data.shippingState ? data.shippingState : undefined,
        data.shippingCountry ? data.shippingCountry : undefined,
        data.additionalInfo ? data.additionalInfo : undefined
      );
    } catch (err) {
      setHodlCheckoutError(
        err instanceof Error
          ? err.message
          : "Escrow checkout could not be opened. Your saved order remains in Orders."
      );
      console.error("Lightning escrow checkout failed");
      setInvoiceGenerationFailed(true);
      setShowInvoiceCard(false);
      setInvoice("");
      setQrCodeUrl(null);
    }
  };

  /** WAITS FOR THE HOLD INVOICE TO BE PAID (open -> accepted) */
  async function hodlInvoiceHasBeenAccepted(
    paymentHash: string,
    amountSats: number,
    shippingName?: string,
    shippingAddress?: string,
    shippingUnitNo?: string,
    shippingCity?: string,
    shippingPostalCode?: string,
    shippingState?: string,
    shippingCountry?: string,
    additionalInfo?: string
  ) {
    // Keep the invoice available through its payment window; Orders also resumes it.
    for (let attempt = 0; attempt < 360; attempt++) {
      if (hodlPollRef.current.cancelled) return;
      let status;
      try {
        status = (await getHodlOrderStatus(signer!, paymentHash)).status;
      } catch (error) {
        if (attempt === 359) throw error;
      }
      if (hodlPollRef.current.cancelled) return;
      if (status === "cancelled")
        throw new Error(
          "This escrow invoice was cancelled. Review it in Orders before starting a new purchase."
        );
      if (status === "accepted" || status === "settled") {
        setPaymentConfirmed(true);
        setQrCodeUrl(null);
        setInvoiceIsPaid(true);
        try {
          await sendHodlOrderMessages(
            paymentHash,
            amountSats,
            shippingName,
            shippingAddress,
            shippingUnitNo,
            shippingCity,
            shippingPostalCode,
            shippingState,
            shippingCountry,
            additionalInfo
          );
        } catch {
          console.error(
            "Escrow order is saved; optional order notification could not be sent"
          );
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }
    throw new Error(
      "Payment window ended. Your saved invoice and payment status are available in Orders."
    );
  }

  /**
   * Sends the order DMs for an escrow purchase.
   *
   * Deliberately separate from sendTokens: that function's job is splitting and
   * handing over Cashu proofs, none of which exists here. The sats sit in the
   * hold invoice, so the only thing to communicate is the payment hash — which
   * rides in the `payment` tag and is how the seller's dashboard, and later the
   * arbiter, identify this order.
   *
   * There is also no donation split. The hold invoice pays out in full to the
   * seller on settlement; there are no proofs to divert, so the donation the
   * Cashu path takes at checkout has no equivalent step here.
   */
  const sendHodlOrderMessages = async (
    paymentHash: string,
    amountSats: number,
    shippingName?: string,
    shippingAddress?: string,
    shippingUnitNo?: string,
    shippingCity?: string,
    shippingPostalCode?: string,
    shippingState?: string,
    shippingCountry?: string,
    additionalInfo?: string
  ) => {
    const orderId = paymentHash;
    if (pendingOrderRef.current && !pendingOrderRef.current.orderId) {
      pendingOrderRef.current.orderId = orderId;
    }

    const productDetails = buildProductDetailsSuffix({
      selectedSize,
      selectedVolume,
      selectedWeight,
      selectedBulkOption,
      pickupLocation: selectedPickupLocation,
    });

    // Step 1: tell the seller funds are locked, and hand them the payment hash.
    const paymentMessage = buildHodlEscrowPaymentMessage({
      buyerNpub: userNPub,
      title: productData.title,
      productDetails,
      paymentHash,
    });
    await sendPaymentAndContactMessage({
      pubkeyToReceiveMessage: productData.pubkey,
      message: paymentMessage,
      isPayment: true,
      orderId,
      paymentType: "hodl",
      paymentReference: paymentHash,
      messageAmount: amountSats,
      pickup: selectedPickupLocation || undefined,
    });

    // Step 2: additional customer information.
    if (additionalInfo) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: productData.pubkey,
          message: "Additional customer information: " + additionalInfo,
          orderId,
        });
      } catch (error) {
        console.error("Failed to send additional info message:", error);
      }
    }

    // Step 3: shipping or pickup details, then the buyer's own receipt.
    const hasShippingAddress = !!(
      shippingName &&
      shippingAddress &&
      shippingCity &&
      hasValidShippingPostcode(shippingCountry, shippingPostalCode) &&
      shippingState &&
      shippingCountry
    );

    let addressTagForShipping: string | undefined;
    if (hasShippingAddress) {
      const shippingAddr = {
        name: shippingName!,
        address: shippingAddress!,
        unitNo: shippingUnitNo,
        city: shippingCity!,
        postalCode: shippingPostalCode,
        state: shippingState!,
        country: shippingCountry!,
      };
      addressTagForShipping = buildShippingAddressTag(shippingAddr);

      await new Promise((resolve) => setTimeout(resolve, 500));
      await sendPaymentAndContactMessage({
        pubkeyToReceiveMessage: productData.pubkey,
        message: buildShipProductMessage(productDetails, shippingAddr),
        orderId,
        address: addressTagForShipping,
      });
    } else if (
      productData.shippingType === "N/A" ||
      productData.shippingType === "Pickup" ||
      productData.shippingType === "Free/Pickup"
    ) {
      await sendInquiryDM(productData.pubkey, productData.title);
    }

    if (!userPubkey) return;

    await new Promise((resolve) => setTimeout(resolve, 500));
    const receiptMessage = hasShippingAddress
      ? buildOrderProcessedReceiptMessage(
          productData.title,
          productDetails,
          nip19.npubEncode(productData.pubkey)
        )
      : buildThankYouReceiptMessage(
          productData.title,
          productDetails,
          nip19.npubEncode(productData.pubkey)
        );

    // The buyer's own copy carries the payment hash too — it is what their
    // orders dashboard reads to offer "Confirm Receipt".
    await sendPaymentAndContactMessage({
      pubkeyToReceiveMessage: userPubkey,
      message: receiptMessage,
      isReceipt: true,
      orderId,
      paymentType: "hodl",
      paymentReference: paymentHash,
      messageAmount: amountSats,
      address: addressTagForShipping,
      pickup: selectedPickupLocation || undefined,
    });
  };

  /** CHECKS WHETHER INVOICE HAS BEEN PAID */
  async function invoiceHasBeenPaid(
    wallet: CashuWallet,
    newPrice: number,
    hash: string,
    mintUrl: string,
    shippingName?: string,
    shippingAddress?: string,
    shippingUnitNo?: string,
    shippingCity?: string,
    shippingPostalCode?: string,
    shippingState?: string,
    shippingCountry?: string,
    additionalInfo?: string,
    expiresAtMs?: number,
    abortSignal?: AbortSignal
  ) {
    const startedAtMs = Date.now();
    const deadlineMs = expiresAtMs ?? startedAtMs + 3600_000;
    let settled = false;

    while (Date.now() < deadlineMs) {
      // Honor any cancellation signal from the Back button or component
      // unmount. If we haven't seen PAID yet, leave the loop and let the
      // cancel handler verify & clean up the durable record.
      if (invoicePollRef.current.cancelled || abortSignal?.aborted) {
        return;
      }
      try {
        // Bounded retry on transient failures so a single network blip
        // doesn't abandon the polling loop.
        const quoteState = await withMintRetry(
          () => wallet.checkMintQuoteBolt11(hash),
          { maxAttempts: 3, perAttemptTimeoutMs: 10000, totalTimeoutMs: 25000 }
        );

        if (quoteState.state === "PAID") {
          // Money is on the mint. Mark durable record before claiming so that
          // a tab close / network drop here triggers boot-time recovery.
          // Use the upsert form so that a Back-button cancellation racing
          // with this transition (which would have removed the
          // awaiting_payment record) cannot leave us without a durable
          // safety net for the proofs we're about to mint.
          const existing = getPendingMintQuotes().find(
            (q) => q.quoteId === hash
          );
          recordPendingMintQuote({
            quoteId: hash,
            mintUrl,
            amount: newPrice,
            invoice: existing?.invoice ?? "",
            status: "paid_unclaimed",
          });
          try {
            const proofs = await withMintRetry(
              () => wallet.mintProofsBolt11(newPrice, hash),
              {
                maxAttempts: 5,
                perAttemptTimeoutMs: 15000,
                totalTimeoutMs: 60000,
              }
            );
            if (proofs && proofs.length > 0) {
              // If the user clicked Back between PAID and the claim
              // returning, do not forward the order to the seller. Instead
              // credit the freshly-minted proofs to the buyer's wallet so
              // their sats are recoverable.
              if (invoicePollRef.current.cancelled) {
                // Defensive: if nostr/signer were torn down between cancel
                // and now, leave the durable record so MintRecoveryBoot
                // claims to wallet on the next boot rather than dropping
                // the proofs on the floor.
                if (!nostr || !signer) {
                  setShowInvoiceCard(false);
                  setInvoice("");
                  setQrCodeUrl(null);
                  setFailureText(
                    "Order cancelled. Your sats will be credited to your wallet automatically the next time you open Shopstr."
                  );
                  setShowFailureModal(true);
                  return;
                }
                await recoverProofsToBuyerWallet(
                  nostr,
                  signer,
                  mintUrl,
                  proofs,
                  newPrice
                );
                markMintQuoteClaimed(hash);
                setShowInvoiceCard(false);
                setInvoice("");
                setQrCodeUrl(null);
                setFailureText(
                  "Your invoice was paid right as you cancelled. The sats have been credited to your wallet — no order was sent to the seller."
                );
                setShowFailureModal(true);
                return;
              }
              // Bound the seller hand-off so a hung relay / signing step
              // can't strand the buyer indefinitely. On failure or timeout,
              // the freshly-minted proofs are credited to the buyer's local
              // wallet so they keep their sats and can retry.
              try {
                await withDeadline(
                  () =>
                    sendTokens(
                      wallet,
                      proofs,
                      newPrice,
                      mintUrl,
                      shippingName ? shippingName : undefined,
                      shippingAddress ? shippingAddress : undefined,
                      shippingUnitNo ? shippingUnitNo : undefined,
                      shippingCity ? shippingCity : undefined,
                      shippingPostalCode ? shippingPostalCode : undefined,
                      shippingState ? shippingState : undefined,
                      shippingCountry ? shippingCountry : undefined,
                      additionalInfo ? additionalInfo : undefined
                    ),
                  45000,
                  "seller payment hand-off"
                );
                markMintQuoteClaimed(hash);
                setPaymentConfirmed(true);
                setQrCodeUrl(null);
                setInvoiceIsPaid(true);
                settled = true;
                break;
              } catch (handoffError) {
                const unresolvedPayout =
                  isUnresolvedSellerLightningPayoutError(handoffError);
                const proofsToRecover = unresolvedPayout
                  ? handoffError.recoverableProofs
                  : proofs;
                if (proofsToRecover.length > 0) {
                  await recoverProofsToBuyerWallet(
                    nostr!,
                    signer!,
                    mintUrl,
                    proofsToRecover,
                    sumProofAmounts(proofsToRecover)
                  );
                }
                markMintQuoteClaimed(hash);
                setShowInvoiceCard(false);
                setInvoice("");
                setQrCodeUrl(null);
                setFailureText(
                  unresolvedPayout
                    ? handoffError.message
                    : isTimeoutError(handoffError)
                      ? "Your payment was received but delivery to the seller timed out. Your sats have been credited to your wallet — please try the order again."
                      : "Your payment was received but couldn't be delivered to the seller. Your sats have been credited to your wallet — please try the order again."
                );
                setShowFailureModal(true);
                console.warn(
                  "[product-invoice-card] seller hand-off failed; proofs recovered to buyer wallet:",
                  handoffError
                );
                settled = true;
                break;
              }
            }
          } catch (mintError) {
            const message =
              mintError instanceof Error
                ? mintError.message
                : String(mintError);
            // If minting fails because mint reports already-issued, the proofs
            // exist on the mint side but were lost client-side and cannot be
            // recovered. Mark terminal so boot recovery does not retry forever.
            if (message.toLowerCase().includes("issued")) {
              updatePendingMintQuote(hash, {
                status: "failed_terminal",
                lastErrorMessage:
                  "Mint reports quote ISSUED before local claim recorded proofs",
              });
              setPaymentConfirmed(true);
              setQrCodeUrl(null);
              setFailureText(
                "Payment was received but your connection dropped! Please check your wallet balance."
              );
              setShowFailureModal(true);
              settled = true;
              break;
            }
            throw mintError;
          }
        } else if (quoteState.state === "ISSUED") {
          // Quote was already processed successfully but we never saw the
          // proofs locally. Mark terminal so boot recovery doesn't loop on it.
          updatePendingMintQuote(hash, {
            status: "failed_terminal",
            lastErrorMessage: "Quote ISSUED before local claim recorded proofs",
          });
          setPaymentConfirmed(true);
          setQrCodeUrl(null);
          setFailureText(
            "Payment was received but your connection dropped! Please check your wallet balance."
          );
          setShowFailureModal(true);
          settled = true;
          break;
        } else {
          // Quote not paid yet, continue waiting with backoff until expiry
          const now = Date.now();
          const remaining = deadlineMs - now;
          if (remaining <= 0) break;
          const delayMs = getInvoicePollDelayMs(now - startedAtMs, remaining);
          const shouldContinue = await waitForPollInterval(
            delayMs,
            abortSignal
          );
          if (!shouldContinue || invoicePollRef.current.cancelled) {
            return;
          }
          continue;
        }
      } catch (error) {
        if (error instanceof TypeError) {
          setShowInvoiceCard(false);
          setInvoice("");
          setQrCodeUrl(null);
          setFailureText(
            "Failed to validate invoice! Change your mint in settings and/or please try again."
          );
          setShowFailureModal(true);
          settled = true;
          break;
        }

        const now = Date.now();
        const remaining = deadlineMs - now;
        if (remaining <= 0) {
          break;
        }
        const delayMs = getInvoicePollDelayMs(now - startedAtMs, remaining);
        const shouldContinue = await waitForPollInterval(delayMs, abortSignal);
        if (!shouldContinue || invoicePollRef.current.cancelled) {
          return;
        }
      }
    }

    if (
      !settled &&
      !invoicePollRef.current.cancelled &&
      !abortSignal?.aborted
    ) {
      setInvoiceExpired(true);
      setRemainingMs(0);
      setQrCodeUrl(null);
      void verifyAndCleanupCancelledMintQuote({
        quoteId: hash,
        mintUrl,
        wallet,
      });
    }
  }

  const sendTokens = async (
    wallet: CashuWallet,
    proofs: Proof[],
    totalPrice: number,
    tokenMintUrl: string,
    shippingName?: string,
    shippingAddress?: string,
    shippingUnitNo?: string,
    shippingCity?: string,
    shippingPostalCode?: string,
    shippingState?: string,
    shippingCountry?: string,
    additionalInfo?: string
  ) => {
    let remainingProofs = proofs;
    let sellerToken;
    let donationToken;
    let donationProofs: Proof[] = [];
    const orderId = uuidv4();

    if (pendingOrderRef.current && !pendingOrderRef.current.orderId) {
      pendingOrderRef.current.orderId = orderId;
    }

    // Before any token or DM carries the order id to the seller.
    await registerOrderParticipantsOnServer(signer, orderId, productData);

    const sellerProfile = await resolveSellerCheckoutProfile({
      sellerPubkey: productData.pubkey,
      cachedProfile: profileContext.profileData.get(productData.pubkey),
    });
    const buyerProfile = profileContext.profileData.get(userPubkey!);
    const sellerP2pk = sellerProfile?.content?.p2pk;
    const p2pkOutputConfig = await resolveP2pkCheckoutOutputConfig({
      sellerP2pk,
      amountSats: totalPrice,
      mintUrl: mints[0],
      buyerContent: buyerProfile?.content,
      buyerCashuPubkey: cashuPubkey,
      orderId,
    });
    if (p2pkOutputConfig && !signer) {
      throw new Error(
        "A Nostr identity is required to register dispute escrow securely."
      );
    }

    const donationRecipientPubkey = getDonationRecipientPubkey();
    const donationPercentage = donationRecipientPubkey
      ? (sellerProfile?.content?.shopstr_donation ?? 2.1)
      : 0;
    const { donationAmount, sellerAmount } = splitDonationAndSellerAmount(
      totalPrice,
      donationPercentage
    );
    let sellerProofs: Proof[] = [];

    if (sellerAmount > 0) {
      const swapOutcome = await safeSwap(
        wallet,
        sellerAmount,
        remainingProofs,
        {
          sendConfig: { includeFees: true },
          outputConfig: p2pkOutputConfig,
        }
      );

      if (swapOutcome.status !== "swapped") {
        throw new Error(
          swapOutcome.errorMessage ??
            `Seller-payout swap did not complete (${swapOutcome.status})`
        );
      }
      const { keep, send } = swapOutcome;
      sellerProofs = send;
      sellerToken = getEncodedToken({
        mint: tokenMintUrl,
        proofs: send,
      });
      remainingProofs = keep;
    }

    if (donationAmount > 0) {
      const swapOutcome = await safeSwap(
        wallet,
        donationAmount,
        remainingProofs,
        { sendConfig: { includeFees: true } }
      );
      if (swapOutcome.status !== "swapped") {
        throw new Error(
          swapOutcome.errorMessage ??
            `Donation swap did not complete (${swapOutcome.status})`
        );
      }
      const { keep, send } = swapOutcome;
      donationToken = getEncodedToken({
        mint: tokenMintUrl,
        proofs: send,
      });
      donationProofs = send;
      remainingProofs = keep;
    }

    if (p2pkOutputConfig && sellerToken) {
      await persistBuyerP2pkEscrowRecord(
        nostr,
        signer,
        createBuyerP2pkEscrowRecord({
          orderId,
          mint: tokenMintUrl,
          token: sellerToken,
          amount: sellerAmount,
          sellerNostrPubkey: productData.pubkey,
          outputConfig: p2pkOutputConfig,
          createdAt: Math.floor(Date.now() / 1000),
        })
      );
    }

    const paymentPreference =
      sellerProfile?.content?.payment_preference || "ecash";
    const lnurl = sellerProfile?.content?.lud16 || "";
    const isLightningPayout = isEligibleForLightningPayout({
      sellerP2pk: sellerProfile?.content?.p2pk,
      paymentPreference,
      lnurl,
    });
    let shouldSendEcashPayout = !isLightningPayout;
    let ecashPayoutAmount = sellerAmount;

    // Step 1: Send payment message
    if (isLightningPayout && sellerProofs) {
      const payoutOutcome = await executeSellerLightningPayout(
        wallet,
        lnurl,
        sellerAmount,
        sellerProofs
      );
      if (payoutOutcome.status === "completed") {
        const { meltAmount, changeProofs, changeAmount } = payoutOutcome;
        const productDetails = buildProductDetailsSuffix({
          selectedSize,
          selectedVolume,
          selectedWeight,
          selectedBulkOption,
          pickupLocation: selectedPickupLocation,
        });
        const paymentMessage = buildLightningPaymentMessage({
          buyerNpub: userNPub,
          title: productData.title,
          productDetails,
          lnurl,
        });
        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: productData.pubkey,
          message: paymentMessage,
          isPayment: true,
          orderId,
          paymentType: "lightning",
          paymentReference: lnurl,
          messageAmount: meltAmount,
          pickup: selectedPickupLocation || undefined,
          donationAmountValue: donationAmount,
          donationPercentageValue: donationPercentage,
        });

        if (changeAmount >= 1 && changeProofs.length > 0) {
          // Add delay between messages to prevent browser throttling
          await new Promise((resolve) => setTimeout(resolve, 500));

          const encodedChange = getEncodedToken({
            mint: tokenMintUrl,
            proofs: changeProofs,
          });
          const changeMessage = "Overpaid fee change: " + encodedChange;
          try {
            await sendPaymentAndContactMessage({
              pubkeyToReceiveMessage: productData.pubkey,
              message: changeMessage,
              isPayment: true,
              orderId,
              paymentType: "ecash",
              paymentReference: encodedChange,
              messageAmount: changeAmount,
            });
            await new Promise((resolve) => setTimeout(resolve, 500));
          } catch (error) {
            console.error("Failed to send change message:", error);
          }
        }
      } else if (payoutOutcome.status === "fallback") {
        sellerProofs = payoutOutcome.fallbackProofs;
        ecashPayoutAmount = payoutOutcome.fallbackAmount;
        sellerToken = getEncodedToken({
          mint: tokenMintUrl,
          proofs: sellerProofs,
        });
        shouldSendEcashPayout = true;
      } else {
        if (!userPubkey) {
          // Checkout is gated on sign-in, so this is unreachable; an
          // unbound record could never be safely resolved anyway.
          throw new Error(
            "Cannot record a pending seller payout without a buyer identity."
          );
        }
        // Captured so a later wallet-page resolution can send the same
        // payment-confirmation and receipt DMs checkout would have sent —
        // including the fulfillment context that selects the receipt variant.
        const pendingShippingAddress =
          shippingName &&
          shippingAddress &&
          shippingCity &&
          hasValidShippingPostcode(shippingCountry, shippingPostalCode) &&
          shippingState &&
          shippingCountry
            ? buildShippingAddressTag({
                name: shippingName,
                address: shippingAddress,
                unitNo: shippingUnitNo,
                city: shippingCity,
                postalCode: shippingPostalCode,
                state: shippingState,
                country: shippingCountry,
              })
            : undefined;
        const payout = recordPendingSellerLightningPayout({
          orderId,
          mintUrl: tokenMintUrl,
          sellerPubkey: productData.pubkey,
          buyerPubkey: userPubkey,
          lnurl,
          sellerAmount,
          status: payoutOutcome.status,
          meltQuoteId: payoutOutcome.meltQuoteId,
          recoverableProofs: [
            ...remainingProofs,
            ...donationProofs,
            ...payoutOutcome.recoverableProofs,
          ],
          quarantinedProofs: payoutOutcome.quarantinedProofs,
          errorMessage: payoutOutcome.errorMessage,
          productTitle: productData.title,
          productDetails: buildProductDetailsSuffix({
            selectedSize,
            selectedVolume,
            selectedWeight,
            selectedBulkOption,
            pickupLocation: selectedPickupLocation,
          }),
          quantity: 1,
          productAddress: productData.d
            ? `30402:${productData.pubkey}:${productData.d}`
            : undefined,
          address: pendingShippingAddress,
          pickup: selectedPickupLocation || undefined,
          donationAmount,
          donationPercentage,
        });
        throw new UnresolvedSellerLightningPayoutError(payout);
      }
    }

    if (shouldSendEcashPayout) {
      const productDetails = buildProductDetailsSuffix({
        selectedSize,
        selectedVolume,
        selectedWeight,
        selectedBulkOption,
        pickupLocation: selectedPickupLocation,
      });
      if (sellerToken && sellerProofs) {
        const paymentMessage = buildEcashPaymentMessage({
          buyerNpub: userNPub,
          title: productData.title,
          productDetails,
          token: sellerToken,
        });
        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: productData.pubkey,
          message: paymentMessage,
          isPayment: true,
          orderId,
          paymentType: "ecash",
          paymentReference: sellerToken,
          messageAmount: ecashPayoutAmount,
          pickup: selectedPickupLocation || undefined,
          donationAmountValue: donationAmount,
          donationPercentageValue: donationPercentage,
        });
      }
    }

    // Step 2: Send donation message
    if (donationToken && donationRecipientPubkey) {
      const donationMessage = "Sale donation: " + donationToken;
      try {
        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: donationRecipientPubkey,
          message: donationMessage,
          isDonation: true,
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
      } catch (error) {
        console.error("Failed to send donation message:", error);
      }
    }

    // Step 3: Send additional info message
    if (additionalInfo) {
      // Add delay between messages
      await new Promise((resolve) => setTimeout(resolve, 500));

      const additionalMessage =
        "Additional customer information: " + additionalInfo;
      try {
        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: productData.pubkey,
          message: additionalMessage,
          orderId,
          donationAmountValue: donationAmount,
          donationPercentageValue: donationPercentage,
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
      } catch (error) {
        console.error("Failed to send additional info message:", error);
      }
    }

    // Step 4: Handle shipping and contact information
    if (
      shippingName &&
      shippingAddress &&
      shippingCity &&
      hasValidShippingPostcode(shippingCountry, shippingPostalCode) &&
      shippingState &&
      shippingCountry
    ) {
      if (
        productData.shippingType === "Added Cost" ||
        productData.shippingType === "Free" ||
        productData.shippingType === "Free/Pickup"
      ) {
        const productDetails = buildProductDetailsSuffix({
          selectedSize,
          selectedVolume,
          selectedWeight,
          selectedBulkOption,
          pickupLocation: selectedPickupLocation,
        });

        const shippingAddr = {
          name: shippingName,
          address: shippingAddress,
          unitNo: shippingUnitNo,
          city: shippingCity,
          postalCode: shippingPostalCode,
          state: shippingState,
          country: shippingCountry,
        };
        const contactMessage = buildShipProductMessage(
          productDetails,
          shippingAddr
        );
        const addressTagForShipping = buildShippingAddressTag(shippingAddr);
        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: productData.pubkey,
          message: contactMessage,
          orderId,
          address: addressTagForShipping,
          donationAmountValue: donationAmount,
          donationPercentageValue: donationPercentage,
        });

        if (userPubkey) {
          const receiptMessage = buildOrderProcessedReceiptMessage(
            productData.title,
            productDetails,
            nip19.npubEncode(productData.pubkey)
          );

          // Add delay between messages
          await new Promise((resolve) => setTimeout(resolve, 500));

          await sendPaymentAndContactMessage({
            pubkeyToReceiveMessage: userPubkey,
            message: receiptMessage,
            isReceipt: true,
            orderId,
            paymentType: "ecash",
            paymentReference: tokenMintUrl,
            paymentProof: sellerToken,
            address: addressTagForShipping,
            pickup: selectedPickupLocation || undefined,
            donationAmountValue: donationAmount,
            donationPercentageValue: donationPercentage,
          });
        }
      }
    } else if (
      productData.shippingType === "N/A" ||
      productData.shippingType === "Pickup" ||
      productData.shippingType === "Free/Pickup"
    ) {
      await sendInquiryDM(productData.pubkey, productData.title);

      const productDetails = buildProductDetailsSuffix({
        selectedSize,
        selectedVolume,
        selectedWeight,
        selectedBulkOption,
        pickupLocation: selectedPickupLocation,
      });

      if (userPubkey) {
        const receiptMessage = buildOrderProcessedReceiptMessage(
          productData.title,
          productDetails,
          nip19.npubEncode(productData.pubkey)
        );

        // Add delay between messages
        await new Promise((resolve) => setTimeout(resolve, 500));

        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: userPubkey,
          message: receiptMessage,
          isReceipt: true,
          orderId,
          paymentType: "ecash",
          paymentReference: tokenMintUrl,
          paymentProof: sellerToken,
          pickup: selectedPickupLocation || undefined,
          donationAmountValue: donationAmount,
          donationPercentageValue: donationPercentage,
        });
      }
    } else {
      const productDetails = buildProductDetailsSuffix({
        selectedSize,
        selectedVolume,
        selectedWeight,
        selectedBulkOption,
        pickupLocation: selectedPickupLocation,
      });

      const receiptMessage = buildThankYouReceiptMessage(
        productData.title,
        productDetails,
        nip19.npubEncode(productData.pubkey)
      );
      await sendPaymentAndContactMessage({
        pubkeyToReceiveMessage: userPubkey!,
        message: receiptMessage,
        isReceipt: true,
        orderId,
        paymentType: "ecash",
        paymentReference: tokenMintUrl,
        paymentProof: sellerToken,
        pickup: selectedPickupLocation || undefined,
        donationAmountValue: donationAmount,
        donationPercentageValue: donationPercentage,
      });
    }

    return remainingProofs;
  };

  const handleCopyInvoice = () => {
    void copyToClipboard(invoice);
  };

  const handleCashuPayment = async (price: number, data: any) => {
    let cashuPaymentContext:
      | {
          currentTokens: Proof[];
          filteredProofs: Proof[];
        }
      | undefined;
    try {
      if (!mints || mints.length === 0) {
        throw new Error("No Cashu mint available");
      }

      if (!walletContext) {
        throw new Error("Wallet context not available");
      }

      if (
        data.shippingName ||
        data.shippingAddress ||
        data.shippingCity ||
        data.shippingPostalCode ||
        data.shippingState ||
        data.shippingCountry
      ) {
        validatePaymentData(price, {
          Name: data.shippingName || "",
          Address: data.shippingAddress || "",
          Unit: data.shippingUnitNo || "",
          City: data.shippingCity || "",
          "Postal Code": data.shippingPostalCode || "",
          "State/Province": data.shippingState || "",
          Country: data.shippingCountry || "",
          Required: data.additionalInfo || "",
        });
      } else if (data.contact || data.contactType || data.contactInstructions) {
        validatePaymentData(price, {
          Contact: data.contact || "",
          "Contact Type": data.contactType || "",
          Instructions: data.contactInstructions || "",
          Required: data.additionalInfo || "",
        });
      } else {
        validatePaymentData(price);
      }

      // Cashu spends from the buyer's wallet without a confirmation step, so
      // reprice the listing server-side first and refuse to spend materially
      // more than the buyer was shown.
      const priceQuote = await fetchListingQuote(true);
      if (!reviewShippingQuote(priceQuote)) return;
      const serverAmount = toCashuMintAmountSats(priceQuote.amount);
      assertServerAmountWithinTolerance(serverAmount, price);
      updatePendingOrderAmount(serverAmount);

      const mint = new CashuMint(mints[0]!);
      const wallet = new CashuWallet(mint);
      await wallet.loadMint();
      const mintKeySetIds = await wallet.keyChain.getKeysets();
      const { tokens: currentTokens, history: currentHistory } =
        getLocalStorageData();
      const filteredProofs = (currentTokens as Proof[]).filter((p: Proof) =>
        mintKeySetIds?.some((keysetId: MintKeyset) => keysetId.id === p.id)
      );
      cashuPaymentContext = {
        currentTokens: currentTokens as Proof[],
        filteredProofs,
      };
      const deletedEventIds = [
        ...new Set([
          ...walletContext.proofEvents
            .filter((event) =>
              event.proofs.some((proof: Proof) =>
                filteredProofs.some(
                  (filteredProof) => filteredProof.secret === proof.secret
                )
              )
            )
            .map((event) => event.id),
        ]),
      ];

      const changeProofs = await sendTokens(
        wallet,
        filteredProofs,
        serverAmount,
        mints[0]!,
        data.shippingName ? data.shippingName : undefined,
        data.shippingAddress ? data.shippingAddress : undefined,
        data.shippingUnitNo ? data.shippingUnitNo : undefined,
        data.shippingCity ? data.shippingCity : undefined,
        data.shippingPostalCode ? data.shippingPostalCode : undefined,
        data.shippingState ? data.shippingState : undefined,
        data.shippingCountry ? data.shippingCountry : undefined,
        data.additionalInfo ? data.additionalInfo : undefined
      );
      const remainingProofs = (currentTokens as Proof[]).filter(
        (p: Proof) =>
          !mintKeySetIds?.some((keysetId: MintKeyset) => keysetId.id === p.id)
      );
      let proofArray;
      if (changeProofs.length >= 1 && changeProofs) {
        proofArray = [...remainingProofs, ...changeProofs];
      } else {
        proofArray = [...remainingProofs];
      }
      storage.setJson(STORAGE_KEYS.TOKENS, proofArray);
      storage.setJson(STORAGE_KEYS.HISTORY, [
        {
          type: TRANSACTION_TYPES.PURCHASE,
          amount: serverAmount,
          date: Math.floor(Date.now() / 1000),
        },
        ...currentHistory,
      ]);
      await publishProofEvent(
        nostr!,
        signer!,
        mints[0]!,
        changeProofs && changeProofs.length >= 1 ? changeProofs : [],
        "out",
        serverAmount.toString(),
        deletedEventIds
      );
      setCashuPaymentSent(true);
      setPaymentConfirmed(true);
    } catch (error) {
      if (
        isUnresolvedSellerLightningPayoutError(error) &&
        cashuPaymentContext
      ) {
        const consumedSecrets = new Set(
          cashuPaymentContext.filteredProofs.map((proof) => proof.secret)
        );
        const unaffectedProofs = cashuPaymentContext.currentTokens.filter(
          (proof) => !consumedSecrets.has(proof.secret)
        );
        try {
          storage.setJson(STORAGE_KEYS.TOKENS, [
            ...unaffectedProofs,
            ...error.recoverableProofs,
          ]);
        } catch (storageError) {
          console.warn(
            "[product-invoice-card] failed to restore confirmed-unspent proofs to the local wallet:",
            storageError
          );
        }
        setFailureText(error.message);
        setShowFailureModal(true);
      }
      setCashuPaymentFailed(true);
    }
  };

  const displayCurrency =
    confirmedShippingPricing?.currency ?? productData.currency;
  const currentPrice = confirmedShippingPricing?.unitPrice ?? listingPrice;
  const discountAmount = confirmedShippingPricing
    ? confirmedShippingPricing.unitPrice - confirmedShippingPricing.subtotal
    : computeDiscountAmount(currentPrice, appliedDiscount);
  const discountedPrice = currentPrice - discountAmount;
  const shippingCostToAdd =
    confirmedShippingPricing?.shippingCost ??
    (formType === "shipping" ? (productData.shippingCost ?? 0) : 0);
  const discountedTotal =
    confirmedShippingPricing?.total ?? discountedPrice + shippingCostToAdd;
  const showShippingCost =
    !!confirmedShippingPricing ||
    (!requiresShippingQuote && shippingCostToAdd > 0);
  const formattedTotalCost =
    requiresShippingQuote && !confirmedShippingPricing
      ? "—"
      : formatWithCommas(
          toDisplayAmount(discountedTotal, displayCurrency),
          displayCurrency
        );

  const renderContactForm = () => {
    if (!formType) return null;

    if (formType === "contact") {
      // For contact orders, show pickup location selection if required
      if (requiresPickupLocation) {
        return (
          <div className="space-y-4">
            <h3 className="text-lg font-semibold">Select Pickup Location</h3>
            <Select
              variant="bordered"
              label="Pickup Location"
              placeholder="Choose a pickup location"
              className="max-w-full"
              selectedKeys={
                selectedPickupLocation ? [selectedPickupLocation] : []
              }
              onChange={(e) => setSelectedPickupLocation(e.target.value)}
              isRequired
            >
              {(productData.pickupLocations || []).map((location) => (
                <SelectItem key={location}>{location}</SelectItem>
              ))}
            </Select>
          </div>
        );
      }
      return (
        <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm dark:border-gray-700 dark:bg-gray-800">
          <h3 className="mb-2 text-base font-semibold">Pickup Details</h3>
          <p className="text-gray-600 dark:text-gray-300">
            This listing supports pickup, but no pickup locations were provided.
            You can continue and coordinate pickup details with the seller after
            payment.
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        {formType === "shipping" && (
          <>
            <div className="mb-6">
              <h3 className="mb-3 text-lg font-semibold">Saved Addresses</h3>
              {savedAddresses.length > 0 ? (
                <AddressPicker
                  onSelect={applySavedAddress}
                  forceExpanded={true}
                  autoSelect={false}
                  compact={true}
                  allowInlineAdd={false}
                  selectable={true}
                />
              ) : (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  No saved addresses yet. You can continue with the form below
                  for this order, or add one from Preferences to reuse later.
                </p>
              )}
            </div>

            <div className="my-4 border-t pt-4">
              <h3 className="mb-3 text-lg font-semibold">Shipping Address</h3>
            </div>

            <Controller
              name="Name"
              control={formControl}
              rules={{
                required: "A name is required.",
                maxLength: {
                  value: 50,
                  message: "This input exceed maxLength of 50.",
                },
              }}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => (
                <Input
                  variant="bordered"
                  fullWidth={true}
                  label={
                    <span>
                      Name <span className="text-red-500">*</span>
                    </span>
                  }
                  labelPlacement="inside"
                  isInvalid={!!error}
                  errorMessage={error?.message}
                  onChange={onChange}
                  onBlur={onBlur}
                  value={value || ""}
                />
              )}
            />

            <Controller
              name="Address"
              control={formControl}
              rules={{
                required: "An address is required.",
                maxLength: {
                  value: 50,
                  message: "This input exceed maxLength of 50.",
                },
              }}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => (
                <Input
                  variant="bordered"
                  fullWidth={true}
                  label={
                    <span>
                      Address <span className="text-red-500">*</span>
                    </span>
                  }
                  labelPlacement="inside"
                  isInvalid={!!error}
                  errorMessage={error?.message}
                  onChange={onChange}
                  onBlur={onBlur}
                  value={value || ""}
                />
              )}
            />

            <Controller
              name="Unit"
              control={formControl}
              rules={{
                maxLength: {
                  value: 50,
                  message: "This input exceed maxLength of 50.",
                },
              }}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => (
                <Input
                  variant="bordered"
                  fullWidth={true}
                  label="Apt, suite, unit, etc."
                  labelPlacement="inside"
                  isInvalid={!!error}
                  errorMessage={error?.message}
                  onChange={onChange}
                  onBlur={onBlur}
                  value={value || ""}
                />
              )}
            />

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Controller
                name="City"
                control={formControl}
                rules={{
                  required: "A city is required.",
                  maxLength: {
                    value: 50,
                    message: "This input exceed maxLength of 50.",
                  },
                }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => (
                  <Input
                    variant="bordered"
                    fullWidth={true}
                    label={
                      <span>
                        City <span className="text-red-500">*</span>
                      </span>
                    }
                    labelPlacement="inside"
                    isInvalid={!!error}
                    errorMessage={error?.message}
                    onChange={onChange}
                    onBlur={onBlur}
                    value={value || ""}
                  />
                )}
              />

              <Controller
                name="State/Province"
                control={formControl}
                rules={{ required: "A state/province is required." }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => (
                  <Input
                    variant="bordered"
                    fullWidth={true}
                    label={
                      <span>
                        State/Province <span className="text-red-500">*</span>
                      </span>
                    }
                    labelPlacement="inside"
                    isInvalid={!!error}
                    errorMessage={error?.message}
                    onChange={onChange}
                    onBlur={onBlur}
                    value={value || ""}
                  />
                )}
              />
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Controller
                name="Postal Code"
                control={formControl}
                rules={{
                  required: postcodeRequired && "A postal code is required.",
                  maxLength: {
                    value: 50,
                    message: "This input exceed maxLength of 50.",
                  },
                }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => (
                  <Input
                    variant="bordered"
                    fullWidth={true}
                    label={
                      <span>
                        Postal code{" "}
                        {postcodeRequired && (
                          <span className="text-red-500">*</span>
                        )}
                      </span>
                    }
                    labelPlacement="inside"
                    isInvalid={!!error}
                    errorMessage={error?.message}
                    onChange={onChange}
                    onBlur={onBlur}
                    value={value || ""}
                  />
                )}
              />

              <Controller
                name="Country"
                control={formControl}
                rules={{ required: "A country is required." }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => (
                  <CountryDropdown
                    variant="bordered"
                    aria-label="Select Country"
                    label={
                      <span>
                        Country <span className="text-red-500">*</span>
                      </span>
                    }
                    labelPlacement="inside"
                    isInvalid={!!error}
                    errorMessage={error?.message}
                    onChange={onChange}
                    onBlur={onBlur}
                    value={value || ""}
                  />
                )}
              />
            </div>
          </>
        )}

        {productData.required && productData.required !== "" && (
          <Controller
            name="Required"
            control={formControl}
            rules={{ required: "Additional information is required." }}
            render={({
              field: { onChange, onBlur, value },
              fieldState: { error },
            }) => (
              <Input
                variant="bordered"
                fullWidth={true}
                label={
                  <span>
                    Enter {productData.required}{" "}
                    <span className="text-red-500">*</span>
                  </span>
                }
                labelPlacement="inside"
                isInvalid={!!error}
                errorMessage={error?.message}
                onChange={onChange}
                onBlur={onBlur}
                value={value || ""}
              />
            )}
          />
        )}
      </div>
    );
  };

  if (showInvoiceCard) {
    return (
      <div className="bg-light-bg text-light-text dark:bg-dark-bg dark:text-dark-text flex min-h-screen w-full">
        <div className="mx-auto flex w-full max-w-7xl flex-col lg:flex-row">
          {/* Left Side - Product Summary - maintain same width */}
          <div className="w-full bg-gray-50 p-6 lg:w-1/2 dark:bg-gray-800">
            <div className="sticky top-6">
              <h2 className="mb-6 text-2xl font-bold">Order Summary</h2>

              <div className="mb-6">
                <Image
                  src={productData.images[0]}
                  alt={productData.title}
                  className="mb-4 h-32 w-32 rounded-lg object-cover"
                />

                <h3 className="mb-2 text-xl font-semibold">
                  {productData.title}
                </h3>

                {selectedSize && (
                  <p className="mb-1 text-gray-600 dark:text-gray-400">
                    Size: {selectedSize}
                  </p>
                )}

                {selectedVolume && (
                  <p className="mb-1 text-gray-600 dark:text-gray-400">
                    Volume: {selectedVolume}
                  </p>
                )}

                {selectedWeight && (
                  <p className="mb-1 text-gray-600 dark:text-gray-400">
                    Weight: {selectedWeight}
                  </p>
                )}

                {selectedBulkOption && (
                  <p className="mb-1 text-gray-600 dark:text-gray-400">
                    Bundle: {selectedBulkOption} units
                  </p>
                )}
                <p className="mb-1 text-gray-600 dark:text-gray-400">
                  Quantity: 1
                </p>
              </div>

              <div className="border-t pt-4">
                <div className="space-y-3">
                  <h4 className="font-semibold text-gray-700 dark:text-gray-300">
                    Cost Breakdown
                  </h4>
                  <div className="space-y-2 border-l-2 border-gray-200 pl-3 dark:border-gray-600">
                    <div className="text-sm font-medium">
                      {productData.title}
                    </div>
                    {appliedDiscount > 0 ? (
                      <>
                        <div className="flex justify-between text-sm">
                          <span className="ml-2">Product cost:</span>
                          <span className="text-gray-500 line-through">
                            {formatWithCommas(currentPrice, displayCurrency)}
                          </span>
                        </div>
                        <div className="flex justify-between text-sm text-green-600 dark:text-green-400">
                          <span className="ml-2">
                            {discountCode || "Discount"} ({appliedDiscount}%):
                          </span>
                          <span>
                            -
                            {formatWithCommas(
                              toDisplaySavings(
                                currentPrice,
                                discountAmount,
                                displayCurrency
                              ),
                              displayCurrency
                            )}
                          </span>
                        </div>
                        <div className="flex justify-between text-sm font-medium">
                          <span className="ml-2">Discounted price:</span>
                          <span>
                            {formatWithCommas(
                              toDisplayAmount(discountedPrice, displayCurrency),
                              displayCurrency
                            )}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex justify-between text-sm">
                        <span className="ml-2">Product cost:</span>
                        <span>
                          {formatWithCommas(currentPrice, displayCurrency)}
                        </span>
                      </div>
                    )}
                    {showShippingCost && (
                      <div className="flex justify-between text-sm">
                        <span className="ml-2">Shipping cost:</span>
                        <span>
                          {shippingCostToAdd === 0
                            ? "Free"
                            : formatWithCommas(
                                shippingCostToAdd,
                                displayCurrency
                              )}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="flex justify-between border-t pt-2 font-semibold">
                    <span>Total:</span>
                    <span>{formattedTotalCost}</span>
                  </div>
                </div>
              </div>

              <button
                onClick={() => {
                  cancelInvoicePolling();
                  setIsBeingPaid(false);
                }}
                className="text-shopstr-purple hover:text-shopstr-purple-light dark:text-shopstr-yellow dark:hover:text-shopstr-yellow-light mt-4 underline"
              >
                ← Back to product
              </button>
            </div>
          </div>

          {/* Divider */}
          <div className="h-px w-full bg-gray-300 lg:h-full lg:w-px dark:bg-gray-600"></div>

          {/* Right Side - Lightning Invoice - maintain consistent width */}
          <div className="w-full p-6 lg:w-1/2">
            <div className="w-full">
              <div className="mb-6">
                <h2 className="text-2xl font-bold">
                  {isHodlCheckout
                    ? "Lightning Escrow Invoice"
                    : "Lightning Invoice"}
                </h2>
              </div>
              <div className="flex flex-col items-center">
                {!paymentConfirmed ? (
                  <div className="flex flex-col items-center justify-center">
                    {invoiceExpired ? (
                      <div
                        role="status"
                        className="mt-4 flex flex-col items-center text-center"
                      >
                        <h3 className="text-light-text dark:text-dark-text text-lg font-medium text-gray-900">
                          Invoice expired
                        </h3>
                        <p className="text-light-text dark:text-dark-text mt-2 text-sm text-gray-600 dark:text-gray-300">
                          This Lightning invoice expired before payment was
                          received. Go back to generate a new invoice.
                        </p>
                      </div>
                    ) : qrCodeUrl ? (
                      <>
                        <h3 className="text-light-text dark:text-dark-text mt-3 text-center text-lg leading-6 font-medium text-gray-900">
                          {isHodlCheckout
                            ? "Your invoice is saved. You can resume payment from Orders."
                            : "Don't refresh or close the page until the payment has been confirmed!"}
                        </h3>
                        {!isHodlCheckout && remainingMs !== null && (
                          <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
                            Expires in {formatInvoiceCountdown(remainingMs)}
                          </p>
                        )}
                        <Image
                          alt="Lightning invoice"
                          className="object-cover"
                          src={qrCodeUrl}
                        />
                        <div className="flex items-center justify-center">
                          <p className="text-center">
                            {invoice.length > 30
                              ? `${invoice.substring(
                                  0,
                                  10
                                )}...${invoice.substring(
                                  invoice.length - 10,
                                  invoice.length
                                )}`
                              : invoice}
                          </p>
                          <ClipboardIcon
                            onClick={handleCopyInvoice}
                            className={`text-light-text dark:text-dark-text ml-2 h-4 w-4 cursor-pointer ${
                              copiedToClipboard ? "hidden" : ""
                            }`}
                          />
                          <CheckIcon
                            className={`text-light-text dark:text-dark-text ml-2 h-4 w-4 cursor-pointer ${
                              copiedToClipboard ? "" : "hidden"
                            }`}
                          />
                        </div>
                      </>
                    ) : (
                      <div>
                        <p>Waiting for payment invoice...</p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center">
                    <h3 className="mt-3 text-center text-lg leading-6 font-medium text-gray-900">
                      {isHodlCheckout
                        ? "Payment locked in escrow!"
                        : "Payment confirmed!"}
                    </h3>
                    {isHodlCheckout && hodlActiveHash && (
                      <HodlOrderDetails paymentHash={hodlActiveHash} />
                    )}
                    {isHodlCheckout && (
                      <p className="text-light-text dark:text-dark-text mt-2 max-w-sm text-center text-sm">
                        Your sats are temporarily held. Confirm receipt from
                        Orders after delivery, or raise a dispute before the
                        Lightning hold expires.
                      </p>
                    )}
                    <Image
                      alt="Payment Confirmed"
                      className="object-cover"
                      src="../payment-confirmed.gif"
                      width={350}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-light-bg text-light-text dark:bg-dark-bg dark:text-dark-text flex min-h-screen w-full">
      <div className="mx-auto flex w-full max-w-7xl flex-col lg:flex-row">
        {/* Left Side - Product Summary */}
        <div className="w-full bg-gray-50 p-6 lg:w-1/2 dark:bg-gray-800">
          <div className="sticky top-6">
            <h2 className="mb-6 text-2xl font-bold">Order Summary</h2>

            <div className="mb-6">
              <Image
                src={productData.images[0]}
                alt={productData.title}
                className="mb-4 h-32 w-32 rounded-lg object-cover"
              />

              <h3 className="mb-2 text-xl font-semibold">
                {productData.title}
              </h3>

              {selectedSize && (
                <p className="mb-1 text-gray-600 dark:text-gray-400">
                  Size: {selectedSize}
                </p>
              )}

              {selectedVolume && (
                <p className="mb-1 text-gray-600 dark:text-gray-400">
                  Volume: {selectedVolume}
                </p>
              )}

              {selectedWeight && (
                <p className="mb-1 text-gray-600 dark:text-gray-400">
                  Weight: {selectedWeight}
                </p>
              )}

              {selectedBulkOption && (
                <p className="mb-1 text-gray-600 dark:text-gray-400">
                  Bundle: {selectedBulkOption} units
                </p>
              )}
              <p className="mb-1 text-gray-600 dark:text-gray-400">
                Quantity: 1
              </p>
            </div>

            <div className="border-t pt-4">
              <div className="space-y-3">
                <h4 className="font-semibold text-gray-700 dark:text-gray-300">
                  Cost Breakdown
                </h4>
                <div className="space-y-2 border-l-2 border-gray-200 pl-3 dark:border-gray-600">
                  <div className="text-sm font-medium">{productData.title}</div>
                  {appliedDiscount > 0 ? (
                    <>
                      <div className="flex justify-between text-sm">
                        <span className="ml-2">Product cost:</span>
                        <span className="text-gray-500 line-through">
                          {formatWithCommas(currentPrice, displayCurrency)}
                        </span>
                      </div>
                      <div className="flex justify-between text-sm text-green-600 dark:text-green-400">
                        <span className="ml-2">
                          {discountCode || "Discount"} ({appliedDiscount}%):
                        </span>
                        <span>
                          -
                          {formatWithCommas(
                            toDisplaySavings(
                              currentPrice,
                              discountAmount,
                              displayCurrency
                            ),
                            displayCurrency
                          )}
                        </span>
                      </div>
                      <div className="flex justify-between text-sm font-medium">
                        <span className="ml-2">Discounted price:</span>
                        <span>
                          {formatWithCommas(
                            toDisplayAmount(discountedPrice, displayCurrency),
                            displayCurrency
                          )}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="flex justify-between text-sm">
                      <span className="ml-2">Product cost:</span>
                      <span>
                        {formatWithCommas(currentPrice, displayCurrency)}
                      </span>
                    </div>
                  )}
                  {showShippingCost && (
                    <div className="flex justify-between text-sm">
                      <span className="ml-2">Shipping cost:</span>
                      <span>
                        {shippingCostToAdd === 0
                          ? "Free"
                          : formatWithCommas(
                              shippingCostToAdd,
                              displayCurrency
                            )}
                      </span>
                    </div>
                  )}
                </div>
                <div className="flex justify-between border-t pt-2 font-semibold">
                  <span>Total:</span>
                  <span>{formattedTotalCost}</span>
                </div>
              </div>
            </div>

            <button
              onClick={() => {
                cancelInvoicePolling();
                setIsBeingPaid(false);
              }}
              className="text-shopstr-purple hover:text-shopstr-purple-light dark:text-shopstr-yellow dark:hover:text-shopstr-yellow-light mt-4 underline"
            >
              ← Back to product
            </button>
          </div>
        </div>

        {/* Divider */}
        <div className="h-px w-full bg-gray-300 lg:h-full lg:w-px dark:bg-gray-600"></div>

        {/* Right Side - Order Type Selection, Forms, and Payment */}
        <div className="w-full p-6 lg:w-1/2">
          {/* Order Type Selection */}
          {showOrderTypeSelection && (
            <>
              <h2 className="mb-6 text-2xl font-bold">Select Order Type</h2>
              <div className="space-y-4">
                {supportsShipping && supportsPickup ? (
                  <>
                    <button
                      onClick={() => handleOrderTypeSelection("shipping")}
                      className="w-full rounded-lg border border-gray-300 bg-white p-4 text-left hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600"
                    >
                      <div className="font-medium">
                        {normalizedShippingType.includes("free")
                          ? "Free shipping"
                          : "Shipping"}
                      </div>
                      <div className="text-sm text-gray-500 dark:text-gray-400">
                        Get it shipped to your address
                      </div>
                    </button>
                    <button
                      onClick={() => handleOrderTypeSelection("contact")}
                      className="w-full rounded-lg border border-gray-300 bg-white p-4 text-left hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600"
                    >
                      <div className="font-medium">Pickup</div>
                      <div className="text-sm text-gray-500 dark:text-gray-400">
                        Arrange pickup with seller
                      </div>
                    </button>
                  </>
                ) : supportsShipping ? (
                  <button
                    onClick={() => handleOrderTypeSelection("shipping")}
                    className="w-full rounded-lg border border-gray-300 bg-white p-4 text-left hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600"
                  >
                    <div className="font-medium">
                      Online order with shipping
                    </div>
                    <div className="text-sm text-gray-500 dark:text-gray-400">
                      Get it shipped to your address
                    </div>
                  </button>
                ) : (
                  <button
                    onClick={() => handleOrderTypeSelection("contact")}
                    className="w-full rounded-lg border border-gray-300 bg-white p-4 text-left hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600"
                  >
                    <div className="font-medium">Online order</div>
                    <div className="text-sm text-gray-500 dark:text-gray-400">
                      Digital or pickup delivery
                    </div>
                  </button>
                )}
              </div>
            </>
          )}

          {/* Contact/Shipping Form */}
          {formType && (
            <>
              {formType === "shipping" && (
                <h2 className="mb-6 text-2xl font-bold">
                  Shipping Information
                </h2>
              )}
              {formType === "contact" && (
                <h2 className="mb-6 text-2xl font-bold">Payment Method</h2>
              )}

              <form
                onSubmit={handleFormSubmit((data) => onFormSubmit(data))}
                className="space-y-6"
              >
                {renderContactForm()}

                <div
                  className={`space-y-4 ${
                    formType === "shipping" ? "border-t pt-6" : ""
                  }`}
                >
                  {formType === "shipping" && (
                    <h3 className="mb-4 text-lg font-semibold">
                      Payment Method
                    </h3>
                  )}

                  {requiresShippingQuote &&
                    !confirmedShippingPricing &&
                    (currentShippingPreview?.error ? (
                      <div>
                        <p role="alert">{currentShippingPreview.error}</p>
                        <Button
                          onClick={() => {
                            setShippingPreview(undefined);
                            setShippingQuoteAttempt((attempt) => attempt + 1);
                          }}
                        >
                          Retry shipping quote
                        </Button>
                      </div>
                    ) : (
                      <p role="status">Checking shipping…</p>
                    ))}
                  {currentShippingPreview?.changed && (
                    <p role="status">
                      The price changed. Review the new total before paying.
                    </p>
                  )}

                  <Button
                    className={`${SHOPSTRBUTTONCLASSNAMES} w-full ${
                      !canPay ? "cursor-not-allowed opacity-50" : ""
                    }`}
                    disabled={!canPay}
                    onClick={() => {
                      if (!isLoggedIn) {
                        onOpen();
                        return;
                      }
                      handleFormSubmit((data) =>
                        onFormSubmit(data, "lightning")
                      )();
                    }}
                    startContent={<BoltIcon className="h-6 w-6" />}
                  >
                    Pay with Lightning: {formattedTotalCost}
                  </Button>

                  {hodlCheckoutError && (
                    <div className="text-sm text-red-500">
                      <p>{hodlCheckoutError}</p>
                      <a className="underline" href="/orders">
                        Review saved orders
                      </a>
                      {hodlActiveHash && (
                        <Button
                          size="sm"
                          onPress={async () => {
                            if (signer && hodlCheckoutParams.current) {
                              await startNewHodlCheckout(
                                signer,
                                hodlCheckoutParams.current
                              );
                              setHodlActiveHash(null);
                              setHodlCheckoutError("");
                            }
                          }}
                        >
                          Start a separate new purchase
                        </Button>
                      )}
                    </div>
                  )}
                  {isHodlEscrowFeatureEnabled() && (
                    <p className="text-sm text-amber-700 dark:text-amber-400">
                      Lightning escrow holds payment for a limited number of
                      blocks, not days of guaranteed protection. Complete
                      pickup/delivery and resolve disputes before the hold
                      expires.{" "}
                      {formType === "shipping" &&
                      process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING !== "true"
                        ? "This checkout supports HODL escrow for pickup/contact only."
                        : ""}
                    </p>
                  )}
                  {isHodlEscrowFeatureEnabled() &&
                    (formType === "contact" ||
                      process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING ===
                        "true") && (
                      <Button
                        className={`${SHOPSTRBUTTONCLASSNAMES} w-full ${
                          !canPay ? "cursor-not-allowed opacity-50" : ""
                        }`}
                        disabled={!canPay}
                        onClick={() => {
                          if (!isLoggedIn) {
                            onOpen();
                            return;
                          }
                          handleFormSubmit((data) =>
                            onFormSubmit(data, "hodl")
                          )();
                        }}
                        startContent={<ShieldCheckIcon className="h-6 w-6" />}
                      >
                        Pay with Lightning Escrow: {formattedTotalCost}
                      </Button>
                    )}

                  {hasTokensAvailable && (
                    <Button
                      className={`${SHOPSTRBUTTONCLASSNAMES} w-full ${
                        !canPay ? "cursor-not-allowed opacity-50" : ""
                      }`}
                      disabled={!canPay}
                      onClick={() => {
                        if (!isLoggedIn) {
                          onOpen();
                          return;
                        }
                        handleFormSubmit((data) =>
                          onFormSubmit(data, "cashu")
                        )();
                      }}
                      startContent={<BanknotesIcon className="h-6 w-6" />}
                    >
                      Pay with Cashu: {formattedTotalCost}
                    </Button>
                  )}
                  {/* NWC Button */}
                  {nwcInfo && hasStoredConnection && (
                    <Button
                      className={`${SHOPSTRBUTTONCLASSNAMES} w-full ${
                        !canPay ? "cursor-not-allowed opacity-50" : ""
                      }`}
                      disabled={!canPay || isNwcLoading}
                      isLoading={isNwcLoading}
                      onClick={() => {
                        if (!isLoggedIn) {
                          onOpen();
                          return;
                        }
                        // We must call handleFormSubmit to get the validated form data
                        handleFormSubmit((data) =>
                          // Then pass that data to our new NWC payment handler
                          onFormSubmit(data, "nwc")
                        )();
                      }}
                      startContent={<WalletIcon className="h-6 w-6" />}
                    >
                      Pay with {nwcInfo.alias || "NWC"}: {formattedTotalCost}
                    </Button>
                  )}
                </div>
              </form>
            </>
          )}
        </div>
      </div>

      <SignInModal isOpen={isOpen} onClose={onClose} />

      <FailureModal
        bodyText={failureText}
        isOpen={showFailureModal}
        onClose={() => {
          setShowFailureModal(false);
          setFailureText("");
        }}
      />
    </div>
  );
}

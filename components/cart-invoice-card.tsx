import HodlCartCheckout, {
  type HodlCartItem,
} from "@/components/hodl/hodl-cart-checkout";
import { isHodlEscrowFeatureEnabled } from "@/utils/lightning/hodl-order-client";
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
  Card,
  CardHeader,
  CardBody,
  Divider,
  Image,
  useDisclosure,
  Select,
  SelectItem,
  Input,
  Checkbox,
} from "@heroui/react";
import {
  BanknotesIcon,
  BoltIcon,
  CheckIcon,
  ClipboardIcon,
  WalletIcon,
} from "@heroicons/react/24/outline";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  getEncodedToken,
  Proof,
  Keyset as MintKeyset,
} from "@cashu/cashu-ts";
import { safeSwap } from "@/utils/cashu/swap-retry-service";
import {
  isSellerP2pkEscrowActive,
  resolveP2pkCheckoutOutputConfig,
  resolveSellerCheckoutProfile,
} from "@/utils/cashu/p2pk-checkout";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import { toCashuMintAmountSats } from "@/utils/cashu/payment-amount";
import { getDonationRecipientPubkey } from "@/utils/payments/donation-recipient";
import {
  buildProductDetailsSuffix,
  splitDonationAndSellerAmount,
  isEligibleForLightningPayout,
  buildLightningPaymentMessage,
  buildEcashPaymentMessage,
  buildShipProductMessage,
  buildShippingAddressTag,
  buildOrderProcessedReceiptMessage,
  buildThankYouReceiptMessage,
  buildPaymentEventOptions,
} from "@/utils/payments/checkout-messages";
import { executeSellerLightningPayout } from "@/utils/payments/lightning-payout";
import {
  isUnresolvedSellerLightningPayoutError,
  recordPendingSellerLightningPayout,
  UnresolvedSellerLightningPayoutError,
} from "@/utils/payments/pending-lightning-payouts";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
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
  getSavedAddresses,
  getLocalStorageData,
  publishProofEvent,
  saveAddress,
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
import { ProductData } from "@/utils/parsers/product-parser-functions";
import { NostrWebLNProvider } from "@getalby/sdk";
import { formatWithCommas } from "./utility-components/display-monetary-info";
import {
  getCartLineDisplayAmounts,
  toDisplayAmount,
} from "@/utils/payments/display-amounts";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import SignInModal from "./sign-in/SignInModal";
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
  CombinedFormData,
  SavedAddress,
  ShopProfile,
  TRANSACTION_TYPES,
} from "@/utils/types/types";
import { Controller } from "react-hook-form";
import {
  buildShippingAdjustedProductTotals,
  cartHasMixedShippingWithPickup,
  computeSellerFreeShippingStatus,
  computeWaivedShippingInSats,
  getCartShippingPredicate,
  getCartUnitShippingCost,
  ProductTotalsInSats,
  sumProductTotalsInSats,
} from "@/utils/cart-totals";
import { mapWithConcurrency } from "@/utils/concurrency";
import {
  createStorageKey,
  storage,
  STORAGE_KEYS,
  STORAGE_KEY_PREFIXES,
} from "@/utils/storage";
import {
  CART_LISTINGS_CHANGED,
  type CartListingUpdate,
} from "@/utils/payments/cart-listing-updates";

const CART_SHIPPING_CONVERSION_CONCURRENCY = 6;
const REVIEW_REMAINING_CART =
  "Some items were already paid. Go back to your cart to review the remaining items.";
const CHECK_CART_PAYMENT =
  "Shopstr is checking the current seller payment. Wait for it to finish before trying again.";

class CartHandoffError extends Error {
  constructor(
    readonly recoverableProofs: Proof[],
    readonly inputsChanged: boolean,
    readonly needsMintCheck: boolean,
    cause: unknown
  ) {
    super("Cart payment hand-off failed.", { cause });
  }
}

function getCartHandoffMessage(error: unknown, hasPaidItems: boolean) {
  if (isUnresolvedSellerLightningPayoutError(error)) return error.message;
  if (error instanceof CartHandoffError && error.needsMintCheck) {
    return "A seller payment could not be confirmed. Check Orders and Wallet before trying again.";
  }
  return hasPaidItems
    ? REVIEW_REMAINING_CART
    : "Checkout stopped. Check your wallet for any returned funds before trying again.";
}

function removeCartItems(productIds: string[]) {
  const idsToRemove = new Set(productIds);
  const cart = storage.getJson<ProductData[]>(STORAGE_KEYS.CART, [], {
    validate: Array.isArray,
  });
  const remainingItems = cart.filter((item) => !idsToRemove.has(item?.id));
  if (remainingItems.length !== cart.length) {
    storage.setJson(STORAGE_KEYS.CART, remainingItems);
  }
}

export default function CartInvoiceCard({
  products,
  quantities,
  shippingTypes,
  productTotalsInSats,
  subtotalCost,
  appliedDiscounts = {},
  discountCodes = {},
  shopProfiles,
  freeShippingThresholdsInSats,
  onBackToCart,
  onListingsChanged,
  setInvoiceIsPaid,
  setInvoiceGenerationFailed,
  setCashuPaymentSent,
  setCashuPaymentFailed,
}: {
  products: ProductData[];
  quantities: { [key: string]: number };
  shippingTypes: { [key: string]: string };
  productTotalsInSats: ProductTotalsInSats;
  subtotalCost: number;
  appliedDiscounts?: { [key: string]: number };
  discountCodes?: { [key: string]: string };
  shopProfiles?: Map<string, ShopProfile>;
  freeShippingThresholdsInSats?: Record<string, number>;
  onBackToCart?: () => void;
  onListingsChanged?: (updates: CartListingUpdate[]) => void;
  setInvoiceIsPaid: (invoiceIsPaid: boolean) => void;
  setInvoiceGenerationFailed: (invoiceGenerationFailed: boolean) => void;
  setCashuPaymentSent: (cashuPaymentSent: boolean) => void;
  setCashuPaymentFailed: (cashuPaymentFailed: boolean) => void;
}) {
  const { mints, tokens } = getLocalStorageData();
  const {
    isLoggedIn,
    pubkey: userPubkey,
    npub: userNPub,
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
  const [saveDetails, setSaveDetails] = useState(false);
  const [saveAddressLabel, setSaveAddressLabel] = useState("");
  const [selectedSavedAddressId, setSelectedSavedAddressId] = useState<
    string | null
  >(null);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [invoice, setInvoice] = useState("");
  const [invoiceExpiresAt, setInvoiceExpiresAt] = useState<number | null>(null);
  const [invoiceExpired, setInvoiceExpired] = useState(false);
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const { copied: copiedToClipboard, copy: copyToClipboard } =
    useCopyToClipboard();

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
  const sellerHandoffRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (
      !showInvoiceCard ||
      !invoiceExpiresAt ||
      paymentConfirmed ||
      invoiceExpired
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
  }, [showInvoiceCard, invoiceExpiresAt, paymentConfirmed, invoiceExpired]);

  // Cancels any in-flight invoice polling. Verifies the quote state with the
  // mint before deleting the local record so a late payment made right as the
  // buyer backs out is promoted to paid_unclaimed for MintRecoveryBoot.
  const cancelInvoicePolling = useCallback(() => {
    sellerHandoffRef.current?.abort();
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

  const backToCart = () => {
    if (sellerHandoffRef.current) {
      setShowInvoiceCard(false);
      setFailureText(CHECK_CART_PAYMENT);
      setShowFailureModal(true);
      return;
    }
    cancelInvoicePolling();
    onBackToCart?.();
  };

  const [orderConfirmed, setOrderConfirmed] = useState(false);
  const paidCartItemIds = useRef(new Set<string>());

  const completeCartItem = (productId: string) => {
    paidCartItemIds.current.add(productId);
    removeCartItems([productId]);
  };

  const pendingOrderRef = useRef<{
    orderId: string;
    productTitle: string;
    amount: string;
    currency: string;
    paymentMethod: string;
    sellerPubkey: string;
    shippingAddress?: string;
    pickupLocations: Record<string, string>;
    selectedSize?: string;
    selectedVolume?: string;
    selectedWeight?: string;
    selectedBulkOption?: string;
  } | null>(null);

  useEffect(() => {
    const pendingOrder = pendingOrderRef.current;
    if (paymentConfirmed && pendingOrder) {
      try {
        const cartItems = products.map((p: any) => ({
          title: p.title || p.productName,
          image: p.images?.[0] || "",
          amount: String(currentProductTotalsInSats[p.id] || 0),
          currency: "sats",
          quantity: quantities[p.id] || 1,
          shipping: shippingTypes[p.id] || "",
          pickupLocation: pendingOrder.pickupLocations[p.id],
          selectedSize: p.selectedSize || undefined,
          selectedVolume: p.selectedVolume || undefined,
          selectedWeight: p.selectedWeight || undefined,
          selectedBulkOption: p.selectedBulkOption
            ? String(p.selectedBulkOption)
            : undefined,
        }));
        const freeShippingApplied = waivedShippingInSats > 0;
        storage.setSessionJson(STORAGE_KEYS.ORDER_SUMMARY, {
          productTitle: pendingOrder.productTitle,
          productImage: products[0]?.images?.[0] || "",
          amount: String(totalCost),
          subtotal: String(subtotalCost),
          currency: pendingOrder.currency,
          paymentMethod: pendingOrder.paymentMethod,
          orderId: pendingOrder.orderId,
          shippingAddress: pendingOrder.shippingAddress,
          sellerPubkey: pendingOrder.sellerPubkey,
          isCart: true,
          cartItems,
          freeShippingApplied,
          originalShippingCost: freeShippingApplied
            ? String(waivedShippingInSats)
            : undefined,
        });
      } catch {}

      pendingOrderRef.current = null;
    }
  }, [paymentConfirmed]);

  const walletContext = useContext(CashuWalletContext);
  const { cashuPubkey } = walletContext;

  const { isOpen, onOpen, onClose } = useDisclosure();

  const [hodlItems, setHodlItems] = useState<HodlCartItem[] | null>(null);
  const [formType, setFormType] = useState<
    "shipping" | "contact" | "combined" | null
  >(null);
  const [showOrderTypeSelection, setShowOrderTypeSelection] = useState(true);

  const sellerFreeShippingStatus = useMemo(
    () =>
      computeSellerFreeShippingStatus({
        products: products.map((product) => ({
          ...product,
          price: product.price ?? 0,
        })),
        quantities,
        appliedDiscounts,
        getShopProfileContent: (pubkey) => shopProfiles?.get(pubkey)?.content,
        productTotalsInSats,
        freeShippingThresholdsInSats,
      }),
    [
      products,
      quantities,
      appliedDiscounts,
      shopProfiles,
      productTotalsInSats,
      freeShippingThresholdsInSats,
    ]
  );

  // Shared with product-invoice-card via sendListingInquiry so the two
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

  const renderP2pkCartBadge = (sellerPubkey: string) => {
    const p2pk = profileContext.profileData.get(sellerPubkey)?.content.p2pk;
    if (!isSellerP2pkEscrowActive(p2pk)) return null;
    return (
      <div className="mt-2 inline-flex items-center gap-1 rounded-full border border-yellow-500/30 bg-yellow-500/10 px-2 py-1 text-[11px] font-medium text-yellow-700 dark:text-yellow-300">
        🔒 P2PK Escrow · {p2pk!.refundDelayDays}d reclaim opens
      </div>
    );
  };

  const [showFailureModal, setShowFailureModal] = useState(false);

  const [isNwcLoading, setIsNwcLoading] = useState(false);
  const [failureText, setFailureText] = useState("");

  const [shippingPickupPreference, setShippingPickupPreference] = useState<
    "shipping" | "contact"
  >("shipping");
  const [showFreePickupSelection, setShowFreePickupSelection] = useState(false);

  const [currentProductTotalsInSats, setCurrentProductTotalsInSats] =
    useState<ProductTotalsInSats>(productTotalsInSats);
  const [totalCost, setTotalCost] = useState<number>(subtotalCost);
  const [waivedShippingInSats, setWaivedShippingInSats] = useState(0);

  const {
    handleSubmit: handleFormSubmit,
    control: formControl,
    watch,
    setValue,
  } = useForm();

  // Watch form values to validate completion
  const watchedValues = watch();
  const postcodeRequired = isShippingPostcodeRequired(watchedValues.Country);

  const uniqueShippingTypes = useMemo(() => {
    return Array.from(new Set(Object.values(shippingTypes)));
  }, [shippingTypes]);

  const hasShippingPickupProducts = useMemo(() => {
    return Object.values(shippingTypes).includes("Free/Pickup");
  }, [shippingTypes]);

  const hasMixedShippingWithPickup = useMemo(
    () => cartHasMixedShippingWithPickup(shippingTypes),
    [shippingTypes]
  );

  const [requiredInfo, setRequiredInfo] = useState("");
  const defaultSavedAddress = useMemo(
    () =>
      savedAddresses.find((address) => address.isDefault) ||
      savedAddresses[0] ||
      null,
    [savedAddresses]
  );

  useEffect(() => {
    setCurrentProductTotalsInSats(productTotalsInSats);
    setTotalCost(subtotalCost);
  }, [productTotalsInSats, subtotalCost]);

  useEffect(() => {
    if (products && products.length > 0) {
      const requiredFields = products
        .map((product) => product.required)
        .filter((field) => field)
        .join(", ");
      setRequiredInfo(requiredFields);
    }
  }, [products]);

  useEffect(() => {
    const loadSavedAddresses = () => {
      setSavedAddresses(getSavedAddresses());
    };

    loadSavedAddresses();
    window.addEventListener("storage", loadSavedAddresses);

    return () => {
      window.removeEventListener("storage", loadSavedAddresses);
    };
  }, []);

  const pickupProducts = useMemo(() => {
    if (!formType) return [];
    const ships = getCartShippingPredicate({
      formType,
      hasMixedShippingWithPickup,
      shippingPickupPreference,
    });
    return products.filter((product) => {
      const shippingType = shippingTypes[product.id];
      return (
        (shippingType === "Pickup" || shippingType === "Free/Pickup") &&
        !ships(shippingType)
      );
    });
  }, [
    formType,
    hasMixedShippingWithPickup,
    products,
    shippingPickupPreference,
    shippingTypes,
  ]);

  const productsWithPickupLocations = pickupProducts.filter(
    (product) => product.pickupLocations?.length
  );
  const productsWithoutPickupLocations = pickupProducts.filter(
    (product) => !product.pickupLocations?.length
  );
  const selectedPickupLocations: Record<string, string> = {};
  for (const product of productsWithPickupLocations) {
    const locations = product.pickupLocations;
    const location =
      locations?.length === 1
        ? locations[0]
        : watchedValues[`pickupLocation_${product.id}`];
    if (locations?.includes(location)) {
      selectedPickupLocations[product.id] = location;
    }
  }

  const isFormValid =
    Object.keys(selectedPickupLocations).length ===
      productsWithPickupLocations.length &&
    (formType === "contact" ||
      ((formType === "shipping" || formType === "combined") &&
        !!(
          watchedValues.Name?.trim() &&
          watchedValues.Address?.trim() &&
          watchedValues.City?.trim() &&
          hasValidShippingPostcode(
            watchedValues.Country,
            watchedValues["Postal Code"]
          ) &&
          watchedValues["State/Province"]?.trim() &&
          watchedValues.Country?.trim() &&
          (!saveDetails || saveAddressLabel.trim()) &&
          (!requiredInfo || watchedValues.Required?.trim())
        )));

  const generateNewKeys = async () => {
    try {
      const { nsec: nsecForSender, npub: npubForSender } = await generateKeys();
      const { nsec: nsecForReceiver, npub: npubForReceiver } =
        await generateKeys();

      return {
        senderNpub: npubForSender,
        senderNsec: nsecForSender,
        receiverNpub: npubForReceiver,
        receiverNsec: nsecForReceiver,
      };
    } catch {
      return null;
    }
  };

  const toOrderMessageKeys = (keys: {
    senderNpub: string;
    senderNsec: string;
    receiverNpub: string;
    receiverNsec: string;
  }): OrderMessageEphemeralKeys => ({
    senderPubkey: nip19.decode(keys.senderNpub).data as string,
    senderPrivkey: nip19.decode(keys.senderNsec).data as Uint8Array,
    receiverPubkey: nip19.decode(keys.receiverNpub).data as string,
    receiverPrivkey: nip19.decode(keys.receiverNsec).data as Uint8Array,
  });

  const buildPaymentMessageContent = async (
    senderPubkey: string,
    product: ProductData,
    isPayment?: boolean,
    isReceipt?: boolean,
    isDonation?: boolean,
    orderId?: string,
    paymentType?: string,
    paymentReference?: string,
    paymentProof?: string,
    messageAmount?: number,
    productQuantity?: number,
    contact?: string,
    address?: string,
    pickup?: string,
    donationAmountValue?: number,
    donationPercentageValue?: number
  ): Promise<{ messageSubject: string; messageOptions: any }> => {
    let buyerPubkey = await signer?.getPubKey?.();
    if (!buyerPubkey) {
      buyerPubkey = senderPubkey;
    }

    const quantity = productQuantity || quantities[product.id] || 1;
    let messageSubject = "";
    let messageOptions: any = {};
    if (isPayment) {
      messageSubject = "order-payment";
      messageOptions = buildPaymentEventOptions({
        orderAmount: messageAmount ? messageAmount : totalCost,
        orderId,
        productData: product,
        quantity,
        paymentType,
        paymentReference,
        paymentProof,
        contact,
        address,
        buyerPubkey,
        pickup,
        donationAmount: donationAmountValue,
        donationPercentage: donationPercentageValue,
        selectedSize: product.selectedSize,
        selectedVolume: product.selectedVolume,
        selectedWeight: product.selectedWeight,
        selectedBulkOption: product.selectedBulkOption,
      });
    } else if (isReceipt) {
      messageSubject = "order-receipt";
      messageOptions = {
        isOrder: true,
        type: 4,
        orderAmount: messageAmount ? messageAmount : totalCost,
        orderId,
        productData: product,
        quantity,
        status: "confirmed",
        paymentType,
        paymentReference,
        paymentProof,
        address,
        buyerPubkey,
        pickup,
        donationAmount: donationAmountValue,
        donationPercentage: donationPercentageValue,
        selectedSize: product.selectedSize,
        selectedVolume: product.selectedVolume,
        selectedWeight: product.selectedWeight,
        selectedBulkOption: product.selectedBulkOption,
      };
    } else if (isDonation) {
      messageSubject = "donation";
    } else if (orderId) {
      messageSubject = "order-info";
      messageOptions = {
        isOrder: true,
        type: 1,
        orderAmount: messageAmount ? messageAmount : totalCost,
        orderId,
        productData: product,
        quantity,
        contact,
        address,
        buyerPubkey,
        pickup,
        donationAmount: donationAmountValue,
        donationPercentage: donationPercentageValue,
        selectedSize: product.selectedSize,
        selectedVolume: product.selectedVolume,
        selectedWeight: product.selectedWeight,
        selectedBulkOption: product.selectedBulkOption,
      };
    }

    return { messageSubject, messageOptions };
  };

  // Single sender for every cart checkout message. Callers that already
  // hold an order's keys pass them in (reused across retry attempts so a
  // retried message keeps the same sender identity); without keys a fresh
  // pair is generated. Takes an options object — with this many fields,
  // positional parameters can be silently swapped at a call site.
  type SendPaymentAndContactMessageOptions = {
    pubkeyToReceiveMessage: string;
    message: string;
    product: ProductData;
    isPayment?: boolean;
    isReceipt?: boolean;
    isDonation?: boolean;
    orderId?: string;
    paymentType?: string;
    paymentReference?: string;
    paymentProof?: string;
    messageAmount?: number;
    productQuantity?: number;
    keys?: {
      senderNpub: string;
      senderNsec: string;
      receiverNpub: string;
      receiverNsec: string;
    };
    contact?: string;
    address?: string;
    pickup?: string;
    donationAmountValue?: number;
    donationPercentageValue?: number;
    retryCount?: number;
    strictDelivery?: boolean;
    onBeforeDelivery?: () => void;
  };

  const sendPaymentAndContactMessage = async (
    options: SendPaymentAndContactMessageOptions
  ) => {
    const {
      pubkeyToReceiveMessage,
      message,
      product,
      isPayment,
      isReceipt,
      isDonation,
      orderId,
      paymentType,
      paymentReference,
      paymentProof,
      messageAmount,
      productQuantity,
      keys,
      contact,
      address,
      pickup,
      donationAmountValue,
      donationPercentageValue,
      retryCount = 3,
      strictDelivery = false,
      onBeforeDelivery,
    } = options;
    let rawKeys = keys;
    if (!rawKeys) {
      const newKeys = await generateNewKeys();
      if (!newKeys) {
        setFailureText("Failed to generate new keys for messages!");
        setShowFailureModal(true);
        return;
      }
      rawKeys = newKeys;
    }
    const ephemeralKeys = toOrderMessageKeys(rawKeys);
    const { messageSubject, messageOptions } = await buildPaymentMessageContent(
      ephemeralKeys.senderPubkey,
      product,
      isPayment,
      isReceipt,
      isDonation,
      orderId,
      paymentType,
      paymentReference,
      paymentProof,
      messageAmount,
      productQuantity,
      contact,
      address,
      pickup,
      donationAmountValue,
      donationPercentageValue
    );

    // Retry with backoff like the product card. Still throws after the
    // final attempt so callers keep their existing failure handling.
    await sendOrderMessageWithRetries({
      nostr: nostr!,
      signer,
      recipientPubkey: pubkeyToReceiveMessage,
      message,
      subject: messageSubject,
      messageOptions,
      keys: ephemeralKeys,
      strictDelivery,
      maxAttempts: retryCount,
      failureLabel: "Order message",
      onBeforeDelivery,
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
  };

  const validatePaymentData = (
    price: number,
    data?: ShippingFormData | ContactFormData | CombinedFormData
  ) => {
    if (price < 1) {
      throw new Error("Payment amount must be greater than 0 sats");
    }

    if (data) {
      if ("Name" in data && "Contact" in data) {
        const combinedData = data as CombinedFormData;
        if (
          !combinedData.Name?.trim() ||
          !combinedData.Address?.trim() ||
          !combinedData.City?.trim() ||
          !hasValidShippingPostcode(
            combinedData.Country,
            combinedData["Postal Code"]
          ) ||
          !combinedData["State/Province"]?.trim() ||
          !combinedData.Country?.trim() ||
          !combinedData.Contact?.trim() ||
          !combinedData["Contact Type"]?.trim() ||
          !combinedData.Instructions?.trim()
        ) {
          throw new Error("Required fields are missing");
        }
      } else if ("Name" in data) {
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

  type CartMintQuoteResponse = {
    request?: string;
    quote?: string;
    amount: number;
    mintUrl: string;
    breakdown: { [productId: string]: number };
    appliedDiscounts?: { [sellerPubkey: string]: number };
  };

  /**
   * Requests server-validated cart pricing (and, unless priceOnly, a mint
   * quote) from /api/cart/mint-quote. The server re-resolves each listing,
   * reprices it, re-validates discount codes, and recomputes shipping — the
   * client-displayed totals are never trusted for payment.
   */
  const requestCartQuote = async (
    priceOnly: boolean
  ): Promise<CartMintQuoteResponse | null> => {
    const response = await fetch("/api/cart/mint-quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: products.map((product) => ({
          productId: product.id,
          quantity: quantities[product.id] || 1,
          selectedSize: product.selectedSize || undefined,
          selectedVolume: product.selectedVolume || undefined,
          selectedWeight: product.selectedWeight || undefined,
          selectedBulkOption: product.selectedBulkOption || undefined,
        })),
        formType,
        shippingPickupPreference: shippingPickupPreference || undefined,
        discountCodes:
          discountCodes && Object.keys(discountCodes).length > 0
            ? discountCodes
            : undefined,
        priceOnly,
      }),
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (
        onListingsChanged &&
        response.status === 409 &&
        payload.code === CART_LISTINGS_CHANGED &&
        Array.isArray(payload.updates) &&
        payload.updates.length > 0
      ) {
        onListingsChanged(payload.updates);
        return null;
      }
      throw new Error(
        typeof payload.error === "string"
          ? payload.error
          : "Failed to verify your cart total. Please try again."
      );
    }

    const cartQuote = payload as CartMintQuoteResponse;
    if (
      typeof cartQuote.amount !== "number" ||
      !cartQuote.mintUrl ||
      !cartQuote.breakdown
    ) {
      throw new Error(
        "The server cart quote was incomplete. Please try again."
      );
    }
    for (const product of products) {
      const productTotal = cartQuote.breakdown[product.id];
      if (typeof productTotal !== "number" || productTotal < 1) {
        throw new Error("Failed to calculate cart totals for payment.");
      }
    }
    if (
      !priceOnly &&
      (typeof cartQuote.request !== "string" ||
        !cartQuote.request ||
        typeof cartQuote.quote !== "string" ||
        !cartQuote.quote)
    ) {
      throw new Error(
        "The server did not return a payment invoice. Please try again."
      );
    }
    return cartQuote;
  };

  /**
   * Guards automatic payment paths (NWC / Cashu) against paying more than
   * the buyer was shown. Listings can be repriced between page load and
   * checkout; a small tolerance — max(2 sats, 1%) — absorbs rounding and
   * exchange-rate drift, anything above it aborts before funds move.
   */
  const assertServerAmountWithinTolerance = (serverAmount: number) => {
    const tolerance = Math.max(2, Math.ceil(totalCost * 0.01));
    if (serverAmount - totalCost > tolerance) {
      throw new Error(
        `The verified cart total (${serverAmount} sats) is higher than the displayed total (${totalCost} sats). Prices may have changed — please review your cart and try again.`
      );
    }
  };

  const applyServerPricing = (cartQuote: CartMintQuoteResponse) => {
    setCurrentProductTotalsInSats(cartQuote.breakdown);
    setTotalCost(cartQuote.amount);
    if (pendingOrderRef.current) {
      pendingOrderRef.current.amount = String(cartQuote.amount);
      pendingOrderRef.current.currency = "sats";
    }
  };

  const getItemFulfillment = (
    product: ProductData,
    address?: string,
    pickup?: string
  ) => {
    const shippingType = shippingTypes[product.id] ?? product.shippingType;
    const ships =
      formType !== null &&
      (shippingType === "Added Cost" ||
        shippingType === "Free" ||
        shippingType === "Free/Pickup") &&
      getCartShippingPredicate({
        formType,
        hasMixedShippingWithPickup,
        shippingPickupPreference,
      })(shippingType);
    return {
      shippingType,
      ships,
      address: ships ? address : undefined,
      pickupLocation:
        !ships && (shippingType === "Pickup" || shippingType === "Free/Pickup")
          ? selectedPickupLocations[product.id] || pickup || undefined
          : undefined,
    };
  };

  const onFormSubmit = async (
    data: { [x: string]: string },
    paymentType?: "lightning" | "cashu" | "nwc" | "hodl"
  ) => {
    if (sellerHandoffRef.current) return;
    if (products.some((product) => paidCartItemIds.current.has(product.id))) {
      setFailureText(REVIEW_REMAINING_CART);
      setShowFailureModal(true);
      return;
    }
    try {
      // totalCost is already in sats with discounts applied
      const price = totalCost;

      if (price < 1) {
        throw new Error("Total price is less than 1 sat.");
      }
      const commonData = {
        additionalInfo: data["Required"],
      };

      let paymentData: any = commonData;

      if (formType === "shipping" || formType === "combined") {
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

      if (
        saveDetails &&
        (formType === "shipping" || formType === "combined") &&
        paymentData.shippingName &&
        paymentData.shippingAddress
      ) {
        saveAddress({
          id: selectedSavedAddressId || undefined,
          name: paymentData.shippingName,
          address: paymentData.shippingAddress,
          unit: paymentData.shippingUnitNo || "",
          city: paymentData.shippingCity,
          state: paymentData.shippingState,
          zip: paymentData.shippingPostalCode || "",
          country: paymentData.shippingCountry,
          label: saveAddressLabel.trim(),
          isDefault: false,
        });
      }

      const addressTag =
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
      const productTitles = products
        .map((p: any) => {
          const parts = [p.title || p.productName];
          if (p.selectedSize) parts.push(`Size: ${p.selectedSize}`);
          if (p.selectedVolume) parts.push(`Volume: ${p.selectedVolume}`);
          if (p.selectedWeight) parts.push(`Weight: ${p.selectedWeight}`);
          if (p.selectedBulkOption)
            parts.push(`Bundle: ${p.selectedBulkOption} units`);
          const qty = quantities[p.id];
          if (qty && qty > 1) parts.push(`Qty: ${qty}`);
          return parts.join(" - ");
        })
        .join("; ");
      pendingOrderRef.current = {
        orderId: "",
        productTitle: productTitles,
        amount: String(price),
        currency: "sats",
        paymentMethod: paymentType || "lightning",
        sellerPubkey: products[0]?.pubkey || "",
        shippingAddress: addressTag,
        pickupLocations: selectedPickupLocations,
      };

      if (paymentType === "hodl") {
        setHodlItems(
          products.map((product) => {
            const { ships, address, pickupLocation } = getItemFulfillment(
              product,
              addressTag
            );
            return {
              title: product.title,
              params: {
                productId: product.id,
                quantity: quantities[product.id] ?? 1,
                formType: ships ? "shipping" : "contact",
                selectedSize: product.selectedSize,
                selectedVolume: product.selectedVolume,
                selectedWeight: product.selectedWeight,
                selectedBulkOption: product.selectedBulkOption,
                discountCode: discountCodes[product.pubkey],
                fulfillment: {
                  address,
                  pickupLocation,
                  contact: [
                    data["Contact Type"],
                    data.Contact,
                    data.Instructions,
                  ]
                    .filter(Boolean)
                    .join("\n"),
                  additionalInfo: data.Required,
                },
              },
            };
          })
        );
      } else if (paymentType === "cashu") {
        await handleCashuPayment(price, paymentData);
      } else if (paymentType === "nwc") {
        await handleNWCPayment(price, paymentData);
      } else {
        await handleLightningPayment(price, paymentData);
      }
    } catch {
      setFailureText("Payment failed. Please try again.");
      setShowFailureModal(true);
    }
  };

  const resetCurrentProductTotals = () => {
    setCurrentProductTotalsInSats(productTotalsInSats);
    setTotalCost(subtotalCost);
    setWaivedShippingInSats(0);
  };

  const buildShippingCostsInSats = async () => {
    const entries = await mapWithConcurrency(
      products,
      CART_SHIPPING_CONVERSION_CONCURRENCY,
      async (product) =>
        [product.id, await convertShippingToSats(product)] as const
    );
    return Object.fromEntries(entries);
  };

  const applyCurrentProductTotals = async (
    shouldAddShipping: (shippingType?: string) => boolean
  ) => {
    try {
      const shippingCostsInSats = await buildShippingCostsInSats();
      const shippingParams = {
        products,
        quantities,
        shippingTypes,
        shippingCostsInSats,
        sellerFreeShippingStatus,
        shouldAddShipping,
      };
      const updatedProductTotalsInSats = buildShippingAdjustedProductTotals({
        ...shippingParams,
        baseProductTotalsInSats: productTotalsInSats,
      });

      setCurrentProductTotalsInSats(updatedProductTotalsInSats);
      setTotalCost(sumProductTotalsInSats(updatedProductTotalsInSats));
      setWaivedShippingInSats(computeWaivedShippingInSats(shippingParams));

      return true;
    } catch (err) {
      handleShippingConversionError(err);
      return false;
    }
  };

  const handleOrderTypeSelection = async (selectedOrderType: string) => {
    setShowOrderTypeSelection(false);

    if (selectedOrderType === "shipping") {
      setFormType("shipping");
      if (
        !(await applyCurrentProductTotals(
          getCartShippingPredicate({
            formType: "shipping",
            hasMixedShippingWithPickup,
          })
        ))
      )
        return;
    } else if (selectedOrderType === "contact") {
      setFormType("contact");
      setShippingPickupPreference("contact");
      resetCurrentProductTotals();
    } else if (selectedOrderType === "combined") {
      setFormType("combined");
      if (hasMixedShippingWithPickup) {
        setShowFreePickupSelection(true);
        resetCurrentProductTotals();
      } else {
        if (
          !(await applyCurrentProductTotals(
            getCartShippingPredicate({
              formType: "combined",
              hasMixedShippingWithPickup: false,
            })
          ))
        ) {
          return;
        }
      }
    }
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
      validatePaymentData(invoiceAmount, data);

      const cartQuote = await requestCartQuote(false);
      if (!cartQuote) return;
      const serverAmount = toCashuMintAmountSats(cartQuote.amount);
      // NWC pays automatically without showing the buyer an invoice, so a
      // silent server-side repricing above the displayed total must abort
      // before the wallet is charged.
      assertServerAmountWithinTolerance(serverAmount);
      applyServerPricing(cartQuote);

      const pr = cartQuote.request!;
      const hash = cartQuote.quote!;
      const wallet = new CashuWallet(new CashuMint(cartQuote.mintUrl));
      await wallet.loadMint();
      const expiresAtMs = getInvoiceExpiresAtMs(pr);
      invoicePollRef.current.abortController?.abort();
      const abortController = new AbortController();
      recordPendingMintQuote({
        quoteId: hash,
        mintUrl: cartQuote.mintUrl,
        amount: serverAmount,
        invoice: pr,
      });
      invoicePollRef.current = {
        cancelled: false,
        activeQuoteId: hash,
        mintUrl: cartQuote.mintUrl,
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
        serverAmount,
        hash,
        data,
        cartQuote.breakdown,
        cartQuote.mintUrl,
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
      validatePaymentData(invoiceAmount, data);

      setShowInvoiceCard(true);
      const cartQuote = await requestCartQuote(false);
      if (!cartQuote) {
        setShowInvoiceCard(false);
        return;
      }
      const serverAmount = toCashuMintAmountSats(cartQuote.amount);
      applyServerPricing(cartQuote);

      const pr = cartQuote.request!;
      const hash = cartQuote.quote!;
      const wallet = new CashuWallet(new CashuMint(cartQuote.mintUrl));
      await wallet.loadMint();

      const expiresAtMs = getInvoiceExpiresAtMs(pr);
      setInvoiceExpired(false);
      setInvoiceExpiresAt(expiresAtMs);
      setRemainingMs(Math.max(0, expiresAtMs - Date.now()));
      invoicePollRef.current.abortController?.abort();
      const abortController = new AbortController();

      recordPendingMintQuote({
        quoteId: hash,
        mintUrl: cartQuote.mintUrl,
        amount: serverAmount,
        invoice: pr,
      });
      invoicePollRef.current = {
        cancelled: false,
        activeQuoteId: hash,
        mintUrl: cartQuote.mintUrl,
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
        serverAmount,
        hash,
        data,
        cartQuote.breakdown,
        cartQuote.mintUrl,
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

  /** CHECKS WHETHER INVOICE HAS BEEN PAID */
  async function invoiceHasBeenPaid(
    wallet: CashuWallet,
    convertedPrice: number,
    hash: string,
    data: any,
    serverBreakdown: { [productId: string]: number },
    paymentMintUrl: string,
    expiresAtMs?: number,
    abortSignal?: AbortSignal
  ) {
    const checkoutProductIds = Object.keys(serverBreakdown);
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
        // First check if the quote has been paid (bounded retry on transient
        // failures so a single network blip doesn't abandon the polling loop).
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
            mintUrl: paymentMintUrl,
            amount: convertedPrice,
            invoice: existing?.invoice ?? "",
            status: "paid_unclaimed",
          });
          try {
            const proofs = await withMintRetry(
              () => wallet.mintProofsBolt11(convertedPrice, hash),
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
                  paymentMintUrl,
                  proofs,
                  convertedPrice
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
              const controller = new AbortController();
              sellerHandoffRef.current = controller;
              try {
                const handoff = sendTokens(
                  wallet,
                  proofs,
                  data,
                  serverBreakdown,
                  paymentMintUrl,
                  controller.signal
                );
                try {
                  await withDeadline(
                    () => handoff,
                    45000,
                    "seller payment hand-off"
                  );
                } catch (error) {
                  if (!isTimeoutError(error)) throw error;
                  controller.abort();
                  setShowInvoiceCard(false);
                  setInvoice("");
                  setQrCodeUrl(null);
                  setFailureText(CHECK_CART_PAYMENT);
                  setShowFailureModal(true);
                  // A mint request already in flight may still settle. Wait for
                  // its result before deciding which proofs can be returned.
                  await handoff;
                }
                markMintQuoteClaimed(hash);
                setShowFailureModal(false);
                setPaymentConfirmed(true);
                setInvoiceIsPaid(true);
                setQrCodeUrl(null);
                settled = true;
                break;
              } catch (handoffError) {
                const unresolvedPayout =
                  isUnresolvedSellerLightningPayoutError(handoffError);
                const partiallyPaid = paidCartItemIds.current.size > 0;
                const needsMintCheck =
                  handoffError instanceof CartHandoffError &&
                  handoffError.needsMintCheck;
                const proofsToRecover =
                  unresolvedPayout || handoffError instanceof CartHandoffError
                    ? handoffError.recoverableProofs
                    : [];
                if (proofsToRecover.length > 0) {
                  await recoverProofsToBuyerWallet(
                    nostr!,
                    signer!,
                    paymentMintUrl,
                    proofsToRecover,
                    sumProofAmounts(proofsToRecover)
                  );
                }
                if (needsMintCheck) {
                  updatePendingMintQuote(hash, {
                    status: "failed_terminal",
                    lastErrorMessage:
                      "Seller payment outcome could not be confirmed.",
                  });
                } else {
                  markMintQuoteClaimed(hash);
                }
                setShowInvoiceCard(false);
                setInvoice("");
                setQrCodeUrl(null);
                setFailureText(
                  getCartHandoffMessage(handoffError, partiallyPaid)
                );
                setShowFailureModal(true);
                console.warn(
                  "[cart-invoice-card] seller hand-off failed; proofs recovered to buyer wallet:",
                  handoffError
                );
                settled = true;
                break;
              } finally {
                sellerHandoffRef.current = null;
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
              removeCartItems(checkoutProductIds);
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
        } else if (quoteState.state === "UNPAID") {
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
        } else if (quoteState.state === "ISSUED") {
          // Quote was already processed successfully but we never saw the
          // proofs locally. Mark terminal so boot recovery doesn't loop on it.
          updatePendingMintQuote(hash, {
            status: "failed_terminal",
            lastErrorMessage: "Quote ISSUED before local claim recorded proofs",
          });
          removeCartItems(checkoutProductIds);
          setPaymentConfirmed(true);
          setQrCodeUrl(null);
          setFailureText(
            "Payment was received but your connection dropped! Please check your wallet balance."
          );
          setShowFailureModal(true);
          settled = true;
          break;
        } else {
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
          setInvoiceGenerationFailed(true);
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
        mintUrl: paymentMintUrl,
        wallet,
      });
    }
  }

  const sendTokens = async (
    wallet: CashuWallet,
    proofs: Proof[],
    data: any,
    productTotals: { [productId: string]: number },
    paymentMintUrl: string,
    signal?: AbortSignal
  ) => {
    let remainingProofs = proofs;
    let unsentSellerProofs: Proof[] = [];
    let unsentDonationProofs: Proof[] = [];
    let needsMintCheck = false;

    const swapFor = async (
      amount: number,
      label: string,
      outputConfig?: NonNullable<Parameters<typeof safeSwap>[3]>["outputConfig"]
    ) => {
      signal?.throwIfAborted();
      const inputs = remainingProofs;
      // Until the mint answers, neither the inputs nor replacement outputs
      // can be treated as spendable.
      remainingProofs = [];
      needsMintCheck = true;
      const outcome = await safeSwap(wallet, amount, inputs, {
        sendConfig: { includeFees: true },
        outputConfig,
      });
      if (outcome.status === "swapped") {
        remainingProofs = outcome.keep;
        needsMintCheck = false;
        return outcome.send;
      }
      if (outcome.status === "unswapped") {
        remainingProofs = inputs;
        needsMintCheck = false;
      }
      throw new Error(outcome.errorMessage ?? `${label} did not complete`);
    };

    // Handle both form field naming conventions
    const shippingAddr = data.shippingName
      ? {
          name: data.shippingName,
          address: data.shippingAddress,
          unitNo: data.shippingUnitNo,
          city: data.shippingCity,
          state: data.shippingState,
          postalCode: data.shippingPostalCode,
          country: data.shippingCountry,
        }
      : {
          name: data.Name,
          address: data.Address,
          unitNo: data.Unit,
          city: data.City,
          state: data["State/Province"],
          postalCode: data["Postal Code"],
          country: data.Country,
        };
    const shippingAddressTag = shippingAddr.name
      ? buildShippingAddressTag(shippingAddr)
      : undefined;

    const sendProduct = async (product: ProductData) => {
      const { shippingType, ships, address, pickupLocation } =
        getItemFulfillment(
          product,
          shippingAddressTag,
          data[`pickupLocation_${product.id}`]
        );
      const productDetails = buildProductDetailsSuffix({
        selectedSize: product.selectedSize,
        selectedVolume: product.selectedVolume,
        selectedWeight: product.selectedWeight,
        selectedBulkOption: product.selectedBulkOption,
        pickupLocation,
      });
      const title = product.title;
      const pubkey = product.pubkey;
      const required = product.required;
      const tokenAmount = productTotals[product.id] || 0;
      if (tokenAmount < 1) {
        throw new Error("Failed to calculate cart totals for payment.");
      }
      let sellerToken;
      let donationToken;
      let donationProofs: Proof[] = [];
      const orderId = uuidv4();

      if (pendingOrderRef.current && !pendingOrderRef.current.orderId) {
        pendingOrderRef.current.orderId = orderId;
      }

      // Before any token or DM carries the order id to the seller.
      await registerOrderParticipantsOnServer(signer, orderId, product);

      const sellerProfile = await resolveSellerCheckoutProfile({
        sellerPubkey: pubkey,
        cachedProfile: profileContext.profileData.get(pubkey),
      });
      const buyerProfile = userPubkey
        ? profileContext.profileData.get(userPubkey)
        : undefined;
      const sellerP2pk = sellerProfile?.content?.p2pk;
      const p2pkOutputConfig = await resolveP2pkCheckoutOutputConfig({
        sellerP2pk,
        amountSats: tokenAmount,
        mintUrl: paymentMintUrl,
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
        tokenAmount,
        donationPercentage
      );
      let sellerProofs: Proof[] = [];

      // Generate keys once per order to ensure consistent sender pubkey
      const orderKeys = await generateNewKeys();
      if (!orderKeys) {
        throw new Error("Failed to generate new keys for messages!");
      }
      const paymentPreference =
        sellerProfile?.content?.payment_preference || "ecash";
      const lnurl = sellerProfile?.content?.lud16 || "";

      if (sellerAmount > 0) {
        sellerProofs = await swapFor(
          sellerAmount,
          "Seller payout swap",
          p2pkOutputConfig
        );
        if (!p2pkOutputConfig) unsentSellerProofs = sellerProofs;
        sellerToken = getEncodedToken({
          mint: paymentMintUrl,
          proofs: sellerProofs,
        });
      }

      if (p2pkOutputConfig && sellerToken) {
        await persistBuyerP2pkEscrowRecord(
          nostr,
          signer,
          createBuyerP2pkEscrowRecord({
            orderId,
            mint: paymentMintUrl,
            token: sellerToken,
            amount: sellerAmount,
            sellerNostrPubkey: pubkey,
            outputConfig: p2pkOutputConfig,
            createdAt: Math.floor(Date.now() / 1000),
          })
        );
      }

      // Handle donation if applicable
      if (donationAmount > 0) {
        donationProofs = await swapFor(donationAmount, "Donation swap");
        unsentDonationProofs = donationProofs;
        donationToken = getEncodedToken({
          mint: paymentMintUrl,
          proofs: donationProofs,
        });
      }

      // Step 1: Send payment message (if applicable)
      const isLightningPayout = isEligibleForLightningPayout({
        sellerP2pk: sellerProfile?.content?.p2pk,
        paymentPreference,
        lnurl,
      });
      let shouldSendEcashPayout = !isLightningPayout;
      let ecashPayoutAmount = sellerAmount;

      if (isLightningPayout && sellerProofs) {
        signal?.throwIfAborted();
        unsentSellerProofs = [];
        needsMintCheck = true;
        const payoutOutcome = await executeSellerLightningPayout(
          wallet,
          lnurl,
          sellerAmount,
          sellerProofs
        );
        needsMintCheck = false;
        if (payoutOutcome.status === "completed") {
          completeCartItem(product.id);
          const { meltAmount, changeProofs, changeAmount } = payoutOutcome;
          const paymentMessage = buildLightningPaymentMessage({
            buyerNpub: userNPub,
            title,
            productDetails,
            lnurl,
            quantity: quantities[product.id],
          });
          await sendPaymentAndContactMessage({
            pubkeyToReceiveMessage: pubkey,
            message: paymentMessage,
            product,
            isPayment: true,
            orderId,
            paymentType: "lightning",
            paymentReference: lnurl,
            messageAmount: meltAmount,
            productQuantity:
              quantities[product.id] && quantities[product.id]! > 1
                ? quantities[product.id]
                : 1,
            keys: orderKeys,
            address,
            pickup: pickupLocation,
            donationAmountValue: donationAmount,
            donationPercentageValue: donationPercentage,
          });

          if (changeAmount >= 1 && changeProofs.length > 0) {
            // Add delay between messages to prevent browser throttling
            await new Promise((resolve) => setTimeout(resolve, 500));

            const encodedChange = getEncodedToken({
              mint: paymentMintUrl,
              proofs: changeProofs,
            });
            const changeMessage = "Overpaid fee change: " + encodedChange;
            try {
              await sendPaymentAndContactMessage({
                pubkeyToReceiveMessage: pubkey,
                message: changeMessage,
                product,
                isPayment: true,
                orderId,
                paymentType: "ecash",
                paymentReference: encodedChange,
                messageAmount: changeAmount,
                keys: orderKeys,
              });
              await new Promise((resolve) => setTimeout(resolve, 500));
            } catch (error) {
              console.error("Failed to send change message:", error);
            }
          }
        } else if (payoutOutcome.status === "fallback") {
          sellerProofs = payoutOutcome.fallbackProofs;
          unsentSellerProofs = sellerProofs;
          ecashPayoutAmount = payoutOutcome.fallbackAmount;
          sellerToken = getEncodedToken({
            mint: paymentMintUrl,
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
          const payout = recordPendingSellerLightningPayout({
            orderId,
            mintUrl: paymentMintUrl,
            sellerPubkey: pubkey,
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
            // Captured so a later wallet-page resolution can send the seller
            // the same payment-confirmation DM checkout would have sent.
            productTitle: title,
            productDetails,
            quantity:
              quantities[product.id] && quantities[product.id]! > 1
                ? quantities[product.id]
                : 1,
            productAddress: product.d
              ? `30402:${product.pubkey}:${product.d}`
              : undefined,
            address,
            pickup: pickupLocation,
            donationAmount,
            donationPercentage,
          });
          throw new UnresolvedSellerLightningPayoutError(payout);
        }
      }

      if (shouldSendEcashPayout) {
        if (sellerToken && sellerProofs) {
          signal?.throwIfAborted();
          if (!userPubkey || !signer) {
            throw new Error(
              "Cannot save a seller payment without the buyer identity."
            );
          }
          // Keep a buyer-encrypted copy separate from spendable wallet proofs.
          // One key per order prevents retries or other tabs replacing it.
          const quarantineKey = createStorageKey(
            STORAGE_KEY_PREFIXES.QUARANTINED_CART_PAYMENT,
            orderId
          );
          const quarantineRecord = JSON.stringify({
            orderId,
            buyerPubkey: userPubkey,
            sellerPubkey: pubkey,
            productId: product.id,
            mintUrl: paymentMintUrl,
            amountSats: ecashPayoutAmount,
            encryptedToken: await signer.encrypt(userPubkey, sellerToken),
            createdAt: Date.now(),
          });
          const paymentMessage = buildEcashPaymentMessage({
            buyerNpub: userNPub,
            title,
            productDetails,
            token: sellerToken,
            quantity: quantities[product.id],
          });
          await sendPaymentAndContactMessage({
            pubkeyToReceiveMessage: pubkey,
            message: paymentMessage,
            product,
            isPayment: true,
            orderId,
            paymentType: "ecash",
            paymentReference: sellerToken,
            messageAmount: ecashPayoutAmount,
            productQuantity:
              quantities[product.id] && quantities[product.id]! > 1
                ? quantities[product.id]
                : 1,
            keys: orderKeys,
            address,
            pickup: pickupLocation,
            donationAmountValue: donationAmount,
            donationPercentageValue: donationPercentage,
            strictDelivery: true,
            onBeforeDelivery: () => {
              signal?.throwIfAborted();
              // setItem propagates storage failures. Never publish a token
              // unless we have saved it for reconciliation first.
              storage.setItem(quarantineKey, quarantineRecord);
              // Once the wrap can be cached, it may reach the seller even if
              // this or a later attempt throws.
              unsentSellerProofs = [];
              needsMintCheck = true;
            },
          });
          needsMintCheck = false;
          completeCartItem(product.id);
          try {
            storage.removeItem(quarantineKey);
          } catch {
            // Cleanup failure must never cause a second payment.
            console.warn("Could not clear the delivered cart payment record.");
          }
        }
      }

      // Step 2: Send donation message
      if (donationToken && donationRecipientPubkey) {
        signal?.throwIfAborted();
        const donationMessage = "Sale donation: " + donationToken;
        try {
          unsentDonationProofs = [];
          await sendPaymentAndContactMessage({
            pubkeyToReceiveMessage: donationRecipientPubkey,
            message: donationMessage,
            product,
            isDonation: true,
          });
          await new Promise((resolve) => setTimeout(resolve, 500));
        } catch (error) {
          console.error("Failed to send donation message:", error);
        }
      }

      // Step 3: Send additional info message
      if (required && required !== "" && data.additionalInfo) {
        // Add delay before additional info message
        await new Promise((resolve) => setTimeout(resolve, 500));

        const additionalMessage =
          "Additional customer information: " + data.additionalInfo;
        try {
          await sendPaymentAndContactMessage({
            pubkeyToReceiveMessage: pubkey,
            message: additionalMessage,
            product,
            orderId,
            keys: orderKeys,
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
        ships &&
        shippingAddr.name &&
        shippingAddr.address &&
        shippingAddr.city &&
        shippingAddr.state &&
        shippingAddr.country &&
        hasValidShippingPostcode(shippingAddr.country, shippingAddr.postalCode)
      ) {
        const contactMessage = buildShipProductMessage(
          productDetails,
          shippingAddr
        );
        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: pubkey,
          message: contactMessage,
          product,
          orderId,
          keys: orderKeys,
          address,
          donationAmountValue: donationAmount,
          donationPercentageValue: donationPercentage,
        });

        if (userPubkey) {
          const receiptMessage = buildOrderProcessedReceiptMessage(
            title,
            productDetails,
            nip19.npubEncode(product.pubkey)
          );

          await new Promise((resolve) => setTimeout(resolve, 500));

          await sendPaymentAndContactMessage({
            pubkeyToReceiveMessage: userPubkey,
            message: receiptMessage,
            product,
            isReceipt: true,
            orderId,
            keys: orderKeys,
            address,
            donationAmountValue: donationAmount,
            donationPercentageValue: donationPercentage,
          });
        }
      } else if (
        !ships &&
        (formType === "contact" || formType === "combined") &&
        (shippingType === "N/A" ||
          shippingType === "Pickup" ||
          shippingType === "Free/Pickup")
      ) {
        await sendInquiryDM(pubkey, title);

        if (userPubkey) {
          const receiptMessage = buildOrderProcessedReceiptMessage(
            title,
            productDetails,
            nip19.npubEncode(product.pubkey)
          );

          // Add delay between messages
          await new Promise((resolve) => setTimeout(resolve, 500));

          await sendPaymentAndContactMessage({
            pubkeyToReceiveMessage: userPubkey,
            message: receiptMessage,
            product,
            isReceipt: true,
            orderId,
            keys: orderKeys,
            pickup: pickupLocation,
            donationAmountValue: donationAmount,
            donationPercentageValue: donationPercentage,
          });
        }
      } else {
        const receiptMessage = buildThankYouReceiptMessage(
          title,
          productDetails,
          nip19.npubEncode(product.pubkey)
        );
        await sendPaymentAndContactMessage({
          pubkeyToReceiveMessage: userPubkey!,
          message: receiptMessage,
          product,
          isReceipt: true,
          orderId,
          keys: orderKeys,
          address,
          pickup: pickupLocation,
          donationAmountValue: donationAmount,
          donationPercentageValue: donationPercentage,
        });
      }
      if (!paidCartItemIds.current.has(product.id)) {
        completeCartItem(product.id);
      }
    };

    try {
      for (const product of products) {
        signal?.throwIfAborted();
        await sendProduct(product);
      }
    } catch (error) {
      if (isUnresolvedSellerLightningPayoutError(error)) throw error;
      throw new CartHandoffError(
        [...remainingProofs, ...unsentSellerProofs, ...unsentDonationProofs],
        remainingProofs !== proofs,
        needsMintCheck,
        error
      );
    }

    return remainingProofs;
  };

  const handleCopyInvoice = () => {
    void copyToClipboard(invoice);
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

    if (product.currency.toLowerCase() === "btc") {
      return shippingCost * 100000000;
    }

    try {
      const currencyData = {
        amount: shippingCost,
        currency: product.currency,
      };
      const { getSatoshiValue } = await import("@getalby/lightning-tools");
      const numSats = await getSatoshiValue(currencyData);
      return Math.round(numSats);
    } catch (err) {
      // Use console.warn so the Next.js dev overlay doesn't escalate
      // this. Re-throw so callers can show a real failure modal —
      // silently returning 0 would let the buyer pay 0-sats shipping
      // on a non-zero shipping cost.
      console.warn("Failed to convert shipping cost to sats:", err);
      throw new Error(
        `Could not look up the current ${product.currency} → sats exchange rate for shipping. Please try again in a moment.`
      );
    }
  };

  // Small helper so every async callsite that calls convertShippingToSats
  // surfaces the same friendly failure modal instead of crashing as an
  // unhandled rejection.
  const handleShippingConversionError = (err: unknown) => {
    const message =
      err instanceof Error && err.message
        ? err.message
        : "Could not calculate shipping right now. Please try again in a moment.";
    setFailureText(message);
    setShowFailureModal(true);
  };

  const formattedTotalCost = formatWithCommas(totalCost, "sats");

  const handleCashuPayment = async (price: number, data: any) => {
    let cashuPaymentContext:
      | {
          filteredProofs: Proof[];
          deletedEventIds: string[];
        }
      | undefined;
    try {
      if (!mints || mints.length === 0) {
        throw new Error("No Cashu mint available");
      }

      if (!walletContext) {
        throw new Error("Wallet context not available");
      }

      validatePaymentData(price, data);

      // Cashu spends from the buyer's wallet without a confirmation step, so
      // reprice the cart server-side first and refuse to spend materially
      // more than the buyer was shown.
      const cartQuote = await requestCartQuote(true);
      if (!cartQuote) return;
      const serverAmount = toCashuMintAmountSats(cartQuote.amount);
      assertServerAmountWithinTolerance(serverAmount);
      applyServerPricing(cartQuote);

      const mint = new CashuMint(mints[0]!);
      const wallet = new CashuWallet(mint);
      await wallet.loadMint();
      const mintKeySetIds = await wallet.keyChain.getKeysets();
      const { tokens: currentTokens, history: currentHistory } =
        getLocalStorageData();
      const filteredProofs = (currentTokens as Proof[]).filter((p: Proof) =>
        mintKeySetIds?.some((keysetId: MintKeyset) => keysetId.id === p.id)
      );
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
      cashuPaymentContext = {
        filteredProofs,
        deletedEventIds,
      };
      const changeProofs = await sendTokens(
        wallet,
        filteredProofs,
        data,
        cartQuote.breakdown,
        mints[0]!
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
      setOrderConfirmed(true);
      setPaymentConfirmed(true);
      setCashuPaymentSent(true);
    } catch (error) {
      const unresolvedPayout = isUnresolvedSellerLightningPayoutError(error);
      if (
        (unresolvedPayout ||
          (error instanceof CartHandoffError && error.inputsChanged)) &&
        cashuPaymentContext
      ) {
        const replacedSecrets = new Set(
          [
            ...cashuPaymentContext.filteredProofs,
            ...error.recoverableProofs,
          ].map((proof) => proof.secret)
        );
        const unaffectedProofs = (
          getLocalStorageData().tokens as Proof[]
        ).filter((proof) => !replacedSecrets.has(proof.secret));
        try {
          storage.setJson(STORAGE_KEYS.TOKENS, [
            ...unaffectedProofs,
            ...error.recoverableProofs,
          ]);
          if (error instanceof CartHandoffError && !error.needsMintCheck) {
            const spent =
              sumProofAmounts(cashuPaymentContext.filteredProofs) -
              sumProofAmounts(error.recoverableProofs);
            await publishProofEvent(
              nostr!,
              signer!,
              mints[0]!,
              error.recoverableProofs,
              "out",
              String(spent),
              cashuPaymentContext.deletedEventIds
            );
          } else if (
            error instanceof CartHandoffError &&
            error.recoverableProofs.length > 0
          ) {
            await publishProofEvent(
              nostr!,
              signer!,
              mints[0]!,
              error.recoverableProofs,
              "in",
              String(sumProofAmounts(error.recoverableProofs))
            );
          }
        } catch (storageError) {
          console.warn(
            "[cart-invoice-card] failed to restore confirmed-unspent proofs to the local wallet:",
            storageError
          );
        }
      }
      if (
        unresolvedPayout ||
        error instanceof CartHandoffError ||
        paidCartItemIds.current.size > 0
      ) {
        setFailureText(
          getCartHandoffMessage(error, paidCartItemIds.current.size > 0)
        );
        setShowFailureModal(true);
      }
      setCashuPaymentFailed(true);
    }
  };

  const applySavedAddress = (addr: SavedAddress) => {
    setSelectedSavedAddressId(addr.id);
    setSaveAddressLabel(addr.label);
    setValue("Name", addr.name, {
      shouldValidate: true,
      shouldDirty: true,
    });
    setValue("Address", addr.address, {
      shouldValidate: true,
      shouldDirty: true,
    });
    setValue("Unit", addr.unit || "", {
      shouldValidate: true,
      shouldDirty: true,
    });
    setValue("City", addr.city, {
      shouldValidate: true,
      shouldDirty: true,
    });
    setValue("State/Province", addr.state, {
      shouldValidate: true,
      shouldDirty: true,
    });
    setValue("Postal Code", addr.zip, {
      shouldValidate: true,
      shouldDirty: true,
    });
    setValue("Country", addr.country, {
      shouldValidate: true,
      shouldDirty: true,
    });
  };

  const renderContactForm = () => {
    if (!formType) return null;

    return (
      <div className="space-y-4">
        {(formType === "shipping" || formType === "combined") && (
          <>
            <AddressPicker
              autoSelect={false}
              compact
              allowInlineAdd={false}
              onSelect={applySavedAddress}
            />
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

            {/* Two-column layout for City and State/Province */}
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

            {/* Two-column layout for Postal Code and Country */}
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

            <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <Checkbox
                isSelected={saveDetails}
                onValueChange={setSaveDetails}
                classNames={{
                  base: "mt-0",
                  label: "text-sm",
                }}
              >
                Save this address for future use
              </Checkbox>

              <Button
                size="sm"
                variant="flat"
                onClick={() => {
                  if (defaultSavedAddress) {
                    applySavedAddress(defaultSavedAddress);
                  }
                }}
                isDisabled={!defaultSavedAddress}
              >
                Use default address
              </Button>
            </div>

            {saveDetails && (
              <Input
                variant="bordered"
                fullWidth={true}
                label={
                  <span>
                    Save address as <span className="text-red-500">*</span>
                  </span>
                }
                labelPlacement="inside"
                placeholder="e.g. Home, Office"
                value={saveAddressLabel}
                onChange={(e) => setSaveAddressLabel(e.target.value)}
              />
            )}
          </>
        )}

        {productsWithPickupLocations.length > 0 && (
          <div className="space-y-4">
            <h4 className="font-medium text-gray-700 dark:text-gray-300">
              Select Pickup Locations
            </h4>
            {productsWithPickupLocations.map((product) => (
              <Controller
                key={product.id}
                name={`pickupLocation_${product.id}`}
                control={formControl}
                defaultValue={selectedPickupLocations[product.id] ?? ""}
                rules={{
                  validate: (value) =>
                    product.pickupLocations?.includes(value) ||
                    "Choose a pickup location.",
                }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => (
                  <Select
                    variant="bordered"
                    label={`${product.title} - Pickup Location`}
                    placeholder="Select pickup location"
                    disallowEmptySelection={
                      product.pickupLocations?.length === 1
                    }
                    isRequired
                    isInvalid={!!error}
                    errorMessage={error?.message}
                    onChange={onChange}
                    onBlur={onBlur}
                    selectedKeys={value ? [value] : []}
                  >
                    {(product.pickupLocations || []).map((location) => (
                      <SelectItem key={location}>{location}</SelectItem>
                    ))}
                  </Select>
                )}
              />
            ))}
          </div>
        )}

        {productsWithoutPickupLocations.map((product) => (
          <div
            key={product.id}
            className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm dark:border-gray-700 dark:bg-gray-800"
          >
            <h4 className="mb-2 text-base font-semibold">
              {product.title} - Pickup Details
            </h4>
            <p className="text-gray-600 dark:text-gray-300">
              This listing supports pickup, but no pickup locations were
              provided. You can continue and coordinate pickup details with the
              seller after payment.
            </p>
          </div>
        ))}

        {formType !== "contact" && requiredInfo && (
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
                    Enter {requiredInfo} <span className="text-red-500">*</span>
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
        <div className="mx-auto flex w-full flex-col lg:flex-row">
          {/* Order Summary - Full width on mobile, half on desktop */}
          <div className="w-full bg-gray-50 p-6 lg:w-1/2 dark:bg-gray-800">
            <div className="sticky top-6">
              <h2 className="mb-6 text-2xl font-bold">Order Summary</h2>

              <div className="mb-6 space-y-4">
                {products.map((product) => (
                  <div key={product.id} className="flex items-center space-x-4">
                    <Image
                      src={product.images[0]}
                      alt={product.title}
                      className="h-16 w-16 rounded-lg object-cover"
                    />
                    <div className="flex-1">
                      <h3 className="font-medium">{product.title}</h3>
                      {product.selectedSize && (
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          Size: {product.selectedSize}
                        </p>
                      )}
                      {product.selectedVolume && (
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          Volume: {product.selectedVolume}
                        </p>
                      )}
                      {product.selectedWeight && (
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          Weight: {product.selectedWeight}
                        </p>
                      )}
                      {product.selectedBulkOption && (
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          Bundle: {product.selectedBulkOption} units
                        </p>
                      )}
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        Quantity: {quantities[product.id] || 1}
                      </p>
                      {renderP2pkCartBadge(product.pubkey)}
                    </div>
                  </div>
                ))}
              </div>

              <div className="border-t pt-4">
                <div className="space-y-3">
                  <h4 className="font-semibold text-gray-700 dark:text-gray-300">
                    Cost Breakdown
                  </h4>
                  <div className="space-y-3">
                    {products.map((product) => {
                      const discount = appliedDiscounts[product.pubkey] || 0;
                      const line = getCartLineDisplayAmounts({
                        unitPrice:
                          product.bulkPrice !== undefined
                            ? product.bulkPrice
                            : product.volumePrice !== undefined
                              ? product.volumePrice
                              : product.weightPrice !== undefined
                                ? product.weightPrice
                                : (product.price ?? 0),
                        unitShippingCost: getCartUnitShippingCost(product),
                        quantity: quantities[product.id] || 1,
                        discountPercent: discount,
                        currency: product.currency,
                      });

                      // Determine if shipping should be shown for this product
                      const shouldShowShipping =
                        !sellerFreeShippingStatus[product.pubkey]?.qualifies &&
                        formType !== null &&
                        getCartShippingPredicate({
                          formType,
                          hasMixedShippingWithPickup,
                          shippingPickupPreference:
                            shippingPickupPreference ?? undefined,
                        })(shippingTypes[product.id]);

                      return (
                        <div
                          key={product.id}
                          className="space-y-2 border-l-2 border-gray-200 pl-3 dark:border-gray-600"
                        >
                          <div className="text-sm font-medium">
                            {product.title}{" "}
                            {quantities[product.id] &&
                              quantities[product.id]! > 1 &&
                              `(x${quantities[product.id]})`}
                          </div>
                          <div className="flex justify-between text-sm">
                            <span className="ml-2">Product cost:</span>
                            <span
                              className={
                                discount > 0 ? "text-gray-500 line-through" : ""
                              }
                            >
                              {formatWithCommas(
                                line.productCost,
                                product.currency
                              )}
                            </span>
                          </div>
                          {discount > 0 && (
                            <>
                              <div className="flex justify-between text-sm text-green-600 dark:text-green-400">
                                <span className="ml-2">
                                  {(discountCodes &&
                                    discountCodes[product.pubkey]) ||
                                    "Discount"}{" "}
                                  ({discount}%):
                                </span>
                                <span>
                                  -
                                  {formatWithCommas(
                                    line.savings,
                                    product.currency
                                  )}
                                </span>
                              </div>
                              <div className="flex justify-between text-sm font-medium">
                                <span className="ml-2">Discounted price:</span>
                                <span>
                                  {formatWithCommas(
                                    line.discountedPrice,
                                    product.currency
                                  )}
                                </span>
                              </div>
                            </>
                          )}
                          {shouldShowShipping &&
                            getCartUnitShippingCost(product) > 0 && (
                              <div className="flex justify-between text-sm">
                                <span className="ml-2">Shipping cost:</span>
                                <span>
                                  {formatWithCommas(
                                    line.shippingCost,
                                    product.currency
                                  )}
                                </span>
                              </div>
                            )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex justify-between border-t pt-2 font-semibold">
                    <span>Total:</span>
                    <span>{formatWithCommas(totalCost, "sats")}</span>
                  </div>
                </div>
              </div>

              <button
                onClick={backToCart}
                className="text-shopstr-purple hover:text-shopstr-purple-light dark:text-shopstr-yellow dark:hover:text-shopstr-yellow-light mt-4 underline"
              >
                ← Back to cart
              </button>
            </div>
          </div>

          {/* Divider */}
          <div className="h-px w-full bg-gray-300 lg:h-full lg:w-px dark:bg-gray-600"></div>

          {/* Right Side - Lightning Invoice - maintain consistent width */}
          <div className="w-full p-6 lg:w-1/2">
            <Card className="w-full">
              <CardHeader className="flex justify-center gap-3">
                <span className="text-xl font-bold">Lightning Invoice</span>
              </CardHeader>
              <Divider />
              <CardBody className="flex flex-col items-center">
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
                          Don&apos;t refresh or close the page until the payment
                          has been confirmed!
                        </h3>
                        {remainingMs !== null && (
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
                        <p>Waiting for lightning invoice...</p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center">
                    <h3 className="mt-3 text-center text-lg leading-6 font-medium text-gray-900">
                      Payment confirmed!
                    </h3>
                    <Image
                      alt="Payment Confirmed"
                      className="object-cover"
                      src="../payment-confirmed.gif"
                      width={350}
                    />
                  </div>
                )}
              </CardBody>
            </Card>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-light-bg text-light-text dark:bg-dark-bg dark:text-dark-text flex min-h-screen w-full">
      <div className="mx-auto flex w-full flex-col lg:flex-row">
        {/* Order Summary - Full width on mobile, half on desktop */}
        <div className="w-full bg-gray-50 p-6 lg:w-1/2 dark:bg-gray-800">
          <div className="sticky top-6">
            <h2 className="mb-6 text-2xl font-bold">Order Summary</h2>

            <div className="mb-6 space-y-4">
              {products.map((product) => (
                <div key={product.id} className="flex items-center space-x-4">
                  <Image
                    src={product.images[0]}
                    alt={product.title}
                    className="h-16 w-16 rounded-lg object-cover"
                  />
                  <div className="flex-1">
                    <h3 className="font-medium">{product.title}</h3>
                    {product.selectedSize && (
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        Size: {product.selectedSize}
                      </p>
                    )}
                    {product.selectedVolume && (
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        Volume: {product.selectedVolume}
                      </p>
                    )}
                    {product.selectedWeight && (
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        Weight: {product.selectedWeight}
                      </p>
                    )}
                    {product.selectedBulkOption && (
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        Bundle: {product.selectedBulkOption} units
                      </p>
                    )}
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      Quantity: {quantities[product.id] || 1}
                    </p>
                    {renderP2pkCartBadge(product.pubkey)}
                  </div>
                </div>
              ))}
            </div>

            <div className="border-t pt-4">
              <div className="space-y-3">
                <h4 className="font-semibold text-gray-700 dark:text-gray-300">
                  Cost Breakdown
                </h4>
                <div className="space-y-3">
                  {products.map((product) => {
                    const discount = appliedDiscounts[product.pubkey] || 0;
                    const originalPrice =
                      product.bulkPrice !== undefined
                        ? product.bulkPrice
                        : product.volumePrice !== undefined
                          ? product.volumePrice
                          : product.weightPrice !== undefined
                            ? product.weightPrice
                            : (product.price ?? 0);
                    const line = getCartLineDisplayAmounts({
                      unitPrice: originalPrice,
                      unitShippingCost: getCartUnitShippingCost(product),
                      quantity: quantities[product.id] || 1,
                      discountPercent: discount,
                      currency: product.currency,
                    });

                    // Determine if shipping should be shown for this product
                    const shouldShowShipping =
                      !sellerFreeShippingStatus[product.pubkey]?.qualifies &&
                      formType !== null &&
                      getCartShippingPredicate({
                        formType,
                        hasMixedShippingWithPickup,
                        shippingPickupPreference:
                          shippingPickupPreference ?? undefined,
                      })(shippingTypes[product.id]);

                    return (
                      <div
                        key={product.id}
                        className="space-y-2 border-l-2 border-gray-200 pl-3 dark:border-gray-600"
                      >
                        <div className="text-sm font-medium">
                          {product.title}{" "}
                          {quantities[product.id] &&
                            quantities[product.id]! > 1 &&
                            `(x${quantities[product.id]})`}
                        </div>
                        <div className="flex justify-between text-sm text-gray-500 dark:text-gray-400">
                          <span className="ml-2">Price:</span>
                          <span>
                            {formatWithCommas(
                              toDisplayAmount(originalPrice, product.currency),
                              product.currency
                            )}
                          </span>
                        </div>
                        {quantities[product.id] &&
                          quantities[product.id]! > 1 && (
                            <div className="flex justify-between text-sm">
                              <span className="ml-2">
                                Base cost ({quantities[product.id]}x):
                              </span>
                              <span
                                className={
                                  discount > 0
                                    ? "text-gray-500 line-through"
                                    : ""
                                }
                              >
                                {formatWithCommas(
                                  line.productCost,
                                  product.currency
                                )}
                              </span>
                            </div>
                          )}
                        {discount > 0 && (
                          <>
                            <div className="flex justify-between text-sm text-green-600 dark:text-green-400">
                              <span className="ml-2">
                                {(discountCodes &&
                                  discountCodes[product.pubkey]) ||
                                  "Discount"}{" "}
                                ({discount}%):
                              </span>
                              <span>
                                -
                                {formatWithCommas(
                                  line.savings,
                                  product.currency
                                )}
                              </span>
                            </div>
                            <div className="flex justify-between text-sm font-medium">
                              <span className="ml-2">Discounted price:</span>
                              <span>
                                {formatWithCommas(
                                  line.discountedPrice,
                                  product.currency
                                )}
                              </span>
                            </div>
                          </>
                        )}
                        {shouldShowShipping &&
                          getCartUnitShippingCost(product) > 0 && (
                            <div className="flex justify-between text-sm">
                              <span className="ml-2">Shipping cost:</span>
                              <span>
                                {formatWithCommas(
                                  line.shippingCost,
                                  product.currency
                                )}
                              </span>
                            </div>
                          )}
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-between border-t pt-2 font-semibold">
                  <span>Total:</span>
                  <span>{formatWithCommas(totalCost, "sats")}</span>
                </div>
              </div>
            </div>

            <button
              onClick={backToCart}
              className="text-shopstr-purple hover:text-shopstr-purple-light dark:text-shopstr-yellow dark:hover:text-shopstr-yellow-light mt-4 underline"
            >
              ← Back to cart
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
                {/* Check if we have mixed shipping types or all products are Free/Pickup */}
                {uniqueShippingTypes.length > 1 ? (
                  <>
                    {/* Mixed shipping types - only show combined */}
                    <button
                      onClick={() => handleOrderTypeSelection("combined")}
                      className="w-full rounded-lg border border-gray-300 bg-white p-4 text-left hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600"
                    >
                      <div className="font-medium">Mixed delivery</div>
                      <div className="text-sm text-gray-500 dark:text-gray-400">
                        {hasShippingPickupProducts
                          ? "Products require different delivery methods (includes flexible shipping/pickup options)"
                          : "Products require different delivery methods"}
                      </div>
                    </button>
                  </>
                ) : uniqueShippingTypes.length === 1 &&
                  uniqueShippingTypes[0] === "Free/Pickup" ? (
                  <>
                    {/* All products have Free/Pickup - show shipping and contact options */}
                    <button
                      onClick={() => handleOrderTypeSelection("shipping")}
                      className="w-full rounded-lg border border-gray-300 bg-white p-4 text-left hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600"
                    >
                      <div className="font-medium">Free shipping</div>
                      <div className="text-sm text-gray-500 dark:text-gray-400">
                        Get products shipped to your address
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
                ) : uniqueShippingTypes.includes("Free") ||
                  uniqueShippingTypes.includes("Added Cost") ? (
                  <button
                    onClick={() => handleOrderTypeSelection("shipping")}
                    className="w-full rounded-lg border border-gray-300 bg-white p-4 text-left hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600"
                  >
                    <div className="font-medium">
                      Online order with shipping
                    </div>
                    <div className="text-sm text-gray-500 dark:text-gray-400">
                      Get products shipped to your address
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

          {/* Free/Pickup Preference Selection */}
          {showFreePickupSelection && (
            <>
              <h2 className="mb-6 text-2xl font-bold">
                Shipping/Pickup Products Preference
              </h2>
              <p className="mb-4 text-gray-600 dark:text-gray-400">
                Some products offer both shipping and pickup options. How would
                you like to handle these products?
              </p>
              <div className="mb-6 space-y-4">
                <button
                  onClick={async () => {
                    setShippingPickupPreference("shipping");
                    setShowFreePickupSelection(false);
                    if (
                      !(await applyCurrentProductTotals(
                        getCartShippingPredicate({
                          formType: "combined",
                          hasMixedShippingWithPickup: true,
                          shippingPickupPreference: "shipping",
                        })
                      ))
                    ) {
                      return;
                    }
                  }}
                  className={`w-full rounded-lg border p-4 text-left hover:bg-gray-50 dark:hover:bg-gray-600 ${
                    shippingPickupPreference === "shipping"
                      ? "border-shopstr-purple dark:border-shopstr-yellow bg-purple-50 dark:bg-yellow-50"
                      : "border-gray-300 bg-white dark:border-gray-600 dark:bg-gray-700"
                  }`}
                >
                  <div className="font-medium">Free shipping</div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">
                    Use free shipping for products that offer it
                  </div>
                </button>
                <button
                  onClick={async () => {
                    setShippingPickupPreference("contact");
                    setShowFreePickupSelection(false);
                    if (
                      !(await applyCurrentProductTotals(
                        getCartShippingPredicate({
                          formType: "combined",
                          hasMixedShippingWithPickup: true,
                          shippingPickupPreference: "contact",
                        })
                      ))
                    ) {
                      return;
                    }
                  }}
                  className={`w-full rounded-lg border p-4 text-left hover:bg-gray-50 dark:hover:bg-gray-600 ${
                    shippingPickupPreference === "contact"
                      ? "border-shopstr-purple dark:border-shopstr-yellow bg-purple-50 dark:bg-yellow-50"
                      : "border-gray-300 bg-white dark:border-gray-600 dark:bg-gray-700"
                  }`}
                >
                  <div className="font-medium">Pickup</div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">
                    Arrange pickup for products that offer it
                  </div>
                </button>
              </div>
            </>
          )}

          {/* Contact/Shipping Form */}
          {formType && !showFreePickupSelection && (
            <>
              {formType === "shipping" && (
                <h2 className="mb-6 text-2xl font-bold">
                  Shipping Information
                </h2>
              )}
              {formType === "contact" && (
                <h2 className="mb-6 text-2xl font-bold">Payment Method</h2>
              )}
              {formType === "combined" && (
                <h2 className="mb-6 text-2xl font-bold">
                  Shipping Information
                </h2>
              )}

              {hodlItems && (
                <HodlCartCheckout
                  key={userPubkey}
                  items={hodlItems}
                  onFunded={(id) => removeCartItems([id])}
                  onClose={() => {
                    window.location.assign("/cart");
                  }}
                />
              )}
              <form
                hidden={hodlItems !== null}
                onSubmit={handleFormSubmit((data) => onFormSubmit(data))}
                className="space-y-6"
              >
                {renderContactForm()}

                <div
                  className={`space-y-4 ${
                    formType !== "contact" ? "border-t pt-6" : ""
                  }`}
                >
                  {formType !== "contact" && (
                    <h3 className="mb-4 text-lg font-semibold">
                      Payment Method
                    </h3>
                  )}

                  <Button
                    className={`${SHOPSTRBUTTONCLASSNAMES} w-full ${
                      !isFormValid ? "cursor-not-allowed opacity-50" : ""
                    }`}
                    disabled={!isFormValid}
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

                  {isHodlEscrowFeatureEnabled() && (
                    <Button
                      className={`${SHOPSTRBUTTONCLASSNAMES} w-full`}
                      isDisabled={!isFormValid}
                      onPress={() => {
                        if (!isLoggedIn) {
                          onOpen();
                          return;
                        }
                        handleFormSubmit((data) =>
                          onFormSubmit(data, "hodl")
                        )();
                      }}
                    >
                      Review Lightning Escrow
                    </Button>
                  )}

                  {hasTokensAvailable && (
                    <Button
                      className={`${SHOPSTRBUTTONCLASSNAMES} w-full ${
                        !isFormValid ? "cursor-not-allowed opacity-50" : ""
                      }`}
                      disabled={!isFormValid}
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
                        !isFormValid ? "cursor-not-allowed opacity-50" : ""
                      }`}
                      disabled={!isFormValid || isNwcLoading}
                      isLoading={isNwcLoading}
                      onClick={() => {
                        if (!isLoggedIn) {
                          onOpen();
                          return;
                        }
                        handleFormSubmit((data) => onFormSubmit(data, "nwc"))();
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
          {orderConfirmed && (
            <div className="flex flex-col items-center justify-center">
              <h3 className="mt-3 text-center text-lg leading-6 font-medium text-gray-900">
                Order confirmed!
              </h3>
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

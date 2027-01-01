"use client";

import { invalidShippingEstimate, shippingEta } from "@/utils/shipping-eta";

import { hodlDisplayStatus } from "@/utils/lightning/hodl-fulfillment";
import { updateHodlOrderFulfillment } from "@/utils/lightning/hodl-order-client";

import { useHodlOrders } from "@/utils/hooks/use-hodl-orders";
import { useEffect, useState, useContext, useMemo, useRef } from "react";
import { useForm, Controller } from "react-hook-form";
import { nip19 } from "nostr-tools";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Input,
  Button,
} from "@heroui/react";
import {
  ArrowDownTrayIcon,
  MagnifyingGlassIcon,
} from "@heroicons/react/24/outline";
import {
  buildOrdersCsv,
  filterDashboardOrders,
  getOrderStatusCounts,
  ORDER_STATUS_FILTER_OPTIONS,
  type OrderStatusFilter,
} from "@/utils/orders/order-dashboard-helpers";
import {
  ChatsContext,
  ProductContext,
  ReviewsContext,
} from "../../utils/context/context";
import type { NostrEvent, NostrMessageEvent } from "../../utils/types/types";
import ShopstrSpinner from "../utility-components/shopstr-spinner";
import { ProfileWithDropdown } from "@/components/utility-components/profile/profile-dropdown";
import ClaimButton from "@/components/utility-components/claim-button";
import HodlOrderActions from "@/components/hodl/hodl-order-actions";
import DisplayProductModal from "@/components/display-product-modal";
import AddressChangeModal from "@/components/utility-components/address-change-modal";
import { getStoredBuyerP2pkEscrowRecords } from "@/utils/cashu/p2pk-escrow-records";
import {
  buildProductAddress,
  getProductDTag,
  PRODUCT_KIND,
} from "@/utils/db/product-deletions";
import { selectPreferredReplaceableEvent } from "@/utils/nostr/replaceable-events";
import parseTags, {
  ProductData,
} from "@/utils/parsers/product-parser-functions";
import {
  ADDRESS_CHANGE_SUBJECT,
  buildOrderGroupingKey,
  getOrderConsolidationKey,
  getOrderStatusLookupKeys,
  isCheckoutOrderSubject,
  parseOrderItemQuantity,
  readAddressChange,
  readCustomerInfo,
  readReturnRequest,
  registerTaggedOrderGroupingKey,
  resolveExplicitPaymentMethod,
  RETURN_REQUEST_LABELS,
  RETURN_REQUEST_SUBJECT,
  type OrderAddressChange,
  type OrderReturnRequest,
  type ReturnRequestType,
} from "@/utils/messages/order-message-utils";
import { generateKeys } from "@/utils/nostr/key-utilities";
import {
  constructGiftWrappedEvent,
  constructMessageSeal,
  constructMessageGiftWrap,
  createGiftWrapEvent,
  sendGiftWrappedMessageEvent,
} from "@/utils/nostr/gift-wrap";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { deleteEvent } from "@/utils/nostr/nostr-helper-functions";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import { getOwnReviewScore } from "@/utils/parsers/product-reviews";
import ReviewStars from "@/components/utility-components/review-stars";
import ReviewFormModal from "./review-form-modal";
import SellerPayouts from "./seller-payouts";
import { linkedSellerCashuToken } from "@/utils/orders/seller-cashu-claims";
import { createNip98AuthorizationHeader } from "@/utils/nostr/nip98-auth";
import {
  MAX_ORDER_ID_LENGTH,
  MAX_ORDER_IDS_PER_REQUEST,
} from "@/utils/orders/order-id-list";
import {
  fetchOrderParticipants,
  type TrustedOrderParticipants,
} from "@/utils/db/order-participants-client";
import {
  canActorSetOrderStatus,
  getOrderStatusPriority,
  getTrustedOrderStatus,
} from "@/utils/orders/order-status-rules";
import {
  getHodlSellerPayout,
  isCheckoutFeeChange,
  mergeReportedPayouts,
  type SellerPayout,
} from "@/utils/orders/seller-payouts";
import { getSatoshiValue } from "@getalby/lightning-tools";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
} from "chart.js";
import { Line } from "react-chartjs-2";

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend
);

// Alby returns whole sats; quote more than one fiat unit before normalizing.
const FIAT_RATE_QUOTE_AMOUNT = 1_000_000;

interface OrderData {
  orderId: string;
  orderTag?: string;
  orderGroupKey: string;
  statusLookupKeys: string[];
  buyerPubkey: string;
  productAddress: string;
  amount: number;
  // False when `amount` is only the listing's current price.
  hasReportedAmount?: boolean;
  hasSellerPayout?: boolean;
  sellerPayout?: SellerPayout;
  sellerCashuPaymentToken?: string;
  // Used to identify the latest message for status updates.
  timestamp: number;
  orderCreatedAt: number;
  status: string;
  // Whether `status` came from a message whose sender may set it for the
  // order's trusted participants. Only trusted statuses are persisted.
  statusTrusted: boolean;
  messageEvent?: NostrMessageEvent;
  address?: string;
  customerInfo?: string;
  pickupLocation?: string;
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number;
  paymentToken?: string;
  hodlPaymentHash?: string;
  tracking?: string;
  carrier?: string;
  eta?: string;
  paymentMethod?: string;
  productTitle?: string;
  quantity?: number;
  paymentTag?: string;
  paymentProof?: string;
  subject?: string;
  hasP2pkEscrowRecord?: boolean;
  reviewRating?: number;
  isSale?: boolean;
  currency?: string;
  donationAmount?: number;
  donationPercentage?: number;
  sellerPubkey?: string;
  isSubscription?: boolean;
  subscriptionFrequency?: string;
  subscriptionId?: string;
  hasVerifiedParticipants?: boolean;
  returnRequest?: OrderReturnRequest;
  addressChange?: OrderAddressChange;
}

const OrdersDashboard = ({
  sellerOnly = false,
  buyerOnly = false,
}: {
  sellerOnly?: boolean;
  buyerOnly?: boolean;
}) => {
  const [showPayouts, setShowPayouts] = useState(false);
  const chatsContext = useContext(ChatsContext);
  const { productEvents, removeDeletedProductEvent } =
    useContext(ProductContext);
  const listingsByAddress = useMemo(() => {
    const listings = new Map<string, NostrEvent>();
    for (const event of productEvents ?? []) {
      if (event.kind !== PRODUCT_KIND) continue;
      const identifier = getProductDTag(event);
      if (!identifier) continue;
      const address = buildProductAddress(event.pubkey, identifier);
      const current = listings.get(address);
      listings.set(
        address,
        current ? selectPreferredReplaceableEvent(event, current) : event
      );
    }
    return listings;
  }, [productEvents]);
  const [orders, setOrders] = useState<OrderData[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [totalOrders, setTotalOrders] = useState(0);
  const [cachedStatuses, setCachedStatuses] = useState<Record<string, string>>(
    {}
  );
  const [trustedParticipants, setTrustedParticipants] = useState<
    Record<string, TrustedOrderParticipants>
  >({});
  const [selectedProduct, setSelectedProduct] = useState<ProductData | null>(
    null
  );
  const [showProductModal, setShowProductModal] = useState(false);

  const [showShippingModal, setShowShippingModal] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<OrderData | null>(null);
  const [isSendingShipping, setIsSendingShipping] = useState(false);
  const [fulfillmentError, setFulfillmentError] = useState("");

  const randomNpubForSenderRef = useRef<string>("");
  const randomNsecForSenderRef = useRef<string>("");
  const randomNpubForReceiverRef = useRef<string>("");
  const randomNsecForReceiverRef = useRef<string>("");
  const failedStatusPersistKeysRef = useRef<Set<string>>(new Set());

  const [showReviewModal, setShowReviewModal] = useState(false);

  const [displayCurrency, setDisplayCurrency] = useState<"sats" | "USD">(
    "sats"
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<OrderStatusFilter>("all");
  // null means rates are still loading; an empty map means no quote succeeded.
  const [currencyRates, setCurrencyRates] = useState<Record<
    string,
    number
  > | null>(null);

  const [showAddressChangeModal, setShowAddressChangeModal] = useState(false);
  const [addressChangeOrder, setAddressChangeOrder] =
    useState<OrderData | null>(null);
  const [isSendingAddressChange, setIsSendingAddressChange] = useState(false);

  const [showReturnRequestModal, setShowReturnRequestModal] = useState(false);
  const [returnRequestOrder, setReturnRequestOrder] =
    useState<OrderData | null>(null);
  const [returnRequestType, setReturnRequestType] =
    useState<ReturnRequestType>("return");
  const [returnRequestMessage, setReturnRequestMessage] = useState("");
  const [returnRequestError, setReturnRequestError] = useState("");
  const [isSendingReturnRequest, setIsSendingReturnRequest] = useState(false);
  const [returnRequestSentToSeller, setReturnRequestSentToSeller] =
    useState(false);
  const returnRequestDeliveryRef = useRef<{
    rumor: NostrMessageEvent;
    sellerWrap: NostrEvent;
    buyerWrap: NostrEvent;
  } | null>(null);

  const {
    signer,
    pubkey: userPubkey,
    npub: userNPub,
  } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);
  const {
    orders: savedHodlOrders,
    error: hodlOrdersError,
    isLoading: hodlOrdersLoading,
  } = useHodlOrders(signer, userPubkey);
  const reviewsContext = useContext(ReviewsContext);

  const {
    handleSubmit: handleShippingSubmit,
    control: shippingControl,
    reset: shippingReset,
  } = useForm({
    defaultValues: {
      "Delivery Time": "",
      "Shipping Carrier": "",
      "Tracking Number": "",
    },
  });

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

  useEffect(() => {
    const fetchCurrencyRates = async () => {
      const currenciesToFetch = [
        "USD",
        "EUR",
        "GBP",
        "CAD",
        "AUD",
        "JPY",
        "CNY",
        "INR",
        "CHF",
        "MXN",
        "BRL",
        "KRW",
        "SGD",
        "HKD",
        "NOK",
        "SEK",
        "DKK",
        "NZD",
        "ZAR",
        "RUB",
        "PLN",
        "THB",
        "PHP",
        "IDR",
        "MYR",
        "CZK",
        "ILS",
        "CLP",
        "ARS",
        "COP",
        "PEN",
        "VND",
      ];

      const ratePromises = currenciesToFetch.map(async (currency) => {
        try {
          const sats = await getSatoshiValue({
            amount: FIAT_RATE_QUOTE_AMOUNT,
            currency,
          });
          return {
            currency: currency.toLowerCase(),
            rate: sats / FIAT_RATE_QUOTE_AMOUNT,
          };
        } catch (err) {
          // The third-party rate API 404s for some less-common currencies.
          // Use console.warn (not console.error) so the Next.js dev
          // overlay doesn't treat this benign, already-handled fallback
          // as a Runtime Error popup.
          console.warn(`Failed to fetch rate for ${currency}:`, err);
          return { currency: currency.toLowerCase(), rate: 0 };
        }
      });

      const results = await Promise.all(ratePromises);
      const rates: Record<string, number> = {};
      for (const { currency, rate } of results) {
        if (Number.isFinite(rate) && rate > 0) {
          rates[currency] = rate;
        }
      }

      setCurrencyRates(rates);
    };
    fetchCurrencyRates();
  }, []);

  useEffect(() => {
    if (!chatsContext || chatsContext.isLoading) return;
    chatsContext.markAllMessagesAsRead();
  }, [chatsContext?.isLoading]);

  useEffect(() => {
    async function loadCachedStatuses() {
      if (!chatsContext || chatsContext.isLoading) return;

      const orderIdSet = new Set<string>();
      for (const entry of chatsContext?.chatsMap ?? []) {
        const chat = entry[1] as NostrMessageEvent[];
        for (const messageEvent of chat) {
          const tagsMap = new Map(
            messageEvent.tags
              .filter((tag): tag is [string, string] => tag.length >= 2)
              .map(([key, value]) => [key, value])
          );
          const subject = tagsMap.get("subject") || "";
          if (
            subject === "order-receipt" ||
            subject === "payment-confirmation" ||
            subject === "shipping-info" ||
            subject === "order-completed"
          ) {
            const orderStatusKeys = getOrderStatusLookupKeys(messageEvent);
            for (const statusKey of orderStatusKeys) {
              orderIdSet.add(statusKey);
            }
          }
        }
      }

      // Statuses are saved under order and message ids only. The lookup keys
      // also include a local grouping key, whose NUL separator the database
      // rejects, and one rejected id fails the whole request.
      const orderIds = Array.from(orderIdSet).filter(
        (id) => !id.includes("\0") && id.length <= MAX_ORDER_ID_LENGTH
      );

      if (orderIds.length > 0 && signer) {
        const url = `${window.location.origin}/api/db/get-order-statuses`;
        const loaded: Record<string, string> = {};

        for (let i = 0; i < orderIds.length; i += MAX_ORDER_IDS_PER_REQUEST) {
          try {
            const body = JSON.stringify({
              orderIds: orderIds.slice(i, i + MAX_ORDER_IDS_PER_REQUEST),
            });
            const authHeader = await createNip98AuthorizationHeader(
              signer,
              url,
              "POST",
              body
            );
            const response = await fetch("/api/db/get-order-statuses", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: authHeader,
              },
              body,
            });
            if (response.ok) {
              const data = await response.json();
              Object.assign(loaded, data.statuses);
            }
          } catch (err) {
            console.error("Failed to load cached statuses:", err);
          }
        }

        if (Object.keys(loaded).length > 0) {
          setCachedStatuses((previous) => ({ ...previous, ...loaded }));
        }
      }
    }

    loadCachedStatuses();
  }, [chatsContext?.isLoading, chatsContext?.chatsMap, signer]);

  useEffect(() => {
    async function loadTrustedParticipants() {
      if (!chatsContext || chatsContext.isLoading || !signer) return;

      const orderTags = new Set<string>();
      for (const entry of chatsContext.chatsMap) {
        const chat = entry[1] as NostrMessageEvent[];
        for (const messageEvent of chat) {
          if (
            messageEvent.tags.some(
              ([key, value]) =>
                key === "subject" &&
                (value === RETURN_REQUEST_SUBJECT ||
                  value === ADDRESS_CHANGE_SUBJECT)
            )
          ) {
            continue;
          }
          const orderTag = messageEvent.tags.find(
            (tag) => tag[0] === "order"
          )?.[1];
          if (orderTag) orderTags.add(orderTag);
        }
      }

      if (orderTags.size > 0) {
        setTrustedParticipants(
          await fetchOrderParticipants(signer, Array.from(orderTags))
        );
      }
    }

    loadTrustedParticipants();
  }, [chatsContext?.isLoading, chatsContext?.chatsMap, signer]);

  useEffect(() => {
    async function loadOrders() {
      if (
        (!chatsContext || chatsContext.isLoading) &&
        savedHodlOrders.length === 0
      )
        return;

      const ordersList: OrderData[] = [];

      for (const entry of chatsContext?.chatsMap ?? []) {
        const chat = entry[1] as NostrMessageEvent[];

        for (const messageEvent of chat) {
          const tagsMap = new Map(
            messageEvent.tags
              .filter((tag): tag is [string, string] => tag.length === 2)
              .map(([k, v]) => [k, v])
          );

          const subject = tagsMap.get("subject");

          if (
            subject === "order-payment" ||
            subject === "order-info" ||
            subject === "payment-change" ||
            subject === "order-receipt" ||
            subject === "shipping-info" ||
            subject === "order-completed" ||
            subject === "zapsnag-order"
          ) {
            const orderTag = tagsMap.get("order") || "";
            const orderGroupKey = buildOrderGroupingKey(messageEvent);
            const statusLookupKeys = getOrderStatusLookupKeys(messageEvent);
            const orderId = orderTag || messageEvent.id;
            const itemTag = messageEvent.tags.find((tag) => tag[0] === "item");
            const productAddress =
              tagsMap.get("a") || (itemTag ? itemTag[1] : "") || "";
            const quantity = parseOrderItemQuantity(itemTag);
            const amountTag = tagsMap.get("amount") ?? "";
            // Status, buyer and seller come from the server's trusted
            // participant record, never from tags the sender wrote. Without
            // one, the message is shown but does not change the status.
            const participants = orderTag
              ? trustedParticipants[orderTag]
              : undefined;
            const trustedStatus = getTrustedOrderStatus(
              messageEvent.pubkey,
              tagsMap.get("status") || "pending",
              participants
            );
            const status = trustedStatus ?? "pending";
            const buyerPubkey =
              participants?.buyerPubkey ?? (tagsMap.get("b") || "");
            const address = tagsMap.get("address");
            const pickupLocation = tagsMap.get("pickup");
            const selectedSize = tagsMap.get("size");
            const selectedVolume = tagsMap.get("volume");
            const selectedWeight = tagsMap.get("weight");
            const subscriptionTagArray = messageEvent.tags.find(
              (tag: string[]) => tag[0] === "subscription"
            );
            const isSubscription =
              subscriptionTagArray &&
              (subscriptionTagArray[1] === "yes" ||
                subscriptionTagArray[1] === "true");
            const subscriptionFrequency =
              subscriptionTagArray && subscriptionTagArray[2]
                ? subscriptionTagArray[2]
                : undefined;
            const subscriptionId =
              subscriptionTagArray && subscriptionTagArray[3]
                ? subscriptionTagArray[3]
                : undefined;
            const bulkTag = messageEvent.tags.find((tag) => tag[0] === "bulk");
            const selectedBulkOption =
              bulkTag && bulkTag[1] ? parseInt(bulkTag[1]) : undefined;

            const donationTagArray = messageEvent.tags.find(
              (tag) => tag[0] === "donation_amount"
            );
            const donationAmount =
              donationTagArray && donationTagArray[1]
                ? parseFloat(donationTagArray[1])
                : undefined;
            const donationPercentage =
              donationTagArray && donationTagArray[2]
                ? parseFloat(donationTagArray[2])
                : undefined;

            const paymentTagArray = messageEvent.tags.find(
              (tag) => tag[0] === "payment"
            );
            const paymentType =
              paymentTagArray && paymentTagArray[1] ? paymentTagArray[1] : "";
            const paymentReference =
              paymentTagArray && paymentTagArray[2] ? paymentTagArray[2] : "";
            const paymentProofValue =
              paymentTagArray && paymentTagArray[3] ? paymentTagArray[3] : "";

            let paymentToken: string | undefined;
            if (paymentType === "ecash") {
              paymentToken = paymentProofValue || paymentReference;
            }
            // Hold-invoice escrow carries no token — the sats sit in the
            // invoice. The payment hash is the whole handle on the order, and
            // it reaches both parties on this tag.
            let hodlPaymentHash: string | undefined;
            if (
              paymentType === "hodl" &&
              /^[0-9a-f]{64}$/i.test(paymentReference)
            ) {
              hodlPaymentHash = paymentReference.toLowerCase();
            }
            const paymentTag = paymentType || "";
            const paymentProof = paymentProofValue;

            let productTitle = "Unknown Product";
            let isSale = false;
            let productCurrency = "sats";
            let productPrice = 0;
            const addressParts = productAddress.split(":");
            const merchantPubkey =
              participants?.sellerPubkey ??
              (addressParts.length >= 2 ? addressParts[1] : null);
            if (merchantPubkey && merchantPubkey === userPubkey) {
              isSale = true;
            }
            const productEvent = listingsByAddress.get(productAddress);
            if (productEvent) {
              const productData = parseTags(productEvent);
              productTitle = productData?.title || "Unknown Product";
              productCurrency = productData?.currency || "sats";
              productPrice = productData?.price || 0;
            }
            // Seller payment messages carry sats. Other order messages can
            // carry an amount in the listing's currency.
            const isSellerPayment =
              isSale &&
              subject === "order-payment" &&
              (paymentType === "ecash" || paymentType === "lightning") &&
              Boolean(paymentReference) &&
              messageEvent.tags.find((tag) => tag[0] === "p")?.[1] ===
                merchantPubkey;
            const amount = isSellerPayment
              ? Number(amountTag)
              : parseFloat(amountTag);
            // Lightning checkout also sends a claimable Cashu fee refund
            // under the same order id. It is not a second seller payout.
            const isFeeChange =
              subject === "order-payment" &&
              paymentType === "ecash" &&
              isCheckoutFeeChange(messageEvent.content);
            const hasSellerPayout =
              isSellerPayment &&
              !isFeeChange &&
              /^[0-9]+$/.test(amountTag) &&
              Number.isSafeInteger(amount) &&
              amount > 0;
            const hasAmount = isSellerPayment
              ? hasSellerPayout
              : Number.isFinite(amount) && amount > 0;
            // Cart receipts have no payment tag and, like Lightning and escrow
            // ones, carry sats. Single-item receipts carry the listing's
            // currency.
            const isSatsReceipt =
              subject === "order-receipt" &&
              ["", "lightning", "hodl"].includes(paymentType);
            const isSatsAmount =
              hasSellerPayout || (hasAmount && isSatsReceipt);

            const paymentMethod = resolveExplicitPaymentMethod(
              isFeeChange ? undefined : paymentType
            );
            // Checkout uses a one-off sender. Match its buyer tag to link
            // payment messages, never for status changes or confirmation.
            const reportedBuyer = tagsMap.get("b") ?? messageEvent.pubkey;
            const matchesBuyer =
              !participants || participants.buyerPubkey === reportedBuyer;
            const sellerPayout: SellerPayout | undefined =
              hasSellerPayout && matchesBuyer
                ? {
                    status: "reported",
                    amountSats: amount,
                    method: paymentType === "ecash" ? "Cashu" : "Lightning",
                  }
                : undefined;

            ordersList.push({
              orderId,
              orderCreatedAt: messageEvent.created_at,
              orderTag: orderTag || undefined,
              orderGroupKey,
              statusLookupKeys,
              buyerPubkey,
              productAddress,
              amount: hasAmount ? amount : productPrice * (quantity ?? 1),
              hasReportedAmount: hasAmount,
              hasSellerPayout,
              sellerPayout,
              sellerCashuPaymentToken:
                isSale && matchesBuyer
                  ? linkedSellerCashuToken(
                      messageEvent,
                      userPubkey ?? undefined
                    )
                  : undefined,
              timestamp: messageEvent.created_at,
              status,
              statusTrusted: trustedStatus !== null,
              hasVerifiedParticipants: participants !== undefined,
              messageEvent,
              address,
              customerInfo: readCustomerInfo(messageEvent),
              pickupLocation,
              selectedSize,
              selectedVolume,
              selectedWeight,
              selectedBulkOption,
              paymentToken,
              hodlPaymentHash,
              paymentMethod,
              productTitle,
              quantity: isCheckoutOrderSubject(subject) ? quantity : undefined,
              paymentTag,
              paymentProof,
              subject,
              isSale,
              currency: isSatsAmount ? "sats" : productCurrency,
              donationAmount,
              donationPercentage,
              sellerPubkey: merchantPubkey || undefined,
              isSubscription: !!isSubscription,
              subscriptionFrequency,
              subscriptionId,
            });
          }
        }
      }

      const consolidatedOrdersMap = new Map<string, OrderData>();
      const taggedOrderGroupKeys = new Map<string, string | null>();

      const getCachedStatusForOrder = (order: OrderData) => {
        for (const lookupKey of order.statusLookupKeys) {
          const cachedStatus = cachedStatuses[lookupKey];
          if (cachedStatus) {
            return cachedStatus;
          }
        }

        return undefined;
      };

      for (const order of ordersList) {
        const consolidationKey = getOrderConsolidationKey(
          order,
          taggedOrderGroupKeys
        );
        const existing = consolidatedOrdersMap.get(consolidationKey);

        if (!existing) {
          const cachedStatus = getCachedStatusForOrder(order);
          const cachedPriority = getOrderStatusPriority(cachedStatus);
          const orderPriority = getOrderStatusPriority(order.status);
          consolidatedOrdersMap.set(consolidationKey, {
            ...order,
            orderId: order.orderTag || order.orderId,
            status:
              cachedPriority > orderPriority && cachedStatus
                ? cachedStatus
                : order.status,
          });
          registerTaggedOrderGroupingKey(
            order,
            taggedOrderGroupKeys,
            consolidationKey
          );
        } else {
          const existingPriority = getOrderStatusPriority(existing.status);
          const newPriority = getOrderStatusPriority(order.status);
          const cachedStatus = getCachedStatusForOrder(order);
          const cachedPriority = getOrderStatusPriority(cachedStatus);

          const newWins = newPriority > existingPriority;
          let finalStatus = newWins ? order.status : existing.status;
          const finalStatusTrusted = newWins
            ? order.statusTrusted
            : existing.statusTrusted;
          if (
            cachedStatus &&
            cachedPriority > getOrderStatusPriority(finalStatus)
          ) {
            finalStatus = cachedStatus;
          }

          const mergedStatusLookupKeys = Array.from(
            new Set([...existing.statusLookupKeys, ...order.statusLookupKeys])
          );
          const amountSource =
            order.hasSellerPayout ||
            (!existing.hasSellerPayout &&
              order.amount > 0 &&
              (order.hasReportedAmount || !existing.hasReportedAmount))
              ? order
              : existing;

          consolidatedOrdersMap.set(consolidationKey, {
            ...existing,
            orderTag: existing.orderTag || order.orderTag,
            orderId: existing.orderTag || order.orderTag || existing.orderId,
            statusLookupKeys: mergedStatusLookupKeys,
            status: finalStatus,
            statusTrusted: finalStatusTrusted,
            address: order.address || existing.address,
            customerInfo: order.customerInfo || existing.customerInfo,
            pickupLocation: order.pickupLocation || existing.pickupLocation,
            selectedSize: order.selectedSize || existing.selectedSize,
            selectedVolume: order.selectedVolume || existing.selectedVolume,
            selectedWeight: order.selectedWeight || existing.selectedWeight,
            selectedBulkOption:
              order.selectedBulkOption || existing.selectedBulkOption,
            paymentToken: order.paymentToken || existing.paymentToken,
            sellerCashuPaymentToken:
              order.sellerCashuPaymentToken || existing.sellerCashuPaymentToken,
            hodlPaymentHash: order.hodlPaymentHash || existing.hodlPaymentHash,
            paymentMethod:
              order.paymentMethod !== "Not specified"
                ? order.paymentMethod
                : existing.paymentMethod,
            productTitle:
              order.productTitle !== "Unknown Product"
                ? order.productTitle
                : existing.productTitle,
            productAddress: order.productAddress || existing.productAddress,
            // Older checkout copies could default to one for a multi-unit order.
            quantity: Math.max(order.quantity ?? 1, existing.quantity ?? 1),
            amount: amountSource.amount,
            currency: amountSource.currency,
            hasReportedAmount: amountSource.hasReportedAmount,
            hasSellerPayout: amountSource.hasSellerPayout,
            sellerPayout: mergeReportedPayouts(
              existing.sellerPayout,
              order.sellerPayout
            ),
            timestamp: Math.max(order.timestamp, existing.timestamp),
            subject:
              order.subject === "order-receipt"
                ? order.subject
                : existing.subject === "order-receipt"
                  ? existing.subject
                  : order.subject,
            messageEvent:
              order.timestamp > existing.timestamp
                ? order.messageEvent
                : existing.messageEvent,
            orderCreatedAt: Math.min(
              order.orderCreatedAt,
              existing.orderCreatedAt
            ),
            isSale: order.isSale ?? existing.isSale,
            donationAmount: order.donationAmount ?? existing.donationAmount,
            donationPercentage:
              order.donationPercentage ?? existing.donationPercentage,
            isSubscription: order.isSubscription || existing.isSubscription,
            subscriptionFrequency:
              order.subscriptionFrequency || existing.subscriptionFrequency,
            subscriptionId: order.subscriptionId || existing.subscriptionId,
          });
          registerTaggedOrderGroupingKey(
            order,
            taggedOrderGroupKeys,
            consolidationKey
          );
        }
      }

      // Bind HODL display data to the snapshot that was priced and saved before payment.
      // A relay message alone cannot prove an invoice belongs to the claimed product.
      const savedHashes = new Set(
        savedHodlOrders.map((order) => order.paymentHash)
      );
      const consolidatedOrders = Array.from(
        consolidatedOrdersMap.values()
      ).filter(
        (order) =>
          !savedHashes.has(order.orderId) &&
          (!order.hodlPaymentHash || !savedHashes.has(order.hodlPaymentHash))
      );
      for (const saved of savedHodlOrders) {
        const details = saved.details;
        consolidatedOrders.push({
          orderId: saved.paymentHash,
          orderTag: saved.paymentHash,
          orderGroupKey: saved.paymentHash,
          statusLookupKeys: [saved.paymentHash],
          buyerPubkey: saved.buyerPubkey,
          sellerPubkey: saved.sellerPubkey,
          productAddress: details?.productAddress ?? "",
          productTitle: details?.productTitle ?? "Lightning escrow order",
          amount: saved.amountSats,
          sellerPayout: getHodlSellerPayout(saved),
          quantity: details?.quantity ?? 1,
          currency: "sats",
          timestamp: saved.createdAt,
          orderCreatedAt: saved.createdAt,
          status: hodlDisplayStatus(saved.status, saved.fulfillmentStatus),
          // HODL status comes from the server-side escrow record, not a
          // relay message, so it is never re-persisted from this dashboard.
          statusTrusted: false,
          hasVerifiedParticipants: true,
          tracking: saved.fulfillmentUpdates?.tracking,
          carrier: saved.fulfillmentUpdates?.carrier,
          eta: saved.fulfillmentUpdates?.eta,
          hodlPaymentHash: saved.paymentHash,
          paymentMethod: "hodl",
          isSale: saved.sellerPubkey === userPubkey,
          selectedSize: details?.selectedSize,
          selectedVolume: details?.selectedVolume,
          selectedWeight: details?.selectedWeight,
          selectedBulkOption: details?.selectedBulkOption,
          address: [
            saved.fulfillmentUpdates?.address ?? details?.fulfillment?.address,
            details?.fulfillment?.contact,
            details?.fulfillment?.additionalInfo,
          ]
            .filter(Boolean)
            .join("\n"),
          pickupLocation: details?.fulfillment?.pickupLocation,
        });
      }
      const localEscrowRecords = await getStoredBuyerP2pkEscrowRecords(signer);
      for (const escrowRecord of localEscrowRecords) {
        const order = consolidatedOrders.find(
          (item) => item.orderId === escrowRecord.orderId
        );
        if (order) {
          order.hasP2pkEscrowRecord = true;
          if (!order.paymentToken) {
            order.paymentToken = escrowRecord.token;
            order.paymentMethod = order.paymentMethod || "ecash";
          }
        }
      }
      consolidatedOrders.sort((a, b) => b.orderCreatedAt - a.orderCreatedAt);

      const ordersById = new Map(
        consolidatedOrders.map((order) => [order.orderId, order])
      );
      for (const entry of chatsContext?.chatsMap ?? []) {
        const chat = entry[1] as NostrMessageEvent[];
        for (const messageEvent of chat) {
          const returnRequest = readReturnRequest(messageEvent);
          const addressChange = readAddressChange(messageEvent);
          const request = returnRequest ?? addressChange;
          if (!request) continue;
          const order = ordersById.get(request.orderId);
          // Check the sender against the server's record of the order.
          const savedEscrow = savedHodlOrders.find(
            (saved) => saved.paymentHash === request.orderId
          );
          const participants =
            savedEscrow ?? trustedParticipants[request.orderId];
          if (
            !order ||
            !participants ||
            request.event.pubkey !== participants.buyerPubkey ||
            request.sellerPubkey !== participants.sellerPubkey
          ) {
            continue;
          }
          const current = (
            returnRequest ? order.returnRequest : order.addressChange
          )?.event;
          if (
            !current ||
            request.event.created_at > current.created_at ||
            (request.event.created_at === current.created_at &&
              request.event.id < current.id)
          ) {
            if (returnRequest) {
              order.returnRequest = returnRequest;
            } else if (addressChange && !savedEscrow) {
              // Escrow orders keep their address in the server record.
              order.addressChange = addressChange;
              order.address = addressChange.address;
            }
          }
        }
      }

      const finalOrders = sellerOnly
        ? consolidatedOrders.filter((o) => o.isSale)
        : buyerOnly
          ? consolidatedOrders.filter((o) => !o.isSale)
          : consolidatedOrders;

      setOrders(finalOrders);
      setTotalOrders(finalOrders.length);
      setIsLoading(false);

      for (const order of consolidatedOrders) {
        // Persist only statuses from authorized senders, and only ones this
        // user may set themselves (the server would reject the rest).
        const orderParticipants = order.orderTag
          ? trustedParticipants[order.orderTag]
          : undefined;
        if (
          order.status &&
          order.orderId &&
          signer &&
          userPubkey &&
          order.statusTrusted &&
          orderParticipants &&
          canActorSetOrderStatus(userPubkey, orderParticipants, order.status) &&
          order.messageEvent &&
          !order.hodlPaymentHash
        ) {
          const statusPersistKey = `${order.orderId}:${
            order.messageEvent?.id ?? ""
          }:${order.status}`;
          if (failedStatusPersistKeysRef.current.has(statusPersistKey)) {
            continue;
          }
          if (order.subject === "order-receipt" && order.hasP2pkEscrowRecord) {
            continue;
          }
          const currentPriority = getOrderStatusPriority(order.status);
          const cachedStatusValue = order.statusLookupKeys
            .map((lookupKey) => cachedStatuses[lookupKey])
            .find((status): status is string => Boolean(status));
          const cachedPriority = getOrderStatusPriority(cachedStatusValue);
          if (currentPriority > cachedPriority) {
            const body = JSON.stringify({
              orderId: order.orderId,
              status: order.status,
              messageId:
                order.messageEvent?.wrappedEventId || order.messageEvent?.id,
            });
            createNip98AuthorizationHeader(
              signer!,
              `${window.location.origin}/api/db/update-order-status`,
              "POST",
              body
            )
              .then((authHeader) =>
                fetch("/api/db/update-order-status", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    Authorization: authHeader,
                  },
                  body,
                }).then((response) => {
                  // 409: the server already holds a later status; don't retry.
                  if (response.status === 404 || response.status === 409) {
                    failedStatusPersistKeysRef.current.add(statusPersistKey);
                  } else if (!response.ok) {
                    console.error("Failed to save order status");
                  }
                })
              )
              .catch((err) =>
                console.error("Failed to save order status:", err)
              );
          }
        }
      }
    }

    loadOrders();
  }, [
    chatsContext,
    listingsByAddress,
    cachedStatuses,
    trustedParticipants,
    signer,
    savedHodlOrders,
    userPubkey,
    sellerOnly,
    buyerOnly,
  ]);

  const filteredOrders = useMemo(
    () =>
      filterDashboardOrders(orders, {
        query: searchQuery,
        status: statusFilter,
      }),
    [orders, searchQuery, statusFilter]
  );

  const statusCounts = useMemo(() => getOrderStatusCounts(orders), [orders]);
  const hasActiveFilters = searchQuery.trim() !== "" || statusFilter !== "all";

  const handleClearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
  };

  const handleExportCsv = () => {
    if (filteredOrders.length === 0) return;
    const csv = buildOrdersCsv(filteredOrders, {
      includeTypeColumn: !sellerOnly,
    });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const dateStamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.setAttribute("download", `shopstr-orders-${dateStamp}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const isSats = (currency: string) =>
    currency === "sats" || currency === "sat" || currency === "satoshi";

  const getConvertedAmount = (amount: number, currency: string): number => {
    const curr = currency.toLowerCase();
    if (amount === 0 || (displayCurrency === "sats" && isSats(curr)))
      return amount;
    if (displayCurrency === "USD" && curr === "usd") return amount;

    let sats: number;
    if (isSats(curr)) {
      sats = amount;
    } else if (curr === "btc") {
      sats = amount * 100_000_000;
    } else {
      const rate = currencyRates?.[curr];
      if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0)
        return Number.NaN;
      sats = amount * rate;
    }

    if (displayCurrency === "sats") return Math.round(sats);

    const usdRate = currencyRates?.usd;
    return typeof usdRate === "number" &&
      Number.isFinite(usdRate) &&
      usdRate > 0
      ? sats / usdRate
      : Number.NaN;
  };

  const formatDisplayAmount = (amount: number): string =>
    displayCurrency === "sats"
      ? `${amount.toLocaleString()} sats`
      : `$${amount.toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;

  const formatOrderAmount = (amount: number, currency: string): string => {
    const converted = getConvertedAmount(amount, currency);
    if (Number.isFinite(converted)) return formatDisplayAmount(converted);
    const nativeCurrency = isSats(currency.toLowerCase())
      ? "sats"
      : currency.toUpperCase();
    return `${amount.toLocaleString()} ${nativeCurrency}`;
  };

  // An unavailable conversion propagates through the total. Never label
  // a mix of native amounts as a value in the selected currency.
  const displayedGMV = orders.reduce(
    (sum, order) =>
      sum + getConvertedAmount(order.amount, order.currency || "sats"),
    0
  );
  const canShowTotals = Number.isFinite(displayedGMV);
  const displayedAverage = orders.length ? displayedGMV / orders.length : 0;

  const getChartData = () => {
    const valueByDate = new Map<number, number>();

    orders.forEach((order) => {
      const date = new Date(order.orderCreatedAt * 1000);
      const day = date.setHours(0, 0, 0, 0);
      const convertedAmount = getConvertedAmount(
        order.amount,
        order.currency || "sats"
      );
      valueByDate.set(day, (valueByDate.get(day) ?? 0) + convertedAmount);
    });

    const sortedDates = [...valueByDate.keys()].sort((a, b) => a - b);

    return {
      labels: sortedDates.map((day) => new Date(day).toLocaleDateString()),
      datasets: [
        {
          label: displayCurrency === "sats" ? "Satoshi Value" : "USD Value",
          data: sortedDates.map((day) => valueByDate.get(day) ?? 0),
          borderColor: "rgb(147, 51, 234)",
          backgroundColor: "rgba(147, 51, 234, 0.5)",
          tension: 0.3,
        },
      ],
    };
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        position: "top" as const,
      },
      title: {
        display: true,
        text:
          displayCurrency === "sats"
            ? "Total Satoshi Value Over Time"
            : "Total USD Value Over Time",
      },
    },
  };

  const handleProductClick = (productAddress: string) => {
    const productEvent = listingsByAddress.get(productAddress);

    if (productEvent) {
      const productData = parseTags(productEvent);
      if (productData) {
        setSelectedProduct(productData);
        setShowProductModal(true);
      }
    }
  };

  const handleModalToggle = () => {
    setShowProductModal(!showProductModal);
  };

  const handleDelete = async (productId: string) => {
    const product = productEvents.find((event) => event.id === productId);
    const identifier = product && getProductDTag(product);
    if (!product || !identifier) return;
    try {
      await deleteEvent(nostr!, signer!, [productId], product.kind, [
        buildProductAddress(product.pubkey, identifier),
      ]);
      removeDeletedProductEvent(productId);
    } catch (error) {
      console.error("Failed to delete listing", error);
    }
  };

  const handleOpenShippingModal = (order: OrderData) => {
    setSelectedOrder(order);
    shippingReset();
    setFulfillmentError("");
    setShowShippingModal(true);
  };

  const handleCloseShippingModal = () => {
    setShowShippingModal(false);
    setSelectedOrder(null);
    shippingReset();
  };

  const onShippingSubmit = async (data: { [x: string]: string }) => {
    if (!selectedOrder || !signer || !nostr) return;

    setIsSendingShipping(true);
    setFulfillmentError("");

    try {
      const decodedRandomPubkeyForSender = nip19.decode(
        randomNpubForSenderRef.current
      );
      const decodedRandomPrivkeyForSender = nip19.decode(
        randomNsecForSenderRef.current
      );
      const decodedRandomPubkeyForReceiver = nip19.decode(
        randomNpubForReceiverRef.current
      );
      const decodedRandomPrivkeyForReceiver = nip19.decode(
        randomNsecForReceiverRef.current
      );

      const futureTimestamp = shippingEta(
        data["Delivery Time"],
        selectedOrder.hodlPaymentHash ? "minutes" : "days"
      );
      if (futureTimestamp === null) throw new Error(invalidShippingEstimate);

      const humanReadableDate = new Date(
        futureTimestamp * 1000
      ).toLocaleDateString("en-US", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
      });

      const shippingCarrier = data["Shipping Carrier"];
      const trackingNumber = data["Tracking Number"];
      if (selectedOrder.hodlPaymentHash) {
        await updateHodlOrderFulfillment(
          signer,
          selectedOrder.hodlPaymentHash,
          {
            status: "shipped",
            tracking: trackingNumber,
            carrier: shippingCarrier,
            eta: String(futureTimestamp),
          }
        );
        setOrders((previous) =>
          previous.map((order) =>
            order.orderId === selectedOrder.orderId
              ? {
                  ...order,
                  status: "shipped",
                  tracking: trackingNumber,
                  carrier: shippingCarrier,
                  eta: String(futureTimestamp),
                }
              : order
          )
        );
        handleCloseShippingModal();
        return;
      }
      const message =
        "Your order from " +
        userNPub +
        " is expected to arrive on " +
        humanReadableDate +
        ". Your " +
        shippingCarrier +
        " tracking number is: " +
        trackingNumber;

      const giftWrappedMessageEvent = await constructGiftWrappedEvent(
        decodedRandomPubkeyForSender.data as string,
        selectedOrder.buyerPubkey,
        message,
        "shipping-info",
        {
          productAddress: selectedOrder.productAddress,
          quantity: selectedOrder.quantity,
          type: 4, // Shipping update type
          status: "shipped",
          isOrder: true,
          orderId: selectedOrder.orderId,
          tracking: trackingNumber,
          carrier: shippingCarrier,
          eta: futureTimestamp,
          buyerPubkey: selectedOrder.buyerPubkey,
        }
      );

      const sealedEvent = await constructMessageSeal(
        signer,
        giftWrappedMessageEvent,
        decodedRandomPubkeyForSender.data as string,
        selectedOrder.buyerPubkey,
        decodedRandomPrivkeyForSender.data as Uint8Array
      );

      const giftWrappedEvent = await constructMessageGiftWrap(
        sealedEvent,
        decodedRandomPubkeyForReceiver.data as string,
        decodedRandomPrivkeyForReceiver.data as Uint8Array,
        selectedOrder.buyerPubkey
      );

      await sendGiftWrappedMessageEvent(nostr, giftWrappedEvent, signer);

      // Update local state to shipped status (removes Send Shipping Update button)
      setOrders((prevOrders) =>
        prevOrders.map((order) =>
          order.orderId === selectedOrder.orderId
            ? { ...order, status: "shipped" }
            : order
        )
      );

      // Persist status to database
      const body = JSON.stringify({
        orderId: selectedOrder.orderId,
        status: "shipped",
        messageId:
          selectedOrder.messageEvent?.wrappedEventId ||
          selectedOrder.messageEvent?.id,
      });
      const authHeader = await createNip98AuthorizationHeader(
        signer,
        `${window.location.origin}/api/db/update-order-status`,
        "POST",
        body
      );

      fetch("/api/db/update-order-status", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: authHeader,
        },
        body,
      }).catch((err) =>
        console.error("Failed to persist shipped status:", err)
      );

      handleCloseShippingModal();
    } catch (error) {
      setFulfillmentError(
        error instanceof Error
          ? error.message
          : "Shipping update failed. Please retry."
      );
    } finally {
      setIsSendingShipping(false);
    }
  };

  const handleOpenReviewModal = (order: OrderData) => {
    setSelectedOrder(order);
    setShowReviewModal(true);
  };

  const handleCloseReviewModal = () => {
    setShowReviewModal(false);
    setSelectedOrder(null);
  };

  const handleReviewPublished = (orderId: string, score: number) => {
    setOrders((prevOrders) =>
      prevOrders.map((order) =>
        order.orderId === orderId ? { ...order, reviewRating: score } : order
      )
    );
  };

  // The buyer's own rating of the order's product: the one just posted, or
  // their saved review, so it still shows after a reload.
  const getOrderReviewScore = (order: OrderData) =>
    order.reviewRating ??
    getOwnReviewScore(
      reviewsContext.productReviewsData,
      order.productAddress,
      userPubkey
    );

  const canShowReviewButton = (order: OrderData) => {
    if (!order.productAddress || !order.productAddress.includes(":")) {
      return false;
    }

    // Extract merchant pubkey from product address (format: 30402:merchantPubkey:dTag)
    const addressParts = order.productAddress.split(":");
    const merchantPubkey = addressParts.length >= 2 ? addressParts[1] : null;

    // Prevent sellers from reviewing their own products
    if (merchantPubkey && merchantPubkey === userPubkey) {
      return false;
    }

    return (
      order.status === "completed" ||
      order.status === "shipped" ||
      order.subject === "shipping-info" ||
      order.subject === "order-receipt"
    );
  };

  const canShowReturnButton = (order: OrderData) => {
    if (
      order.isSale ||
      !order.hasVerifiedParticipants ||
      order.buyerPubkey !== userPubkey ||
      order.returnRequest ||
      !order.productAddress.includes(":")
    ) {
      return false;
    }
    return (
      order.status === "completed" ||
      order.status === "shipped" ||
      order.status === "confirmed" ||
      order.subject === "shipping-info" ||
      order.subject === "order-receipt"
    );
  };

  const getDefaultReturnMessage = (
    type: ReturnRequestType,
    productTitle?: string
  ) => {
    const product = productTitle || "the product";
    switch (type) {
      case "return":
        return `Hi, I would like to request a return for ${product}. Please let me know the return process and any details I need to follow.`;
      case "refund":
        return `Hi, I would like to request a refund for ${product}. Please let me know how to proceed.`;
      case "exchange":
        return `Hi, I would like to request an exchange for ${product}. Please let me know the available options and how to proceed.`;
    }
  };

  const handleOpenReturnRequestModal = (order: OrderData) => {
    setReturnRequestOrder(order);
    setReturnRequestType("return");
    setReturnRequestMessage(
      getDefaultReturnMessage("return", order.productTitle)
    );
    setShowReturnRequestModal(true);
  };

  const handleCloseReturnRequestModal = () => {
    setShowReturnRequestModal(false);
    setReturnRequestOrder(null);
    setReturnRequestError("");
    setReturnRequestSentToSeller(false);
    returnRequestDeliveryRef.current = null;
  };

  const handleReturnRequestTypeChange = (type: ReturnRequestType) => {
    setReturnRequestType(type);
    setReturnRequestMessage(
      getDefaultReturnMessage(type, returnRequestOrder?.productTitle)
    );
    returnRequestDeliveryRef.current = null;
  };

  const handleSubmitReturnRequest = async () => {
    const message = returnRequestMessage.trim();
    const sellerPubkey = returnRequestOrder?.sellerPubkey;
    if (
      !returnRequestOrder?.hasVerifiedParticipants ||
      !userPubkey ||
      returnRequestOrder.buyerPubkey !== userPubkey ||
      !sellerPubkey ||
      !signer ||
      !nostr ||
      !message ||
      isSendingReturnRequest
    )
      return;

    setIsSendingReturnRequest(true);
    setReturnRequestError("");
    let sentToSeller = returnRequestSentToSeller;

    try {
      if (!returnRequestDeliveryRef.current) {
        const rumor = await constructGiftWrappedEvent(
          userPubkey,
          sellerPubkey,
          message,
          RETURN_REQUEST_SUBJECT,
          {
            isOrder: true,
            orderId: returnRequestOrder.orderId,
            status: returnRequestType,
          }
        );
        const payload = JSON.stringify(rumor);
        const sellerWrap = await createGiftWrapEvent(payload, sellerPubkey, {
          signer,
        });
        const buyerWrap = await createGiftWrapEvent(payload, userPubkey, {
          signer,
        });
        returnRequestDeliveryRef.current = {
          rumor: { ...rumor, sig: "", read: true },
          sellerWrap,
          buyerWrap,
        };
      }
      const { rumor, sellerWrap, buyerWrap } = returnRequestDeliveryRef.current;
      if (!sentToSeller) {
        await sendGiftWrappedMessageEvent(nostr, sellerWrap, signer, {
          requireRelayDelivery: true,
        });
        sentToSeller = true;
        setReturnRequestSentToSeller(true);
        chatsContext?.addNewlyCreatedMessageEvent(rumor, true);
      }
      await sendGiftWrappedMessageEvent(nostr, buyerWrap, signer, {
        requireRelayDelivery: true,
      });
      handleCloseReturnRequestModal();
    } catch (error) {
      console.error("Error sending return request:", error);
      setReturnRequestError(
        sentToSeller
          ? "Request sent. Your copy could not be saved. Please retry."
          : "Delivery could not be confirmed. Please retry."
      );
    } finally {
      setIsSendingReturnRequest(false);
    }
  };

  const handleOpenAddressChangeModal = (order: OrderData) => {
    setAddressChangeOrder(order);
    setFulfillmentError("");
    setShowAddressChangeModal(true);
  };

  const handleCloseAddressChangeModal = () => {
    setShowAddressChangeModal(false);
    setAddressChangeOrder(null);
  };

  const onAddressChangeSubmit = async (newAddress: string) => {
    if (!addressChangeOrder || !signer || !nostr) return false;

    setIsSendingAddressChange(true);
    setFulfillmentError("");

    try {
      if (addressChangeOrder.hodlPaymentHash) {
        await updateHodlOrderFulfillment(
          signer,
          addressChangeOrder.hodlPaymentHash,
          { address: newAddress }
        );
        setOrders((previous) =>
          previous.map((order) =>
            order.orderId === addressChangeOrder.orderId
              ? { ...order, address: newAddress }
              : order
          )
        );
        handleCloseAddressChangeModal();
        return true;
      }

      const sellerPubkey = addressChangeOrder.sellerPubkey;
      if (!sellerPubkey || !userPubkey) return false;

      const message =
        `Address change request for order ${addressChangeOrder.orderId.substring(
          0,
          8
        )}...` + `\n\nNew Address: ${newAddress}`;

      // Sent from the buyer's own key: the seller only applies a change from
      // the order's recorded buyer.
      const rumor = await constructGiftWrappedEvent(
        userPubkey,
        sellerPubkey,
        message,
        ADDRESS_CHANGE_SUBJECT,
        {
          productAddress: addressChangeOrder.productAddress,
          type: 4,
          isOrder: true,
          orderId: addressChangeOrder.orderId,
          buyerPubkey: addressChangeOrder.buyerPubkey,
          address: newAddress,
        }
      );
      const payload = JSON.stringify(rumor);
      const sellerWrap = await createGiftWrapEvent(payload, sellerPubkey, {
        signer,
      });
      const buyerWrap = await createGiftWrapEvent(payload, userPubkey, {
        signer,
      });

      await sendGiftWrappedMessageEvent(nostr, sellerWrap, signer, {
        requireRelayDelivery: true,
      });
      chatsContext?.addNewlyCreatedMessageEvent(
        { ...rumor, sig: "", read: true },
        true
      );
      await sendGiftWrappedMessageEvent(nostr, buyerWrap, signer);

      handleCloseAddressChangeModal();
      return true;
    } catch (error) {
      setFulfillmentError(
        error instanceof Error
          ? error.message
          : "Address update failed. Please retry."
      );
      return false;
    } finally {
      setIsSendingAddressChange(false);
    }
  };

  if (isLoading && !hodlOrdersError) {
    return (
      <div className="flex h-[66vh] items-center justify-center">
        <ShopstrSpinner />
      </div>
    );
  }

  if (sellerOnly && showPayouts && userPubkey) {
    return (
      <SellerPayouts
        key={userPubkey}
        sellerPubkey={userPubkey}
        orders={orders.filter(
          (order) => order.isSale && order.sellerPubkey === userPubkey
        )}
        isLoading={hodlOrdersLoading || Boolean(chatsContext?.isLoading)}
        loadError={hodlOrdersError}
        orderMessagesIncomplete={Boolean(chatsContext?.orderMessagesIncomplete)}
        onBack={() => setShowPayouts(false)}
      />
    );
  }

  return (
    <div className="bg-light-bg dark:bg-dark-bg max-w-[98vw] min-w-0 px-4 py-4 sm:py-6">
      <div className="mx-auto w-full max-w-full min-w-0">
        {hodlOrdersError && (
          <p role="alert" className="mb-4 text-red-500">
            {hodlOrdersError}
          </p>
        )}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-light-text dark:text-dark-text text-3xl font-bold">
            {sellerOnly
              ? "Seller Orders Dashboard"
              : buyerOnly
                ? "My Purchases"
                : "Orders Dashboard"}
          </h1>
          <div className="flex items-center gap-3">
            {sellerOnly && (
              <Button variant="flat" onPress={() => setShowPayouts(true)}>
                Payouts
              </Button>
            )}
            <span className="text-sm font-medium text-gray-600 dark:text-gray-400">
              Currency Displayed:
            </span>
            <div className="inline-flex rounded-lg bg-gray-100 p-1 dark:bg-gray-700">
              <button
                onClick={() => setDisplayCurrency("sats")}
                className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${
                  displayCurrency === "sats"
                    ? "bg-purple-600 text-white shadow-sm"
                    : "text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white"
                }`}
              >
                sats
              </button>
              <button
                onClick={() => setDisplayCurrency("USD")}
                className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${
                  displayCurrency === "USD"
                    ? "bg-purple-600 text-white shadow-sm"
                    : "text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white"
                }`}
              >
                USD
              </button>
            </div>
          </div>
        </div>

        <div
          className={`mb-8 grid grid-cols-1 gap-6 ${sellerOnly ? "md:grid-cols-4" : "md:grid-cols-3"}`}
        >
          <div className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
            <h3 className="mb-2 text-sm font-medium text-gray-600 dark:text-gray-400">
              {sellerOnly ? "Total Sales" : "Total Orders"}
            </h3>
            <p className="text-light-text dark:text-dark-text text-3xl font-bold">
              {totalOrders}
            </p>
          </div>

          <div className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
            <h3 className="mb-2 text-sm font-medium text-gray-600 dark:text-gray-400">
              {sellerOnly ? "Total Revenue" : "Total GMV"}
            </h3>
            <p className="text-light-text dark:text-dark-text text-3xl font-bold">
              {canShowTotals ? formatDisplayAmount(displayedGMV) : "N/A"}
            </p>
          </div>

          <div className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
            <h3 className="mb-2 text-sm font-medium text-gray-600 dark:text-gray-400">
              Average Order Size
            </h3>
            <p className="text-light-text dark:text-dark-text text-3xl font-bold">
              {!canShowTotals
                ? "N/A"
                : displayCurrency === "sats"
                  ? `${displayedAverage.toFixed(0)} sats`
                  : formatDisplayAmount(displayedAverage)}
            </p>
          </div>

          {sellerOnly && (
            <div className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
              <h3 className="mb-2 text-sm font-medium text-gray-600 dark:text-gray-400">
                Top Product
              </h3>
              <p className="text-light-text dark:text-dark-text truncate text-xl font-bold">
                {(() => {
                  const counts: Record<string, number> = {};
                  orders.forEach((o) => {
                    const title = o.productTitle || "Unknown";
                    counts[title] = (counts[title] || 0) + 1;
                  });
                  const top = Object.entries(counts).sort(
                    (a, b) => b[1] - a[1]
                  )[0];
                  return top ? `${top[0]} (×${top[1]})` : "—";
                })()}
              </p>
            </div>
          )}
        </div>

        {currencyRates !== null && !canShowTotals && (
          <p className="mb-8 text-sm text-gray-600 dark:text-gray-400">
            An exchange rate is unavailable. Affected amounts are shown in their
            original currency; totals and chart are hidden.
          </p>
        )}

        {orders.length > 0 && canShowTotals && (
          <div className="mb-8 rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
            <div style={{ height: "300px" }}>
              <Line options={chartOptions} data={getChartData()} />
            </div>
          </div>
        )}

        <div className="mb-4 flex flex-col gap-3 rounded-lg bg-white p-4 shadow-md dark:bg-gray-800">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <Input
              aria-label="Search orders"
              isClearable
              placeholder="Search by Order ID, product, pubkey/npub, or tracking..."
              startContent={
                <MagnifyingGlassIcon className="h-4 w-4 text-gray-400" />
              }
              value={searchQuery}
              onValueChange={setSearchQuery}
              onClear={() => setSearchQuery("")}
              className="w-full md:max-w-md"
              classNames={{
                input: "text-light-text dark:text-dark-text",
              }}
            />
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-gray-600 dark:text-gray-400">
                Showing {filteredOrders.length} of {orders.length}{" "}
                {orders.length === 1 ? "order" : "orders"}
              </span>
              {hasActiveFilters && (
                <Button size="sm" variant="light" onPress={handleClearFilters}>
                  Clear filters
                </Button>
              )}
              <Button
                size="sm"
                variant="flat"
                startContent={<ArrowDownTrayIcon className="h-4 w-4" />}
                isDisabled={filteredOrders.length === 0}
                onPress={handleExportCsv}
              >
                Export CSV
              </Button>
            </div>
          </div>
          <div
            role="group"
            aria-label="Filter orders by status"
            className="flex flex-wrap gap-2"
          >
            {ORDER_STATUS_FILTER_OPTIONS.map((option) => {
              const isSelected = statusFilter === option.value;
              const count = statusCounts[option.value];
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setStatusFilter(option.value)}
                  className={`cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                    isSelected
                      ? "bg-purple-600 text-white shadow-sm"
                      : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
                  }`}
                >
                  {option.label} ({count})
                </button>
              );
            })}
          </div>
        </div>

        <div className="w-full overflow-hidden rounded-lg shadow-md">
          <div className="max-h-[70vh] overflow-x-auto">
            <table className="min-w-full text-left text-sm text-gray-500 dark:text-gray-400">
              <thead className="border-b border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-900">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Order ID
                  </th>
                  {!sellerOnly && (
                    <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                      Type
                    </th>
                  )}
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    {sellerOnly ? "Customer" : "Buyer/Seller"}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Amount
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Status
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Date
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Address
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Pickup Location
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Order Specs
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Payment
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Product
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-600 uppercase dark:text-gray-400">
                    Donation Amount
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {orders.length === 0 ? (
                  <tr>
                    <td
                      colSpan={sellerOnly ? 11 : 12}
                      className="px-6 py-4 text-center text-gray-500 dark:text-gray-400"
                    >
                      No orders yet
                    </td>
                  </tr>
                ) : filteredOrders.length === 0 ? (
                  <tr>
                    <td
                      colSpan={sellerOnly ? 11 : 12}
                      className="px-6 py-6 text-center text-gray-500 dark:text-gray-400"
                    >
                      <div className="flex flex-col items-center gap-2">
                        <span>No orders match your filters</span>
                        {hasActiveFilters && (
                          <Button
                            size="sm"
                            variant="flat"
                            onPress={handleClearFilters}
                          >
                            Clear filters
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredOrders.map((order) => {
                    const isNewOrder =
                      order.messageEvent &&
                      chatsContext?.newOrderIds.has(order.messageEvent.id);
                    const reviewScore = getOrderReviewScore(order);
                    const productLabel = `${order.productTitle ?? "Unknown Product"} x ${
                      order.selectedBulkOption || order.quantity || 1
                    }`;
                    return (
                      <tr
                        key={order.orderId}
                        className={`hover:bg-gray-50 dark:hover:bg-gray-700 ${
                          isNewOrder
                            ? "border-l-shopstr-purple dark:border-l-shopstr-yellow border-l-4"
                            : ""
                        }`}
                      >
                        <td className="text-light-text dark:text-dark-text px-4 py-4 text-sm whitespace-nowrap">
                          <div className="flex flex-col gap-1">
                            <span>{order.orderId.substring(0, 8)}...</span>
                            {reviewScore !== undefined ? (
                              <div className="flex items-center gap-1">
                                <ReviewStars
                                  stars={reviewScore * 5}
                                  label={`Your rating: ${(
                                    reviewScore * 5
                                  ).toFixed(1)} out of 5 stars`}
                                  className="text-sm"
                                />
                                <span
                                  aria-hidden="true"
                                  className="text-light-text dark:text-dark-text text-xs font-medium"
                                >
                                  {(reviewScore * 5).toFixed(1)}
                                </span>
                              </div>
                            ) : canShowReviewButton(order) ? (
                              <button
                                onClick={() => handleOpenReviewModal(order)}
                                className="text-shopstr-purple-light hover:text-shopstr-purple dark:text-shopstr-yellow-light dark:hover:text-shopstr-yellow cursor-pointer text-left text-xs underline"
                              >
                                Leave Review
                              </button>
                            ) : null}
                            {order.returnRequest && !order.isSale ? (
                              <span className="text-xs text-orange-500">
                                {
                                  RETURN_REQUEST_LABELS[
                                    order.returnRequest.type
                                  ]
                                }{" "}
                                Requested
                              </span>
                            ) : canShowReturnButton(order) ? (
                              <button
                                onClick={() =>
                                  handleOpenReturnRequestModal(order)
                                }
                                className="cursor-pointer text-left text-xs text-orange-500 underline hover:text-orange-700 dark:text-orange-400 dark:hover:text-orange-300"
                              >
                                Request Return
                              </button>
                            ) : null}
                          </div>
                        </td>
                        {!sellerOnly && (
                          <td className="px-4 py-4 text-sm whitespace-nowrap">
                            <span
                              className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                                order.isSale
                                  ? "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200"
                                  : "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200"
                              }`}
                            >
                              {order.isSale ? "Sale" : "Purchase"}
                            </span>
                          </td>
                        )}
                        <td className="px-4 py-4 text-sm">
                          {(() => {
                            const displayPubkey = order.isSale
                              ? order.buyerPubkey
                              : order.productAddress.split(":")[1] ||
                                order.buyerPubkey;
                            return displayPubkey ? (
                              <ProfileWithDropdown
                                pubkey={displayPubkey}
                                dropDownKeys={["shop", "inquiry", "copy_npub"]}
                                nameClassname="block"
                              />
                            ) : (
                              <span className="text-gray-500 dark:text-gray-400">
                                Not available
                              </span>
                            );
                          })()}
                        </td>
                        <td className="text-light-text dark:text-dark-text px-4 py-4 text-sm whitespace-nowrap">
                          {order.amount > 0
                            ? formatOrderAmount(
                                order.amount,
                                order.currency || "sats"
                              )
                            : "N/A"}
                        </td>
                        <td className="px-4 py-4 text-sm whitespace-nowrap">
                          <div className="flex flex-col gap-1">
                            <span
                              className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                                order.status === "completed"
                                  ? "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200"
                                  : order.status === "shipped"
                                    ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
                                    : order.status === "pending"
                                      ? "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200"
                                      : "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200"
                              }`}
                            >
                              {order.status}
                            </span>
                            {order.isSale &&
                              (order.hodlPaymentHash
                                ? order.status === "confirmed"
                                : order.status === "pending") && (
                                <button
                                  onClick={() => handleOpenShippingModal(order)}
                                  className="text-shopstr-purple-light hover:text-shopstr-purple dark:text-shopstr-yellow-light dark:hover:text-shopstr-yellow cursor-pointer text-left text-xs underline"
                                >
                                  Send Shipping Update
                                </button>
                              )}
                            {order.returnRequest && order.isSale && (
                              <details>
                                <summary className="cursor-pointer rounded bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-700 dark:bg-orange-900 dark:text-orange-300">
                                  {
                                    RETURN_REQUEST_LABELS[
                                      order.returnRequest.type
                                    ]
                                  }{" "}
                                  Request
                                </summary>
                                <p className="mt-1 max-w-sm text-xs wrap-break-word whitespace-pre-wrap">
                                  {order.returnRequest.event.content}
                                </p>
                              </details>
                            )}
                          </div>
                        </td>
                        <td className="text-light-text dark:text-dark-text px-4 py-4 text-sm whitespace-nowrap">
                          {new Date(
                            order.orderCreatedAt * 1000
                          ).toLocaleDateString()}
                        </td>
                        <td className="text-light-text dark:text-dark-text max-w-xs px-4 py-4 text-sm">
                          <div className="flex flex-col gap-1">
                            <div
                              className="truncate"
                              title={order.address || "N/A"}
                            >
                              {order.address || "N/A"}
                            </div>
                            {order.customerInfo && (
                              <p className="text-xs wrap-break-word whitespace-pre-wrap">
                                Customer info: {order.customerInfo}
                              </p>
                            )}
                            {order.address &&
                              !order.isSale &&
                              ["pending", "confirmed"].includes(order.status) &&
                              (order.hodlPaymentHash ||
                                (order.hasVerifiedParticipants &&
                                  order.buyerPubkey === userPubkey)) && (
                                <button
                                  onClick={() =>
                                    handleOpenAddressChangeModal(order)
                                  }
                                  className="text-shopstr-purple-light hover:text-shopstr-purple dark:text-shopstr-yellow-light dark:hover:text-shopstr-yellow cursor-pointer text-left text-xs underline"
                                >
                                  Change Address
                                </button>
                              )}
                          </div>
                        </td>
                        <td className="text-light-text dark:text-dark-text max-w-xs px-4 py-4 text-sm">
                          <div
                            className="truncate"
                            title={order.pickupLocation || "N/A"}
                          >
                            {order.pickupLocation || "N/A"}
                          </div>
                        </td>
                        <td className="text-light-text dark:text-dark-text px-4 py-4 text-sm whitespace-nowrap">
                          {(() => {
                            const specs = [];
                            if (order.selectedSize)
                              specs.push(`Size: ${order.selectedSize}`);
                            if (order.selectedVolume)
                              specs.push(`Volume: ${order.selectedVolume}`);
                            if (order.selectedWeight)
                              specs.push(`Weight: ${order.selectedWeight}`);
                            if (order.selectedBulkOption)
                              specs.push(
                                `Bundle: ${order.selectedBulkOption} units`
                              );
                            return specs.length > 0 ? specs.join(", ") : "N/A";
                          })()}
                        </td>
                        <td className="px-4 py-4 text-sm">
                          {order.hodlPaymentHash ? (
                            <HodlOrderActions
                              paymentHash={order.hodlPaymentHash}
                              isSale={!!order.isSale}
                              shipment={
                                order.tracking
                                  ? `${order.carrier ?? ""}: ${order.tracking}`
                                  : undefined
                              }
                            />
                          ) : order.paymentToken &&
                            (order.subject !== "order-receipt" ||
                              order.hasP2pkEscrowRecord) ? (
                            <ClaimButton
                              token={order.paymentToken}
                              orderId={order.orderId}
                              recordSellerPayout={
                                !!order.isSale &&
                                order.paymentToken ===
                                  order.sellerCashuPaymentToken
                              }
                              buyerPubkey={order.buyerPubkey}
                              sellerPubkey={
                                order.sellerPubkey ??
                                (order.isSale ? userPubkey : undefined)
                              }
                            />
                          ) : order.subject === "order-receipt" ? (
                            <span className="text-green-600 dark:text-green-400">
                              Payment Sent
                            </span>
                          ) : (
                            <span className="text-gray-600 dark:text-gray-400">
                              {order.paymentMethod}
                            </span>
                          )}
                        </td>
                        <td className="text-light-text dark:text-dark-text px-4 py-4 text-sm">
                          {listingsByAddress.has(order.productAddress) ? (
                            <button
                              onClick={() =>
                                handleProductClick(order.productAddress)
                              }
                              className="cursor-pointer text-left underline hover:text-purple-600 dark:hover:text-purple-400"
                            >
                              {productLabel}
                            </button>
                          ) : order.productAddress ? (
                            productLabel
                          ) : (
                            "N/A"
                          )}
                        </td>
                        <td className="text-light-text dark:text-dark-text px-4 py-4 text-sm whitespace-nowrap">
                          {order.donationAmount !== undefined &&
                          order.donationAmount > 0
                            ? `${formatOrderAmount(order.donationAmount, "sats")}${
                                order.donationPercentage !== undefined
                                  ? ` (${order.donationPercentage}%)`
                                  : ""
                              }`
                            : "N/A"}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {selectedProduct && (
        <DisplayProductModal
          productData={selectedProduct}
          showModal={showProductModal}
          handleModalToggle={handleModalToggle}
          handleDelete={handleDelete}
        />
      )}
      <Modal
        backdrop="blur"
        isOpen={showShippingModal}
        onClose={handleCloseShippingModal}
        classNames={{
          body: "py-6",
          backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
          header: "border-b-[1px] border-[#292f46]",
          footer: "border-t-[1px] border-[#292f46]",
          closeButton: "hover:bg-black/5 active:bg-white/10",
        }}
        scrollBehavior={"outside"}
        size="2xl"
      >
        <ModalContent>
          <ModalHeader className="text-light-text dark:text-dark-text flex flex-col gap-1">
            Enter Shipping Details
          </ModalHeader>
          <form onSubmit={handleShippingSubmit(onShippingSubmit)}>
            {fulfillmentError && (
              <p role="alert" className="px-6 text-red-500">
                {fulfillmentError}
              </p>
            )}
            <ModalBody>
              <Controller
                name="Delivery Time"
                control={shippingControl}
                rules={{
                  required: "Expected delivery time is required.",
                  validate: (value) =>
                    shippingEta(
                      value,
                      selectedOrder?.hodlPaymentHash ? "minutes" : "days"
                    ) !== null || invalidShippingEstimate,
                }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => {
                  const isErrored = error !== undefined;
                  const errorMessage: string = error?.message
                    ? error.message
                    : "";
                  return (
                    <Input
                      autoFocus
                      label={
                        selectedOrder?.hodlPaymentHash
                          ? "Expected Delivery Time (minutes)"
                          : "Expected Delivery Time (days)"
                      }
                      placeholder={
                        selectedOrder?.hodlPaymentHash ? "e.g. 30" : "e.g. 3"
                      }
                      variant="bordered"
                      isInvalid={isErrored}
                      errorMessage={errorMessage}
                      className="text-light-text dark:text-dark-text"
                      type="number"
                      onChange={onChange}
                      onBlur={onBlur}
                      value={value}
                    />
                  );
                }}
              />
              <Controller
                name="Shipping Carrier"
                control={shippingControl}
                rules={{
                  required: "A shipping carrier is required.",
                }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => {
                  const isErrored = error !== undefined;
                  const errorMessage: string = error?.message
                    ? error.message
                    : "";
                  return (
                    <Input
                      label="Shipping Carrier"
                      variant="bordered"
                      placeholder="Fedex, UPS, etc."
                      isInvalid={isErrored}
                      errorMessage={errorMessage}
                      className="text-light-text dark:text-dark-text"
                      onChange={onChange}
                      onBlur={onBlur}
                      value={value}
                    />
                  );
                }}
              />
              <Controller
                name="Tracking Number"
                control={shippingControl}
                rules={{
                  required: "A tracking number is required.",
                  minLength: {
                    value: 5,
                    message: "Tracking number must be at least 5 characters.",
                  },
                }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => {
                  const isErrored = error !== undefined;
                  const errorMessage: string = error?.message
                    ? error.message
                    : "";
                  return (
                    <Input
                      label="Tracking Number"
                      variant="bordered"
                      isInvalid={isErrored}
                      errorMessage={errorMessage}
                      className="text-light-text dark:text-dark-text"
                      onChange={onChange}
                      onBlur={onBlur}
                      value={value}
                    />
                  );
                }}
              />
            </ModalBody>
            <ModalFooter>
              <Button
                color="danger"
                variant="light"
                onClick={handleCloseShippingModal}
              >
                Cancel
              </Button>
              <Button
                className={SHOPSTRBUTTONCLASSNAMES}
                type="submit"
                isLoading={isSendingShipping}
              >
                Confirm Shipping
              </Button>
            </ModalFooter>
          </form>
        </ModalContent>
      </Modal>
      <ReviewFormModal
        isOpen={showReviewModal}
        onClose={handleCloseReviewModal}
        productAddress={selectedOrder?.productAddress ?? ""}
        onPublished={(score) => {
          if (selectedOrder)
            handleReviewPublished(selectedOrder.orderId, score);
        }}
      />
      <Modal
        backdrop="blur"
        isOpen={showReturnRequestModal}
        onClose={handleCloseReturnRequestModal}
        hideCloseButton={isSendingReturnRequest}
        isDismissable={!isSendingReturnRequest}
        isKeyboardDismissDisabled={isSendingReturnRequest}
        classNames={{
          body: "py-6",
          backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
          header: "border-b-[1px] border-[#292f46]",
          footer: "border-t-[1px] border-[#292f46]",
          closeButton: "hover:bg-black/5 active:bg-white/10",
        }}
      >
        <ModalContent>
          <ModalHeader>
            <span className="text-light-text dark:text-dark-text">
              Request Return / Refund / Exchange
            </span>
          </ModalHeader>
          <ModalBody>
            <div className="flex flex-col gap-4">
              {returnRequestError && <p role="alert">{returnRequestError}</p>}
              <div>
                <p className="text-light-text dark:text-dark-text mb-1 text-sm font-semibold">
                  Order: {returnRequestOrder?.orderId?.substring(0, 8)}...
                </p>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Product: {returnRequestOrder?.productTitle || "Unknown"}
                </p>
              </div>
              <div>
                <label className="text-light-text dark:text-dark-text mb-2 block text-sm font-semibold">
                  Request Type
                </label>
                <div className="flex gap-3">
                  {(["return", "refund", "exchange"] as const).map((type) => (
                    <button
                      key={type}
                      onClick={() => handleReturnRequestTypeChange(type)}
                      disabled={
                        isSendingReturnRequest || returnRequestSentToSeller
                      }
                      className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition-colors ${
                        returnRequestType === type
                          ? "border-shopstr-purple bg-shopstr-purple/10 text-shopstr-purple dark:border-shopstr-yellow dark:bg-shopstr-yellow/10 dark:text-shopstr-yellow"
                          : "hover:border-shopstr-purple border-gray-300 bg-transparent text-gray-600 dark:border-gray-600 dark:text-gray-400"
                      }`}
                    >
                      {RETURN_REQUEST_LABELS[type]}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label
                  htmlFor="return-request-message"
                  className="text-light-text dark:text-dark-text mb-2 block text-sm font-semibold"
                >
                  Message to Seller
                </label>
                <textarea
                  id="return-request-message"
                  value={returnRequestMessage}
                  onChange={(e) => {
                    setReturnRequestMessage(e.target.value);
                    returnRequestDeliveryRef.current = null;
                  }}
                  disabled={isSendingReturnRequest || returnRequestSentToSeller}
                  rows={5}
                  className="bg-light-bg text-light-text focus:border-shopstr-purple dark:bg-dark-bg dark:text-dark-text dark:focus:border-shopstr-yellow w-full rounded-md border border-gray-300 p-3 text-sm focus:outline-none dark:border-gray-600"
                  placeholder="Describe the reason for your request..."
                />
              </div>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button
              color="danger"
              variant="light"
              isDisabled={isSendingReturnRequest}
              onClick={handleCloseReturnRequestModal}
            >
              {returnRequestSentToSeller ? "Close" : "Cancel"}
            </Button>
            <Button
              className={SHOPSTRBUTTONCLASSNAMES}
              onClick={handleSubmitReturnRequest}
              isLoading={isSendingReturnRequest}
              isDisabled={
                isSendingReturnRequest || !returnRequestMessage.trim()
              }
            >
              {returnRequestSentToSeller ? "Save My Copy" : "Submit Request"}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      <AddressChangeModal
        isOpen={showAddressChangeModal}
        onClose={handleCloseAddressChangeModal}
        onSubmit={onAddressChangeSubmit}
        isLoading={isSendingAddressChange}
        orderId={addressChangeOrder?.orderId}
        productTitle={addressChangeOrder?.productTitle}
        currentAddress={addressChangeOrder?.address}
        error={fulfillmentError}
      />
    </div>
  );
};

export default OrdersDashboard;

import { useState, useEffect, useContext, useMemo, useRef } from "react";
import { useRouter } from "next/router";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  Button,
  useDisclosure,
} from "@heroui/react";
import { XCircleIcon, EllipsisVerticalIcon } from "@heroicons/react/24/outline";
import parseTags, {
  ProductData,
} from "@/utils/parsers/product-parser-functions";
import { parseZapsnagNote } from "@/utils/parsers/zapsnag-parser";
import CheckoutCard from "../../components/utility-components/checkout-card";
import ZapsnagButton from "../../components/ZapsnagButton";
import RelatedProducts from "@/components/related-products";
import ProductReviews from "@/components/product-reviews";
import { ProductContext, ProfileMapContext } from "../../utils/context/context";
import { nip19 } from "nostr-tools";
import {
  RawEventModal,
  EventIdModal,
} from "../../components/utility-components/modals/event-modals";
import { findProductBySlug, getListingSlug } from "@/utils/url-slugs";
import {
  eventMatchesListingIdentifier,
  getListingRouteIdentifier,
} from "@/utils/listing-identifiers";
import StorefrontThemeWrapper from "@/components/storefront/storefront-theme-wrapper";
import { GetServerSideProps } from "next";
import { OgMetaProps, DEFAULT_OG } from "@/components/og-head";
import {
  fetchProductByIdFromDb,
  fetchProductByDTagAndPubkey,
  fetchProductByListingSlug,
} from "@/utils/db/db-service";
import { NostrEvent } from "@/utils/types/types";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import SignInModal from "@/components/sign-in/SignInModal";
import useReportEventFlow from "@/components/utility-components/use-report-event-flow";
import { getListingReportAddress } from "@/utils/nostr/report-moderation";
import ShopstrSpinner from "@/components/utility-components/shopstr-spinner";
import { useFollowToggle } from "@/components/hooks/use-follow-toggle";
import RestrictedMedia from "@/components/age-restriction/restricted-media";
import { AgeGateTrigger } from "@/components/age-restriction/age-gate-host";
import {
  getListingAgeThreshold,
  restrictedOgMeta,
} from "@/utils/age-restriction";
import { storage, STORAGE_KEYS } from "@/utils/storage";

type ListingPageProps = {
  ogMeta: OgMetaProps;
  initialProductEvent: NostrEvent | null;
};

type ResolvedListingState = {
  productData: ProductData;
  rawEvent: NostrEvent;
  isZapsnag: boolean;
};

function resolveListingStateFromEvent(
  event: NostrEvent | null | undefined
): ResolvedListingState | undefined {
  if (!event) {
    return;
  }

  if (event.kind === 1) {
    const productData = parseZapsnagNote(event);
    if (!productData) {
      return;
    }

    return {
      productData,
      rawEvent: event,
      isZapsnag: true,
    };
  }

  const productData = parseTags(event);
  if (!productData) {
    return;
  }

  return {
    productData,
    rawEvent: event,
    isZapsnag: false,
  };
}

function eventToOgMeta(event: NostrEvent, urlPath: string): OgMetaProps {
  const productData = parseTags(event);
  if (productData) {
    const threshold = getListingAgeThreshold(productData);
    const restricted = threshold ? restrictedOgMeta(threshold) : null;
    return {
      title: productData.title || "Shopstr Listing",
      description:
        restricted?.description ||
        productData.summary ||
        "Check out this product on Shopstr!",
      image:
        restricted?.image ||
        productData.images?.[0] ||
        "/shopstr-2000x2000.png",
      url: urlPath,
    };
  }
  return {
    ...DEFAULT_OG,
    title: "Shopstr Listing",
    description: "Check out this listing on Shopstr!",
    url: urlPath,
  };
}

const LISTING_FALLBACK: OgMetaProps = {
  ...DEFAULT_OG,
  title: "Shopstr Listing",
  description: "Check out this listing on Shopstr!",
};

export const getServerSideProps: GetServerSideProps<ListingPageProps> = async (
  context
) => {
  const { productId } = context.query;
  const identifier = getListingRouteIdentifier(productId);

  if (!identifier) {
    return { props: { ogMeta: LISTING_FALLBACK, initialProductEvent: null } };
  }

  const urlPath = `/listing/${identifier}`;

  try {
    if (identifier.startsWith("naddr1")) {
      try {
        const decoded = nip19.decode(identifier);
        if (decoded.type === "naddr") {
          const event = await fetchProductByDTagAndPubkey(
            decoded.data.identifier,
            decoded.data.pubkey
          );
          if (event) {
            return {
              props: {
                ogMeta: eventToOgMeta(event, urlPath),
                initialProductEvent: event,
              },
            };
          }
        }
      } catch {}
      return {
        props: {
          ogMeta: { ...LISTING_FALLBACK, url: urlPath },
          initialProductEvent: null,
        },
      };
    }

    const eventById = await fetchProductByIdFromDb(identifier);
    if (eventById) {
      return {
        props: {
          ogMeta: eventToOgMeta(eventById, urlPath),
          initialProductEvent: eventById,
        },
      };
    }

    const eventBySlug = await fetchProductByListingSlug(identifier);
    if (eventBySlug) {
      return {
        props: {
          ogMeta: eventToOgMeta(eventBySlug, urlPath),
          initialProductEvent: eventBySlug,
        },
      };
    }
  } catch (error) {
    console.error("SSR OG fetch error for listing:", error);
  }

  return {
    props: {
      ogMeta: { ...LISTING_FALLBACK, url: urlPath },
      initialProductEvent: null,
    },
  };
};

const Listing = ({ initialProductEvent }: ListingPageProps) => {
  const router = useRouter();
  const { pubkey: userPubkey } = useContext(SignerContext);
  const seededListing = useMemo(
    () => resolveListingStateFromEvent(initialProductEvent),
    [initialProductEvent]
  );
  const [productData, setProductData] = useState<ProductData | undefined>(
    seededListing?.productData
  );

  const [isZapsnag, setIsZapsnag] = useState(seededListing?.isZapsnag ?? false);
  const [productIdString, setProductIdString] = useState("");
  const [rawEvent, setRawEvent] = useState<NostrEvent | undefined>(
    seededListing?.rawEvent
  );
  const [showRawEventModal, setShowRawEventModal] = useState(false);
  const [showEventIdModal, setShowEventIdModal] = useState(false);
  const [sfSellerPubkey, setSfSellerPubkey] = useState("");
  const [isListingNotFound, setIsListingNotFound] = useState(false);
  const shownListingKeyRef = useRef<string | null>(null);

  const [invoiceIsPaid, setInvoiceIsPaid] = useState(false);
  const [invoiceGenerationFailed, setInvoiceGenerationFailed] = useState(false);
  const [cashuPaymentSent, setCashuPaymentSent] = useState(false);
  const [cashuPaymentFailed, setCashuPaymentFailed] = useState(false);
  const { isOpen, onOpen, onClose } = useDisclosure();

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

  const productContext = useContext(ProductContext);
  const { openReportFlow, reportFlowUi } = useReportEventFlow({
    targetLabel: "listing",
    reportedPubkey: productData?.pubkey,
    reportedEventId: productData?.id,
    reportedAddress: getListingReportAddress(productData),
    onRequireLogin: onOpen,
  });
  const profileMap = useContext(ProfileMapContext).profileData;

  // seller pk before productData loads (SSR / raw event)
  const sellerPubkey = useMemo(
    () =>
      productData?.pubkey ||
      rawEvent?.pubkey ||
      seededListing?.productData.pubkey ||
      initialProductEvent?.pubkey ||
      "",
    [
      productData?.pubkey,
      rawEvent?.pubkey,
      seededListing?.productData.pubkey,
      initialProductEvent?.pubkey,
    ]
  );

  const p2pk = useMemo(() => {
    if (!sellerPubkey) return undefined;
    return profileMap.get(sellerPubkey)?.content.p2pk;
  }, [profileMap, sellerPubkey]);
  const {
    isFollowing: isFollowingSeller,
    isLoading: isFollowActionLoading,
    toggle: handleFollowToggle,
  } = useFollowToggle(sellerPubkey, { onRequireSignIn: onOpen });

  useEffect(() => {
    const pk =
      storage.getSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY) ||
      storage.getItem(STORAGE_KEYS.SF_SELLER_PUBKEY);
    if (pk) setSfSellerPubkey(pk);
  }, []);

  useEffect(() => {
    if (router.isReady) {
      const { productId } = router.query;
      const resolvedProductId = getListingRouteIdentifier(productId);
      setProductIdString(resolvedProductId);
      if (!resolvedProductId) {
        router.push("/marketplace");
      }
    }
  }, [router, router.isReady, router.query.productId]);

  useEffect(() => {
    if (seededListing) {
      setProductData(seededListing.productData);
      setRawEvent(seededListing.rawEvent);
      setIsZapsnag(seededListing.isZapsnag);
    } else {
      setProductData(undefined);
      setRawEvent(undefined);
      setIsZapsnag(false);
    }
    setIsListingNotFound(false);
  }, [seededListing]);

  useEffect(() => {
    if (!router.isReady || !productIdString) {
      return;
    }

    if (productContext.isLoading || !productContext.productEvents) {
      setIsListingNotFound(false);
      return;
    }

    if (!productContext.isLoading && productContext.productEvents) {
      const allParsed = productContext.productEvents
        .filter((e: NostrEvent) => e.kind !== 1)
        .map((e: NostrEvent) => parseTags(e))
        .filter((p: ProductData | undefined): p is ProductData => !!p);

      // An event id names exactly one listing, so check it before titles and
      // d-tags, which another listing could happen to share with that id.
      let matchingEvent: NostrEvent | undefined =
        productContext.productEvents.find(
          (e: NostrEvent) => e.id === productIdString
        );

      const slugMatch = matchingEvent
        ? undefined
        : findProductBySlug(productIdString, allParsed);
      if (slugMatch) {
        matchingEvent = productContext.productEvents.find(
          (e: NostrEvent) => e.id === slugMatch.id
        );
      }

      if (!matchingEvent) {
        matchingEvent = productContext.productEvents.find((event: NostrEvent) =>
          eventMatchesListingIdentifier(event, productIdString)
        );
      }

      if (matchingEvent) {
        if (sfSellerPubkey && matchingEvent.pubkey !== sfSellerPubkey) {
          setSfSellerPubkey("");
          storage.removeSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY);
          storage.removeSessionItem(STORAGE_KEYS.SF_SHOP_SLUG);
          storage.removeItem(STORAGE_KEYS.SF_SELLER_PUBKEY);
          storage.removeItem(STORAGE_KEYS.SF_SHOP_SLUG);
        }
        const resolvedListing = resolveListingStateFromEvent(matchingEvent);
        if (resolvedListing) {
          setRawEvent(resolvedListing.rawEvent);
          setProductData(resolvedListing.productData);
          setIsZapsnag(resolvedListing.isZapsnag);
          setIsListingNotFound(false);
          return;
        }

        setRawEvent(matchingEvent);
        setProductData(undefined);
        setIsZapsnag(false);
        setIsListingNotFound(!seededListing);
      } else if (!seededListing && productContext.productEvents.length > 0) {
        setRawEvent(undefined);
        setProductData(undefined);
        setIsZapsnag(false);
        setIsListingNotFound(true);
      }
    }
  }, [
    productContext.isLoading,
    productContext.productEvents,
    productIdString,
    router,
    router.isReady,
    seededListing,
    sfSellerPubkey,
  ]);

  useEffect(() => {
    if (
      !router.isReady ||
      !productIdString ||
      !productData ||
      isZapsnag ||
      productContext.isLoading
    ) {
      return;
    }

    const allParsed = productContext.productEvents
      .filter((event: NostrEvent) => event.kind !== 1)
      .map((event: NostrEvent) => parseTags(event))
      .filter(
        (parsed: ProductData | undefined): parsed is ProductData => !!parsed
      );

    if (
      rawEvent &&
      rawEvent.kind !== 1 &&
      !allParsed.some((parsed: ProductData) => parsed.id === rawEvent.id)
    ) {
      const parsedRawEvent = parseTags(rawEvent);
      if (parsedRawEvent) {
        allParsed.push(parsedRawEvent);
      }
    }

    // On client-side navigation between listings this page stays mounted, so
    // for one render the route already names the new listing while
    // productData is still the previous one. Canonicalizing then would
    // redirect back to the previous listing and bounce between the two.
    const productMatchesRoute =
      (rawEvent?.id === productData.id &&
        eventMatchesListingIdentifier(rawEvent, productIdString)) ||
      findProductBySlug(productIdString, allParsed)?.id === productData.id;
    if (!productMatchesRoute) {
      return;
    }

    // Keep explicit id links as they are: the title slug may be shared with
    // a duplicate listing that is not loaded yet, and would then open it.
    if (productIdString === productData.id) {
      return;
    }

    const canonicalSlug = getListingSlug(productData, allParsed);
    if (canonicalSlug && productIdString !== canonicalSlug) {
      router.replace(`/listing/${canonicalSlug}`, undefined, {
        shallow: true,
      });
    }
  }, [
    productContext.isLoading,
    productContext.productEvents,
    productData,
    productIdString,
    rawEvent,
    router,
    router.isReady,
    isZapsnag,
  ]);

  // The app scrolls <body> rather than the window, so the router's scroll
  // reset never applies: arriving from a scrolled page (e.g. the marketplace
  // feed) would keep that page's scroll position, and opening another listing
  // from this page (e.g. a recommendation) keeps the page mounted. Start every
  // listing at the top, including the first one shown.
  useEffect(() => {
    if (!productData) return;
    const listingKey = productData.d
      ? `${productData.pubkey}:${productData.d}`
      : productData.id;
    if (shownListingKeyRef.current !== listingKey) {
      document.body.scrollTop = 0;
      document.documentElement.scrollTop = 0;
    }
    shownListingKeyRef.current = listingKey;
  }, [productData]);

  return (
    <StorefrontThemeWrapper sellerPubkey={sfSellerPubkey}>
      <AgeGateTrigger
        enabled={Boolean(productData)}
        threshold={getListingAgeThreshold(productData)}
        sellerPubkey={productData?.pubkey}
        source="listing"
      />
      <div className="bg-light-bg dark:bg-dark-bg flex h-full min-h-screen flex-col pt-20">
        {productData ? (
          isZapsnag ? (
            <div className="mx-auto w-full max-w-2xl p-6">
              <div className="overflow-hidden rounded-xl bg-white shadow-lg dark:bg-neutral-900">
                <RestrictedMedia product={productData}>
                  <img
                    src={productData.images[0]}
                    className="h-96 w-full object-cover"
                  />
                </RestrictedMedia>
                <div className="p-6">
                  <div className="mb-2 flex items-start justify-between">
                    <h1 className="text-light-text dark:text-dark-text text-2xl font-bold">
                      {productData.title}
                    </h1>
                    {rawEvent && (
                      <Dropdown>
                        <DropdownTrigger>
                          <Button isIconOnly variant="light" size="sm">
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
                  <p className="mb-6 whitespace-pre-wrap text-gray-600 dark:text-gray-300">
                    {productData.summary}
                  </p>
                  {sellerPubkey && sellerPubkey !== userPubkey && (
                    <Button
                      color="secondary"
                      variant="flat"
                      className="mb-4"
                      onPress={handleFollowToggle}
                      isLoading={isFollowActionLoading}
                      isDisabled={isFollowActionLoading}
                    >
                      {isFollowActionLoading
                        ? "Please sign..."
                        : isFollowingSeller
                          ? "Unfollow"
                          : "+ Follow"}
                    </Button>
                  )}
                  <ZapsnagButton product={productData} />
                </div>
              </div>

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
              {reportFlowUi}
              <SignInModal isOpen={isOpen} onClose={onClose} />
            </div>
          ) : (
            <>
              <CheckoutCard
                key={productData.id}
                productData={productData}
                setInvoiceIsPaid={setInvoiceIsPaid}
                setInvoiceGenerationFailed={setInvoiceGenerationFailed}
                setCashuPaymentSent={setCashuPaymentSent}
                setCashuPaymentFailed={setCashuPaymentFailed}
                rawEvent={rawEvent}
                p2pk={p2pk}
              />
              <RelatedProducts currentProduct={productData} />
              <ProductReviews
                key={`reviews-${productData.id}`}
                merchantPubkey={productData.pubkey}
                productDTag={productData.d}
              />
            </>
          )
        ) : isListingNotFound ? (
          <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
            <h1 className="text-light-text dark:text-dark-text text-3xl font-bold">
              Listing Not Found
            </h1>
            <p className="mt-4 max-w-lg text-gray-500 dark:text-gray-400">
              This listing doesn&apos;t exist, hasn&apos;t synced yet, or is no
              longer available from your current data sources.
            </p>
            <Button
              className="mt-6"
              color="secondary"
              onPress={() => router.push("/marketplace")}
            >
              View marketplace
            </Button>
          </div>
        ) : (
          <div className="flex min-h-[60vh] items-center justify-center">
            <ShopstrSpinner />
          </div>
        )}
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
      </div>
    </StorefrontThemeWrapper>
  );
};

export default Listing;

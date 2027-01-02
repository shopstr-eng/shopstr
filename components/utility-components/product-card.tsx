import React, { useContext, useEffect, useState } from "react";
import {
  Chip,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  Button,
  useDisclosure,
} from "@heroui/react";
import {
  ArrowTopRightOnSquareIcon,
  EllipsisVerticalIcon,
} from "@heroicons/react/24/outline";
import { RawEventModal, EventIdModal } from "./modals/event-modals";
import { nip19 } from "nostr-tools";
import { getStoredRelays } from "@/utils/nostr/nostr-helper-functions";
import { locationAvatar } from "./dropdowns/location-dropdown";
import ImageCarousel from "./image-carousel";
import CompactPriceDisplay from "./display-monetary-info";
import { ProductData } from "@/utils/parsers/product-parser-functions";
import { ProfileWithDropdown } from "./profile/profile-dropdown";
import { useRouter } from "next/router";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import SignInModal from "../sign-in/SignInModal";
import useReportEventFlow from "./use-report-event-flow";
import { ProfileMapContext } from "@/utils/context/context";
import { ProfileData } from "@/utils/types/types";
import {
  isSellerP2pkEscrowActive,
  isP2pkEscrowFeatureEnabled,
} from "@/utils/cashu/p2pk-checkout";
import {
  getListingReportAddress,
  EMPTY_REPORT_MODERATION_SIGNAL,
  getReportModerationLabel,
  ReportModerationSignal,
} from "@/utils/nostr/report-moderation";

export default function ProductCard({
  productData,
  onProductClick,
  href,
  reportSignal = EMPTY_REPORT_MODERATION_SIGNAL,
  hydrateProfileFromRelays = false,
  showListingVisibility = false,
}: {
  productData: ProductData;
  onProductClick?: (
    productId: ProductData,
    e?: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>
  ) => void;
  href?: string | null;
  reportSignal?: ReportModerationSignal;
  hydrateProfileFromRelays?: boolean;
  showListingVisibility?: boolean;
}) {
  const [showRawEventModal, setShowRawEventModal] = useState(false);
  const [showEventIdModal, setShowEventIdModal] = useState(false);
  const [hasRevealedReportedContent, setHasRevealedReportedContent] =
    useState(false);

  useEffect(() => {
    setHasRevealedReportedContent(false);
  }, [reportSignal.level]);

  const router = useRouter();
  const { pubkey: userPubkey } = useContext(SignerContext);
  const { isOpen, onOpen, onClose } = useDisclosure();
  if (!productData) return null;

  const { openReportFlow, reportFlowUi } = useReportEventFlow({
    targetLabel: "listing",
    reportedPubkey: productData.pubkey,
    reportedEventId: productData.id,
    reportedAddress: getListingReportAddress(productData),
    onRequireLogin: onOpen,
  });

  const isZapsnag =
    productData.d === "zapsnag" || productData.categories?.includes("zapsnag");

  const cardHoverStyle =
    "hover:shadow-purple-500/30 dark:hover:shadow-yellow-500/30 hover:scale-[1.01]";

  const isExpired = productData.expiration
    ? Date.now() / 1000 > productData.expiration
    : false;
  const showHiddenBadge =
    showListingVisibility && productData.visibility === "hidden";

  const profileMap = useContext(ProfileMapContext).profileData;
  const sellerProfile: ProfileData | undefined = profileMap.get(
    productData.pubkey
  );
  const p2pk = sellerProfile?.content.p2pk;

  const p2pkIndicator = () => {
    if (!isP2pkEscrowFeatureEnabled() || !isSellerP2pkEscrowActive(p2pk))
      return null;

    return (
      <div className="mt-2 flex items-center gap-2">
        <Chip color="secondary" size="sm" variant="flat">
          🔒 P2PK Escrow · {p2pk!.refundDelayDays}d reclaim opens
        </Chip>
      </div>
    );
  };

  const shouldBlockCardNavigation = (target: Element | null) => {
    const isCarouselControl =
      target?.closest('button[title*="slide"]') ||
      target?.closest('li[role="button"]') ||
      target?.closest(".carousel-control");
    const isDropdown =
      target?.closest('[role="menu"]') ||
      target?.closest('[data-slot="trigger"]') ||
      target?.closest('button[data-slot="trigger"]');
    const isProfileDropdown = target?.closest("[data-profile-dropdown]");

    return Boolean(isCarouselControl || isDropdown || isProfileDropdown);
  };

  const getElementTarget = (target: EventTarget | null): Element | null => {
    return target instanceof Element ? target : null;
  };

  const navigateToHref = () => {
    if (!href) return;
    void router.push(href);
  };

  const handleCardClick = (e: React.MouseEvent<HTMLElement>) => {
    const target = getElementTarget(e.target);
    if (shouldBlockCardNavigation(target)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (onProductClick) {
      onProductClick(productData, e);
      if (e.defaultPrevented) {
        return;
      }
    }

    if (href) {
      // Keep native link behavior for modified clicks/new tabs.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      e.preventDefault();
      navigateToHref();
    }
  };

  const handleCardClickCapture = (e: React.MouseEvent<HTMLElement>) => {
    const target = getElementTarget(e.target);
    if (shouldBlockCardNavigation(target)) {
      // Cancel link default early; allow nested controls to handle the click.
      e.preventDefault();
    }
  };

  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    // Let nested interactive controls handle their own keyboard activation.
    if (e.target !== e.currentTarget) {
      return;
    }

    const target = getElementTarget(e.target);
    if (shouldBlockCardNavigation(target)) {
      return;
    }

    if (href) {
      // Link semantics: activate with Enter only.
      if (e.key !== "Enter") {
        return;
      }

      e.preventDefault();
      if (onProductClick) {
        onProductClick(productData, e);
        if (e.defaultPrevented) {
          return;
        }
      }
      navigateToHref();
      return;
    }

    // Button semantics for non-link interactive cards.
    if (e.key !== "Enter" && e.key !== " ") {
      return;
    }

    e.preventDefault();
    if (onProductClick) {
      onProductClick(productData, e);
    }
  };

  const isCardInteractive = Boolean(href || onProductClick);
  const shouldBlurReportedContent =
    reportSignal.level === "reported_by_you" ||
    reportSignal.level === "trusted_blur";
  const isReportContentBlurred =
    shouldBlurReportedContent && !hasRevealedReportedContent;
  const reportLabel = getReportModerationLabel(reportSignal, "listing");
  const reportDescription =
    reportSignal.level === "reported_by_you"
      ? "You flagged this listing."
      : "Reported by trusted marketplace contacts.";
  const revealReportedContent = () => setHasRevealedReportedContent(true);

  const handleNjumpClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      const relays = getStoredRelays();
      const targetRelays =
        relays.length > 0
          ? relays.slice(0, 3)
          : ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net"];
      const nevent = nip19.neventEncode({
        id: productData.id,
        author: productData.pubkey,
        relays: targetRelays,
      });
      window.open(`https://njump.me/${nevent}`, "_blank");
    } catch {
      // console.error("Failed to generate njump link");
    }
  };

  const contentBody = (
    <>
      <div>
        <ImageCarousel
          images={productData.images}
          productTitle={productData.title}
          classname="w-full h-[300px] rounded-t-2xl"
          showThumbs={false}
          restrictionProduct={productData}
        />
      </div>
      <div className="flex flex-col p-4">
        {router.pathname !== "/" && (
          <>
            {/* Title row */}
            <div className="mb-1 flex items-start justify-between gap-2">
              <h2 className="text-light-text dark:text-dark-text line-clamp-2 min-w-0 flex-1 text-base leading-snug font-semibold">
                {productData.title}
              </h2>
              <div className="flex flex-shrink-0 items-center gap-1">
                {isZapsnag && productData.pubkey === userPubkey && (
                  <button
                    onClick={handleNjumpClick}
                    className="inline-flex items-center text-xs text-purple-600 underline hover:text-purple-800 dark:text-yellow-500 dark:hover:text-yellow-700"
                    title="Track Sales on Nostr"
                    aria-label="Open Flash Sale in Nostr client"
                  >
                    <span>View on Nostr</span>
                    <ArrowTopRightOnSquareIcon className="ml-1 h-4 w-4" />
                  </button>
                )}
                {productData.rawEvent && (
                  <Dropdown>
                    <DropdownTrigger>
                      <Button
                        isIconOnly
                        variant="light"
                        size="sm"
                        className="h-8 min-w-8"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                      >
                        <EllipsisVerticalIcon className="h-6 w-6 text-gray-500" />
                      </Button>
                    </DropdownTrigger>
                    <DropdownMenu aria-label="Event Actions">
                      <DropdownItem
                        key="view-raw"
                        onPress={() => setShowRawEventModal(true)}
                      >
                        View Raw Event
                      </DropdownItem>
                      <DropdownItem
                        key="view-id"
                        onPress={() => setShowEventIdModal(true)}
                      >
                        View Event ID
                      </DropdownItem>
                      {productData.pubkey !== userPubkey ? (
                        <DropdownItem
                          key="report-listing"
                          className="text-danger"
                          color="danger"
                          onPress={openReportFlow}
                        >
                          Report Listing
                        </DropdownItem>
                      ) : null}
                    </DropdownMenu>
                  </Dropdown>
                )}
              </div>
            </div>

            {/* Status badges */}
            {(showHiddenBadge ||
              isExpired ||
              router.pathname === "/my-listings" ||
              productData.status === "sold") && (
              <div className="mb-2 flex items-center gap-2">
                {showHiddenBadge && (
                  <Chip size="sm" variant="flat">
                    Hidden
                  </Chip>
                )}
                {isExpired && (
                  <Chip color="warning" size="sm" variant="flat">
                    Outdated
                  </Chip>
                )}
                {!showHiddenBadge &&
                  router.pathname === "/my-listings" &&
                  productData.status === "active" && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700 dark:bg-green-900 dark:text-green-300">
                      Active
                    </span>
                  )}
                {productData.status === "sold" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900 dark:text-red-300">
                    Sold
                  </span>
                )}
              </div>
            )}

            {reportSignal.level !== "none" && (
              <div className="mb-2 flex items-center gap-2">
                <Chip
                  color={
                    reportSignal.level === "trusted_warning"
                      ? "warning"
                      : "danger"
                  }
                  size="sm"
                  variant="flat"
                >
                  {reportLabel}
                </Chip>
              </div>
            )}

            {/* Price */}
            <div className="mb-3">
              {!isZapsnag ? (
                <CompactPriceDisplay monetaryInfo={productData} />
              ) : (
                <div className="flex h-9 items-center justify-center rounded-md bg-black/10 px-2 dark:bg-white/10">
                  <span className="text-shopstr-purple dark:text-shopstr-yellow text-sm font-bold">
                    ⚡{" "}
                    {productData.price === undefined
                      ? "No price"
                      : `${productData.price} ${productData.currency}`}
                  </span>
                </div>
              )}
            </div>
          </>
        )}

        {/* Seller and location */}
        <div className="flex items-center justify-between gap-2">
          <div
            className="min-w-0"
            data-profile-dropdown
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            <ProfileWithDropdown
              pubkey={productData.pubkey}
              hydrateMissingProfileFromRelays={hydrateProfileFromRelays}
              dropDownKeys={
                productData.pubkey === userPubkey
                  ? ["shop_profile"]
                  : ["shop", "inquiry", "copy_npub", "report_profile", "follow"]
              }
            />
          </div>

          {router.pathname !== "/" && productData.location && (
            <Chip
              key={productData.location}
              startContent={locationAvatar(productData.location)}
              title={productData.location}
              className="max-w-2/5 min-w-0 shrink-0 text-xs"
              classNames={{ content: "truncate" }}
            >
              {productData.location}
            </Chip>
          )}
        </div>

        {p2pkIndicator()}
      </div>
    </>
  );

  const content = href ? (
    <a
      href={href}
      className={isCardInteractive ? "cursor-pointer" : ""}
      onClickCapture={isCardInteractive ? handleCardClickCapture : undefined}
      onClick={isCardInteractive ? handleCardClick : undefined}
      onKeyDown={isCardInteractive ? handleCardKeyDown : undefined}
    >
      {contentBody}
    </a>
  ) : (
    <div
      className={isCardInteractive ? "cursor-pointer" : ""}
      onClickCapture={isCardInteractive ? handleCardClickCapture : undefined}
      onClick={isCardInteractive ? handleCardClick : undefined}
      onKeyDown={isCardInteractive ? handleCardKeyDown : undefined}
      role={isCardInteractive ? "button" : undefined}
      tabIndex={isCardInteractive ? 0 : undefined}
    >
      {contentBody}
    </div>
  );

  return (
    <div
      className={`${cardHoverStyle} my-4 w-full rounded-2xl bg-white shadow-md transition-all duration-300 dark:bg-neutral-900`}
    >
      <div className="relative w-full overflow-hidden rounded-2xl">
        <div
          aria-hidden={isReportContentBlurred}
          inert={isReportContentBlurred}
          className={isReportContentBlurred ? "blur-sm" : ""}
        >
          {content}
        </div>
        {isReportContentBlurred && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/55 p-4 text-center text-white">
            <div>
              <p className="text-base font-semibold">{reportLabel}</p>
              <p className="text-sm opacity-90">{reportDescription}</p>
            </div>
            <Button size="sm" variant="flat" onPress={revealReportedContent}>
              Show listing
            </Button>
          </div>
        )}
      </div>
      <RawEventModal
        isOpen={showRawEventModal}
        onClose={() => setShowRawEventModal(false)}
        rawEvent={productData.rawEvent}
      />
      <EventIdModal
        isOpen={showEventIdModal}
        onClose={() => setShowEventIdModal(false)}
        rawEvent={productData.rawEvent}
      />
      {reportFlowUi}
      <SignInModal isOpen={isOpen} onClose={onClose} />
    </div>
  );
}

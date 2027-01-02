import {
  MagnifyingGlassIcon,
  InformationCircleIcon,
} from "@heroicons/react/24/outline";
import {
  Button,
  Chip,
  Select,
  SelectItem,
  SelectSection,
  Input,
  Tooltip,
  useDisclosure,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
} from "@heroui/react";
import {
  CheckIcon,
  ClipboardIcon,
  FaceFrownIcon,
  FaceSmileIcon,
  PlusIcon,
  ShareIcon,
  EllipsisVerticalIcon,
  ExclamationTriangleIcon,
} from "@heroicons/react/24/outline";
import { useRouter } from "next/router";
import { nip19, Event } from "nostr-tools";
import { useContext, useEffect, useState, useRef, useMemo } from "react";
import {
  ReviewsContext,
  ShopMapContext,
  FollowsContext,
  ProductContext,
  ProfileMapContext,
  ReportsContext,
} from "@/utils/context/context";
import DisplayProducts from "../display-products";
import { AgeGateTrigger } from "@/components/age-restriction/age-gate-host";
import { sellerAgeThreshold } from "@/utils/age-restriction";
import LocationDropdown from "../utility-components/dropdowns/location-dropdown";
import { ProfileWithDropdown } from "@/components/utility-components/profile/profile-dropdown";
import { CATEGORIES, SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import parseTags, {
  ProductData,
} from "@/utils/parsers/product-parser-functions";
import SignInModal from "../sign-in/SignInModal";
import ShopstrSwitch from "../utility-components/shopstr-switch";
import { ProfileData, ShopProfile } from "../../utils/types/types";
import SideShopNav from "./side-shop-nav";
import {
  RawEventModal,
  EventIdModal,
} from "../utility-components/modals/event-modals";
import {
  getListingSlug,
  getProfileSlug,
  findPubkeyByProfileSlug,
  isNpub,
} from "@/utils/url-slugs";
import { useDebounce } from "@/utils/hooks/useDebounce";
import { ProductSortOption } from "@/utils/parsers/product-filter-helpers";
import {
  createStorageKey,
  storage,
  STORAGE_KEY_PREFIXES,
  STORAGE_KEYS,
} from "@/utils/storage";
import { isThumbUp, ratingLabel } from "@/utils/parsers/product-reviews";
import { getCountedRatings } from "@/utils/parsers/review-parser-functions";
import { useFollowToggle } from "@/components/hooks/use-follow-toggle";
import { useStorefrontShare } from "@/components/hooks/use-storefront-share";
import {
  getProfileReportSignal,
  getReportModerationLabel,
  summarizeReportEvents,
} from "@/utils/nostr/report-moderation";

function getMerchantQuality(averageScore: number): string {
  if (averageScore >= 0.75) return "Trustworthy";
  if (averageScore >= 0.5) return "Solid";
  if (averageScore >= 0.25) return "Questionable";
  return "Don't trust, don't bother verifying";
}

export function normalizeNpub(
  npub: string | string[] | undefined
): string | null {
  if (typeof npub === "string") {
    const normalized = npub.trim();
    return normalized.length > 0 ? normalized : null;
  }

  if (Array.isArray(npub)) {
    const firstValue = npub[0];
    if (typeof firstValue !== "string") {
      return null;
    }

    const normalized = firstValue.trim();
    return normalized.length > 0 ? normalized : null;
  }

  return null;
}

function findShopPubkey(
  slug: string,
  profileData: Map<string, ProfileData>
): string | undefined {
  if (!isNpub(slug)) return findPubkeyByProfileSlug(slug, profileData);
  try {
    const decoded = nip19.decode(slug);
    return decoded.type === "npub" ? decoded.data : undefined;
  } catch {
    return undefined;
  }
}

function MarketplacePage({
  focusedPubkey,
  setFocusedPubkey,
  selectedSection,
  setSelectedSection,
}: {
  focusedPubkey: string;
  setFocusedPubkey: (value: string) => void;
  selectedSection: string;
  setSelectedSection: (value: string) => void;
}) {
  const router = useRouter();
  const [selectedCategories, setSelectedCategories] = useState(
    new Set<string>([])
  );
  const [categorySearch, setCategorySearch] = useState("");
  const [selectedLocation, setSelectedLocation] = useState("");
  const [selectedSearch, setSelectedSearch] = useState("");
  const [sortBy, setSortBy] = useState<ProductSortOption>("newest");
  const [loadedSortKey, setLoadedSortKey] = useState<string | null>(null);
  const debouncedSearch = useDebounce(selectedSearch, 500);

  const sortStorageKey = focusedPubkey
    ? createStorageKey(STORAGE_KEY_PREFIXES.MARKETPLACE_SORT, focusedPubkey)
    : STORAGE_KEYS.MARKETPLACE_SORT_GENERAL;
  const isSortReady = loadedSortKey === sortStorageKey;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const savedSort = storage.getSessionItem(sortStorageKey);
    const validSortOptions: readonly ProductSortOption[] = [
      "newest",
      "oldest",
      "price-asc",
      "price-desc",
      "title-asc",
    ];
    setSortBy(
      validSortOptions.includes(savedSort as ProductSortOption)
        ? (savedSort as ProductSortOption)
        : "newest"
    );
    setLoadedSortKey(sortStorageKey);
  }, [sortStorageKey]);

  const handleSortChange = (nextSort: ProductSortOption) => {
    setSortBy(nextSort);
    if (typeof window !== "undefined") {
      storage.setSessionItem(sortStorageKey, nextSort);
    }
  };

  const sortSelect = (
    <Select
      aria-label="Sort products"
      className="text-light-text dark:text-dark-text w-full shrink-0 sm:w-[180px]"
      selectedKeys={[sortBy]}
      onChange={(event) => {
        if (event.target.value) {
          handleSortChange(event.target.value as ProductSortOption);
        }
      }}
    >
      <SelectItem key="newest">Newest</SelectItem>
      <SelectItem key="oldest">Oldest</SelectItem>
      <SelectItem key="price-asc">Price: Low to High</SelectItem>
      <SelectItem key="price-desc">Price: High to Low</SelectItem>
      <SelectItem key="title-asc">Name: A–Z</SelectItem>
    </Select>
  );

  const { isOpen, onOpen, onClose } = useDisclosure();

  const [wotFilter, setWotFilter] = useState(false);

  const [filteredProducts, setFilteredProducts] = useState<ProductData[]>([]);
  const [showRawEventModal, setShowRawEventModal] = useState(false);
  const [showEventIdModal, setShowEventIdModal] = useState(false);

  const [isFetchingFollows, setIsFetchingFollows] = useState(false);

  const [categories, setCategories] = useState([""]);

  const reviewsContext = useContext(ReviewsContext);
  const shopMapContext = useContext(ShopMapContext);
  const followsContext = useContext(FollowsContext);
  const reportsContext = useContext(ReportsContext);
  const productEventContext = useContext(ProductContext);
  const profileMapContext = useContext(ProfileMapContext);

  // This page stays mounted between shops, so read everything about the open
  // shop from its pubkey. Copies in state would show up on the next shop.
  const shopProfile: ShopProfile | undefined =
    shopMapContext.shopData.get(focusedPubkey);
  const shopBannerURL = shopProfile?.content.ui?.banner ?? "";
  const shopAbout = shopProfile?.content.about ?? "";
  const rawEvent = shopProfile?.event;
  const productReviewMap = reviewsContext.productReviewsData.get(focusedPubkey);
  const merchantScores =
    reviewsContext.merchantReviewsData.get(focusedPubkey) ?? [];
  const merchantReview =
    merchantScores.length > 0
      ? merchantScores.reduce((a, b) => a + b, 0) / merchantScores.length
      : 0;
  const merchantQuality =
    merchantScores.length > 0 ? getMerchantQuality(merchantReview) : "";

  const { pubkey: userPubkey, isLoggedIn: loggedIn } =
    useContext(SignerContext);
  const {
    isFollowing: isFollowingFocusedPubkey,
    isLoading: isFollowActionLoading,
    toggle: handleFollowToggle,
  } = useFollowToggle(focusedPubkey, { onRequireSignIn: onOpen });
  const {
    sellerNpub,
    copiedShareUrl,
    copiedNpub,
    handleShareStorefront,
    handleCopyNpub,
  } = useStorefrontShare(focusedPubkey);

  const renderStorefrontShareButtons = (variant: "banner" | "compact") => {
    const buttonClassName =
      variant === "banner"
        ? "text-light-text dark:text-dark-text dark:hover:text-accent-dark-text bg-transparent text-lg hover:text-purple-700 sm:text-xl"
        : "text-light-text dark:text-dark-text";
    const buttonVariant = variant === "banner" ? "light" : "flat";
    const buttonSize = variant === "banner" ? "md" : "sm";

    return (
      <>
        <Button
          aria-label="Share storefront"
          size={buttonSize}
          variant={buttonVariant}
          className={buttonClassName}
          startContent={
            copiedShareUrl ? (
              <CheckIcon className="h-4 w-4 text-green-500" />
            ) : (
              <ShareIcon className="h-4 w-4" />
            )
          }
          onPress={handleShareStorefront}
        >
          {copiedShareUrl ? "Copied!" : "Share"}
        </Button>
        {sellerNpub && (
          <Button
            aria-label="Copy seller npub"
            size={buttonSize}
            variant={buttonVariant}
            className={buttonClassName}
            startContent={
              copiedNpub ? (
                <CheckIcon className="h-4 w-4 text-green-500" />
              ) : (
                <ClipboardIcon className="h-4 w-4" />
              )
            }
            onPress={handleCopyNpub}
          >
            {copiedNpub ? "Copied npub!" : "Copy npub"}
          </Button>
        )}
      </>
    );
  };
  const directFollowPubkeys = useMemo(
    () => followsContext.directFollowList,
    [followsContext.directFollowList]
  );
  const reportSummaries = useMemo(
    () =>
      summarizeReportEvents({
        reportEvents: reportsContext.reportEvents,
        directFollowPubkeys,
        userPubkey,
      }),
    [reportsContext.reportEvents, directFollowPubkeys, userPubkey]
  );
  const profileReportSignal = getProfileReportSignal(
    focusedPubkey,
    reportSummaries
  );
  const profileReportLabel = getReportModerationLabel(
    profileReportSignal,
    "profile"
  );

  const searchBarRef = useRef<HTMLDivElement>(null);
  const hasTrustGraph =
    Boolean(loggedIn) &&
    !followsContext.isLoading &&
    followsContext.firstDegreeFollowsLength > 0;

  useEffect(() => {
    const slug = normalizeNpub(router.query.npub);

    // Going back to /marketplace leaves the shop that was open.
    if (!slug) {
      setFocusedPubkey("");
      setSelectedSection("");
      return;
    }

    const pubkey = findShopPubkey(slug, profileMapContext.profileData);

    if (pubkey) {
      setFocusedPubkey(pubkey);
      setSelectedSection("shop");
    }
  }, [router.query.npub, profileMapContext.profileData]);

  useEffect(() => {
    const currentSlug = normalizeNpub(router.query.npub);

    if (!focusedPubkey || profileMapContext.isLoading || !currentSlug) return;

    // Right after moving to another shop, focusedPubkey is still the previous
    // one. Rewriting the URL for it would send the buyer back there.
    const urlPubkey = findShopPubkey(
      currentSlug,
      profileMapContext.profileData
    );
    if (urlPubkey && urlPubkey !== focusedPubkey) return;

    const canonicalSlug = getProfileSlug(
      focusedPubkey,
      profileMapContext.profileData
    );

    if (canonicalSlug && currentSlug !== canonicalSlug) {
      router.replace(`/marketplace/${canonicalSlug}`, undefined, {
        shallow: true,
      });
    }
  }, [
    focusedPubkey,
    profileMapContext.isLoading,
    profileMapContext.profileData,
    router.query.npub,
  ]);

  useEffect(() => {
    setIsFetchingFollows(followsContext.isLoading);
  }, [followsContext.isLoading]);

  useEffect(() => {
    if (!hasTrustGraph && wotFilter) {
      setWotFilter(false);
    }
  }, [hasTrustGraph, wotFilter]);

  const handleFilteredProductsChange = (products: ProductData[]) => {
    setFilteredProducts(products);
  };

  const handleSendMessage = (pubkeyToOpenChatWith: string) => {
    if (loggedIn) {
      router.push({
        pathname: "/orders",
        query: { pk: nip19.npubEncode(pubkeyToOpenChatWith), isInquiry: true },
      });
    } else {
      onOpen();
    }
  };

  const handleAddNewListing = () => {
    if (loggedIn) {
      router.push("/my-listings?addNewListing");
    } else {
      onOpen();
    }
  };

  const getProductHref = (product: ProductData) => {
    if (product.d === "zapsnag" || product.categories?.includes("zapsnag")) {
      return `/listing/${product.id}`;
    }

    const allParsed = productEventContext.productEvents
      .filter((e: Event) => e.kind !== 1)
      .map((e: Event) => parseTags(e))
      .filter((p: ProductData | undefined): p is ProductData => !!p);

    const slug = getListingSlug(product, allParsed);
    if (slug) {
      return `/listing/${slug}`;
    }

    return `/listing/${product.id}`;
  };

  const handleTitleClick = (product: ProductData) => {
    router.push(getProductHref(product));
  };

  const renderProductScores = () => {
    return (
      <div className="space-y-4">
        {filteredProducts.map((product) => {
          const productReviews = product.d
            ? productReviewMap?.get(product.d)
            : undefined;
          const isExpired = product.expiration
            ? Date.now() / 1000 > product.expiration
            : false;

          if (!productReviews || productReviews.size === 0) return null;

          return (
            <div key={product.id} className="mt-4 p-4 pt-4">
              <h3 className="text-light-text dark:text-dark-text mb-3 text-lg font-semibold">
                <div
                  onClick={() => handleTitleClick(product)}
                  className="cursor-pointer hover:underline"
                >
                  {product.title}
                  {isExpired && (
                    <Chip
                      color="warning"
                      size="sm"
                      variant="flat"
                      className="ml-2"
                    >
                      Outdated
                    </Chip>
                  )}
                </div>
              </h3>
              <div className="space-y-3">
                {Array.from(productReviews.entries()).map(
                  ([reviewerPubkey, reviewData]) => (
                    <div
                      key={reviewerPubkey}
                      className="rounded-lg border-2 border-black p-3 dark:border-white"
                    >
                      <div className="mb-2 flex items-center gap-2">
                        <ProfileWithDropdown
                          pubkey={reviewerPubkey}
                          dropDownKeys={
                            reviewerPubkey === userPubkey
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
                      </div>
                      <div className="flex flex-col">
                        <div className="mb-1 flex flex-wrap gap-2">
                          {/* Same ratings as the product page: invalid
                              values dropped, and the unrated 0s of an
                              old-form review left out. */}
                          {[...getCountedRatings(reviewData).entries()].map(
                            ([category, value]) => (
                              <Chip
                                key={category}
                                className={`text-light-text dark:text-dark-text ${
                                  isThumbUp(value)
                                    ? "bg-green-500"
                                    : "bg-red-500"
                                }`}
                              >
                                {`${ratingLabel(category)}: ${
                                  isThumbUp(value) ? "👍" : "👎"
                                }`}
                              </Chip>
                            )
                          )}
                        </div>
                        {reviewData.map(([category, value], index) => {
                          if (category === "comment" && value !== "") {
                            return (
                              <p
                                key={index}
                                className="text-light-text dark:text-dark-text italic"
                              >
                                &ldquo;{value}&rdquo;
                              </p>
                            );
                          }
                          return null;
                        })}
                      </div>
                    </div>
                  )
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="mx-auto w-full">
      <AgeGateTrigger
        enabled={Boolean(focusedPubkey)}
        threshold={sellerAgeThreshold(
          productEventContext.productEvents
            .filter((event) => event.pubkey === focusedPubkey)
            .map(parseTags)
            .filter((product): product is ProductData => Boolean(product))
        )}
        sellerPubkey={focusedPubkey}
        source="store"
      />
      <div className="bg-light-bg dark:bg-dark-bg flex max-w-[100%] flex-col px-3 pb-2">
        {shopBannerURL != "" && focusedPubkey != "" ? (
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex w-full flex-col gap-2 sm:order-2 sm:w-auto sm:flex-row sm:items-center">
              <div ref={searchBarRef} className="w-full sm:w-auto">
                <Input
                  className="text-light-text dark:text-dark-text"
                  isClearable
                  placeholder="Search by name, price, or seller"
                  value={selectedSearch}
                  startContent={<MagnifyingGlassIcon height={"1em"} />}
                  endContent={
                    <Tooltip
                      content="You can also search by Nostr identifier (naddr1… or npub1…)"
                      placement="bottom"
                    >
                      <InformationCircleIcon className="h-4 w-4 cursor-default text-gray-400" />
                    </Tooltip>
                  }
                  onChange={(event) => {
                    const value = event.target.value;
                    setSelectedSearch(value);
                  }}
                  onClear={() => setSelectedSearch("")}
                />
              </div>
              {sortSelect}
            </div>

            <div className="flex flex-wrap items-center gap-1 sm:order-1">
              <Button
                className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text bg-transparent text-lg hover:text-purple-700 sm:text-xl"
                onClick={() => {
                  setSelectedCategories(new Set<string>([]));
                  setSelectedLocation("");
                  setSelectedSearch("");
                  handleSortChange("newest");
                  setSelectedSection("shop");
                }}
              >
                Shop
              </Button>
              <Button
                className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text bg-transparent text-lg hover:text-purple-700 sm:text-xl"
                onClick={() => {
                  setSelectedSection("reviews");
                }}
              >
                Reviews
              </Button>
              <Button
                className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text bg-transparent text-lg hover:text-purple-700 sm:text-xl"
                onClick={() => {
                  setSelectedSection("about");
                }}
              >
                About
              </Button>
              <Button
                className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text bg-transparent text-lg hover:text-purple-700 sm:text-xl"
                onClick={() => handleSendMessage(focusedPubkey)}
              >
                Message
              </Button>
              {focusedPubkey !== userPubkey && (
                <Button
                  className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text bg-transparent text-lg hover:text-purple-700 sm:text-xl"
                  onPress={handleFollowToggle}
                  isLoading={isFollowActionLoading}
                  isDisabled={isFollowActionLoading}
                >
                  {isFollowActionLoading
                    ? "Please sign..."
                    : isFollowingFocusedPubkey
                      ? "Unfollow"
                      : "+ Follow"}
                </Button>
              )}
              {renderStorefrontShareButtons("banner")}
              {rawEvent && (
                <Dropdown>
                  <DropdownTrigger>
                    <Button
                      isIconOnly
                      variant="light"
                      className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text hover:text-purple-700"
                    >
                      <EllipsisVerticalIcon className="h-6 w-6" />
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
                  </DropdownMenu>
                </Dropdown>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 py-3 sm:flex-row sm:items-center">
            <div
              ref={searchBarRef}
              className="my-auto flex w-full items-center justify-center self-center"
            >
              <Input
                className="text-light-text dark:text-dark-text"
                isClearable
                placeholder="Search by name, price, or seller"
                value={selectedSearch}
                startContent={<MagnifyingGlassIcon height={"1em"} />}
                endContent={
                  <Tooltip
                    content="You can also search by Nostr identifier (naddr1… or npub1…)"
                    placement="bottom"
                  >
                    <InformationCircleIcon className="h-4 w-4 cursor-default text-gray-400" />
                  </Tooltip>
                }
                onChange={(event) => {
                  const value = event.target.value;
                  setSelectedSearch(value);
                }}
                onClear={() => setSelectedSearch("")}
              />
            </div>
            <div className="my-auto flex w-full flex-row items-center justify-center gap-2 self-center">
              <Select
                aria-label="Categories"
                className="text-light-text dark:text-dark-text"
                placeholder="Categories"
                selectedKeys={selectedCategories}
                onChange={(event) => {
                  if (event.target.value === "") {
                    setSelectedCategories(new Set([]));
                  } else {
                    setSelectedCategories(
                      new Set(event.target.value.split(","))
                    );
                  }
                }}
                selectionMode="multiple"
                listboxProps={{
                  topContent: (
                    <Input
                      aria-label="Search categories"
                      className="mb-1 px-1 py-1"
                      value={categorySearch}
                      onValueChange={setCategorySearch}
                      placeholder="Search category..."
                      type="text"
                      startContent={
                        <MagnifyingGlassIcon
                          aria-hidden="true"
                          className="text-default-400 h-4 w-4"
                        />
                      }
                      onKeyDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                    />
                  ),
                }}
              >
                <SelectSection className="text-light-text dark:text-dark-text">
                  {CATEGORIES.filter((c) =>
                    c.toLowerCase().includes(categorySearch.toLowerCase())
                  ).map((category) => (
                    <SelectItem key={category}>{category}</SelectItem>
                  ))}
                </SelectSection>
              </Select>
              <LocationDropdown
                aria-label="Location"
                placeholder="Location"
                value={selectedLocation}
                onChange={(event: any) => {
                  setSelectedLocation(event.target.value);
                }}
              />
              {sortSelect}
              {!isFetchingFollows && hasTrustGraph ? (
                <ShopstrSwitch
                  wotFilter={wotFilter}
                  setWotFilter={setWotFilter}
                />
              ) : null}
            </div>
          </div>
        )}
        {focusedPubkey && !shopBannerURL && (
          <div className="flex flex-wrap items-center gap-2 pb-2">
            {renderStorefrontShareButtons("compact")}
          </div>
        )}
        {focusedPubkey && profileReportSignal.level !== "none" && (
          <div className="mt-2 flex w-full items-center gap-2 rounded-md border border-red-400/40 bg-red-500/10 px-3 py-2 text-red-600 dark:text-red-300">
            <ExclamationTriangleIcon className="h-5 w-5 shrink-0" />
            <span className="text-sm font-medium">{profileReportLabel}</span>
          </div>
        )}
      </div>
      <div className="flex">
        {focusedPubkey && shopBannerURL && shopAbout && (
          <SideShopNav
            focusedPubkey={focusedPubkey}
            categories={categories}
            setSelectedCategories={setSelectedCategories}
          />
        )}
        {((selectedSection === "shop" && focusedPubkey !== "") ||
          selectedSection === "") && (
          <DisplayProducts
            focusedPubkey={focusedPubkey}
            selectedCategories={selectedCategories}
            selectedLocation={selectedLocation}
            selectedSearch={debouncedSearch}
            sortBy={sortBy}
            isSortReady={isSortReady}
            wotFilter={wotFilter}
            setCategories={setCategories}
            onFilteredProductsChange={handleFilteredProductsChange}
            searchBarRef={searchBarRef}
          />
        )}
        {selectedSection === "about" && shopAbout && (
          <div className="text-light-text dark:text-dark-text flex w-full flex-col justify-start bg-transparent px-4 py-8">
            <h2 className="pb-2 text-2xl font-bold">About</h2>
            <p className="text-base">{shopAbout}</p>
          </div>
        )}
        {selectedSection === "reviews" && (
          <div className="text-light-text dark:text-dark-text flex w-full flex-col justify-start bg-transparent px-4 py-8">
            <h2 className="pb-2 text-2xl font-bold">Reviews</h2>
            {merchantQuality !== "" ? (
              <div className="mt-4 p-4 pt-4">
                <h3 className="text-light-text dark:text-dark-text mb-3 text-lg font-semibold">
                  Merchant Quality
                </h3>
                <Chip
                  variant="flat"
                  startContent={
                    merchantReview && merchantReview >= 0.5 ? (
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
              </div>
            ) : (
              <div className="mt-10 flex flex-grow items-center justify-center py-10">
                <div className="bg-light-fg dark:bg-dark-fg w-full max-w-xl rounded-lg p-10 text-center shadow-lg">
                  <p className="text-light-text dark:text-dark-text text-3xl font-semibold">
                    No reviews . . . yet!
                  </p>
                  <p className="text-light-text dark:text-dark-text mt-4 text-lg">
                    Seems there aren&apos;t any reviews for this shop yet.
                  </p>
                </div>
              </div>
            )}
            <p className="text-base">{renderProductScores()}</p>
          </div>
        )}
      </div>
      {router.pathname.includes("marketplace") &&
        !router.asPath.includes("npub1") && (
          <Button
            radius="full"
            className={`${SHOPSTRBUTTONCLASSNAMES} fixed right-8 bottom-24 z-50 h-16 w-16`}
            onClick={() => handleAddNewListing()}
          >
            <PlusIcon />
          </Button>
        )}
      <SignInModal isOpen={isOpen} onClose={onClose} />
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
    </div>
  );
}

export default MarketplacePage;

import { useContext, useEffect, useRef, useState, useMemo } from "react";
import Head from "next/head";
import { useRouter } from "next/router";
import { useDisclosure } from "@heroui/react";
import {
  ShoppingCartIcon,
  Bars3Icon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import {
  ShopMapContext,
  ProductContext,
  ProfileMapContext,
  ReviewsContext,
  CommunityContext,
} from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { ProfileWithDropdown } from "@/components/utility-components/profile/profile-dropdown";
import SignInModal from "@/components/sign-in/SignInModal";
import ShopstrSpinner from "@/components/utility-components/shopstr-spinner";
import {
  ShopProfile,
  StorefrontConfig,
  StorefrontColorScheme,
  StorefrontNavLink,
  StorefrontFooter,
  StorefrontPolicies,
} from "@/utils/types/types";
import { POLICY_SLUGS, getDefaultPolicies } from "@/utils/storefront-policies";
import { getNavTextColor } from "@/utils/storefront-colors";
import { getStorefrontCartQuantity } from "@/utils/storefront-cart";
import { useLocalStorageSubscription } from "@/utils/hooks/useLocalStorageSubscription";
import { nip19 } from "nostr-tools";
import { sanitizeUrl } from "@braintree/sanitize-url";
import parseTags, {
  ProductData,
} from "@/utils/parsers/product-parser-functions";
import {
  isProductDiscoverable,
  productSatisfiesPriceFilter,
} from "@/utils/parsers/product-filter-helpers";
import Link from "next/link";
import StorefrontHero from "./storefront-hero";
import StorefrontProductGrid from "./storefront-product-grid";
import SectionRenderer from "./section-renderer";
import StorefrontFooterComponent from "./storefront-footer";
import StorefrontCommunity from "./storefront-community";
import StorefrontOrders from "./storefront-orders";
import StorefrontWallet from "./storefront-wallet";
import StorefrontMyListings from "./storefront-my-listings";
import StorefrontOrderConfirmation from "./storefront-order-confirmation";
import StorefrontPolicyPage from "./storefront-policy-page";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import {
  getShopstrHandoffHref,
  isExternalStorefrontHref,
  sanitizeStorefrontNavHref,
  ShopstrHandoff,
} from "@/utils/storefront-links";
import { getShopstrOrigin } from "@/utils/storefront-domains";
import { ShopstrHandoffContext } from "./shopstr-handoff-context";

const DEFAULT_COLORS: StorefrontColorScheme = {
  primary: "#a438ba",
  secondary: "#f5f5f5",
  accent: "#a655f7",
  background: "#e8e8e8",
  text: "#212121",
};

interface StorefrontLayoutProps {
  shopPubkey: string;
  currentPage?: string;
  customDomainPath?: string;
  initialSlug?: string;
  initialShopConfig?: Record<string, unknown> | null;
  initialCreatedAt?: number;
}

function getCustomDomainPage(path: string, shopSlug: string): string | null {
  const pathname = path.replace(/\/$/, "");
  const shopPath = `/shop/${shopSlug}`;
  if (path === "/" || (shopSlug && pathname === shopPath)) return "";

  // Existing storefront links include the shop prefix.
  const subpath =
    shopSlug && pathname.startsWith(`${shopPath}/`)
      ? pathname.slice(shopPath.length)
      : pathname;
  const encodedPage = /^\/([^/]+)$/.exec(subpath)?.[1];
  if (!encodedPage) return null;

  try {
    const page = decodeURIComponent(encodedPage);
    return /[/\\]/.test(page) ? null : page;
  } catch {
    return null;
  }
}

export default function StorefrontLayout({
  shopPubkey,
  currentPage: shopRoutePage,
  customDomainPath,
  initialSlug,
  initialShopConfig,
  initialCreatedAt = 0,
}: StorefrontLayoutProps) {
  const shopMapContext = useContext(ShopMapContext);
  const productContext = useContext(ProductContext);
  const profileContext = useContext(ProfileMapContext);
  const reviewsContext = useContext(ReviewsContext);
  const communityContext = useContext(CommunityContext);
  const { isLoggedIn, pubkey: userPubkey } = useContext(SignerContext);
  const router = useRouter();
  const { isOpen, onOpen, onClose } = useDisclosure();

  const [shop, setShop] = useState<ShopProfile | undefined>();
  const [storefront, setStorefront] = useState<StorefrontConfig>({});
  const [colors, setColors] = useState<StorefrontColorScheme>(DEFAULT_COLORS);
  const cartQuantity = useLocalStorageSubscription(
    STORAGE_KEYS.CART,
    () => getStorefrontCartQuantity(shopPubkey),
    0,
    [shopPubkey]
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Track the created_at of the DB-seeded config so the relay override
  // cannot replace it with a stale older event.
  const dbCreatedAtRef = useRef<number>(initialCreatedAt);

  // Seed colors, storefront config, and basic shop info immediately from the
  // fast DB lookup result — no relay wait needed.
  useEffect(() => {
    if (!initialShopConfig) return;
    const cfg = initialShopConfig as Record<string, unknown>;
    const sf = cfg.storefront as StorefrontConfig | undefined;
    if (sf) {
      setStorefront(sf);
      if (sf.colorScheme) {
        setColors({ ...DEFAULT_COLORS, ...sf.colorScheme });
      }
    }
    // Also hydrate the shop state so name/about/picture render before relay loads
    setShop({
      pubkey: shopPubkey,
      content: cfg as any,
      created_at: initialCreatedAt || 0,
    });
    // Record the DB event timestamp so we can guard the relay override below
    dbCreatedAtRef.current = initialCreatedAt || 0;
  }, [initialShopConfig, initialCreatedAt, shopPubkey]);

  // Override with full context data once the relay fetch completes —
  // but only when the relay event is at least as recent as the DB row we
  // already applied (prevents an older relay event from clobbering newer
  // colors that were just saved).
  useEffect(() => {
    if (shopPubkey && shopMapContext.shopData.has(shopPubkey)) {
      const shopData = shopMapContext.shopData.get(shopPubkey);
      if (shopData) {
        // Only override if relay data is as fresh or fresher than the DB seed
        if (shopData.created_at < dbCreatedAtRef.current) return;
        setShop(shopData);
        if (shopData.content.storefront) {
          setStorefront(shopData.content.storefront);
          if (shopData.content.storefront.colorScheme) {
            setColors({
              ...DEFAULT_COLORS,
              ...shopData.content.storefront.colorScheme,
            });
          }
        }
      }
    }
  }, [shopPubkey, shopMapContext.shopData]);

  useEffect(() => {
    document.body.classList.add("sf-active");
    const vars: Record<string, string> = {
      "--sf-primary": colors.primary,
      "--sf-secondary": colors.secondary,
      "--sf-accent": colors.accent,
      "--sf-bg": colors.background,
      "--sf-text": colors.text,
    };
    for (const [k, v] of Object.entries(vars)) {
      document.body.style.setProperty(k, v);
    }
    return () => {
      document.body.classList.remove("sf-active");
      for (const k of Object.keys(vars)) {
        document.body.style.removeProperty(k);
      }
    };
  }, [colors]);

  const shopSlug = storefront.shopSlug || initialSlug || "";
  const isCustomDomain = customDomainPath !== undefined;
  const builtInPage = isCustomDomain ? undefined : shopRoutePage;
  const currentPage = isCustomDomain
    ? getCustomDomainPage(customDomainPath, shopSlug)
    : shopRoutePage;
  const isCustomDomainSubpage = isCustomDomain && currentPage !== "";
  const isWaitingForShopProfile =
    !shop &&
    (initialShopConfig != null ||
      shopMapContext.isLoading ||
      shopMapContext.shopData.has(shopPubkey));
  const navTextColor = getNavTextColor(colors.secondary);

  // Custom domains only serve the storefront itself. Products, the cart,
  // checkout and orders run on the Shopstr domain so that shopper sign-in
  // data never lives in storage on a merchant-controlled origin.
  const shopstrHandoff: ShopstrHandoff | null = useMemo(
    () =>
      isCustomDomain
        ? { origin: getShopstrOrigin(), shopSlug, sellerPubkey: shopPubkey }
        : null,
    [isCustomDomain, shopSlug, shopPubkey]
  );
  const cartHandoffHref = getShopstrHandoffHref("/cart", shopstrHandoff);

  useEffect(() => {
    if (shopPubkey) {
      storage.setSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY, shopPubkey);
      storage.setItem(STORAGE_KEYS.SF_SELLER_PUBKEY, shopPubkey);
    }
    if (shopSlug) {
      storage.setSessionItem(STORAGE_KEYS.SF_SHOP_SLUG, shopSlug);
      storage.setItem(STORAGE_KEYS.SF_SHOP_SLUG, shopSlug);
    }
  }, [shopPubkey, shopSlug]);

  const sellerProducts = useMemo(() => {
    if (!shopPubkey || !productContext.productEvents.length) return [];
    return productContext.productEvents
      .filter((event) => event.pubkey === shopPubkey)
      .map(parseTags)
      .filter((p: ProductData | undefined): p is ProductData => p !== undefined)
      .filter(productSatisfiesPriceFilter);
  }, [shopPubkey, productContext.productEvents]);

  const productCount = sellerProducts.filter(isProductDiscoverable).length;
  const profile = profileContext.profileData.get(shopPubkey);
  const shopName = shop?.content?.name || profile?.content?.name || "Shop";
  const shopAbout = shop?.content?.about || profile?.content?.about || "";
  const bannerUrl = shop?.content?.ui?.banner || "";
  const pictureUrl =
    shop?.content?.ui?.picture || profile?.content?.picture || "";

  const [bannerError, setBannerError] = useState(false);
  const [pictureError, setPictureError] = useState(false);

  useEffect(() => {
    setBannerError(false);
  }, [bannerUrl]);

  useEffect(() => {
    setPictureError(false);
  }, [pictureUrl]);

  const safeBannerUrl = bannerUrl ? sanitizeUrl(bannerUrl) : "";
  const showBanner = Boolean(
    safeBannerUrl && safeBannerUrl !== "about:blank" && !bannerError
  );
  const safePictureUrl = pictureUrl ? sanitizeUrl(pictureUrl) : "";
  const canShowPicture = Boolean(
    safePictureUrl && safePictureUrl !== "about:blank" && !pictureError
  );
  const shopInitial = (Array.from(shopName.trim())[0] ?? "").toUpperCase();

  const fontHeading = storefront.fontHeading || "";
  const fontBody = storefront.fontBody || "";
  const googleFontsUrl = buildGoogleFontsUrl(fontHeading, fontBody);

  const hasNav = storefront.navLinks && storefront.navLinks.length > 0;
  const hasFooter = !!storefront.footer;

  const customPage = currentPage
    ? storefront.pages?.find((page) => page.slug === currentPage)
    : undefined;
  const activeSections = useMemo(() => {
    const sections =
      customPage?.sections ??
      (isCustomDomainSubpage ? [] : storefront.sections);
    return sections?.filter((section) => section.enabled !== false) ?? [];
  }, [customPage, isCustomDomainSubpage, storefront.sections]);

  const policyPageData = useMemo(() => {
    if (!currentPage) return null;
    const footerPolicies = storefront.footer?.policies || {};
    const defaults = getDefaultPolicies(shopName);
    const policyKeys = Object.keys(
      POLICY_SLUGS
    ) as (keyof StorefrontPolicies)[];
    const matchedKey = policyKeys.find((k) => POLICY_SLUGS[k] === currentPage);
    if (!matchedKey) return null;
    const policy = footerPolicies[matchedKey] || defaults[matchedKey];
    if (!policy || !policy.enabled) return null;
    return policy;
  }, [currentPage, storefront.footer?.policies, shopName]);

  const layout = storefront.productLayout || "grid";
  const landingStyle = storefront.landingPageStyle || "hero";

  const merchantReviewData = reviewsContext.merchantReviewsData.get(shopPubkey);
  const reviewCount = merchantReviewData ? merchantReviewData.length : 0;

  const showCommunity = !!storefront.showCommunityPage;
  const showWallet = !!storefront.showWalletPage;
  const isShopOwner = isLoggedIn && userPubkey === shopPubkey;

  const sellerNpub = useMemo(() => {
    try {
      return nip19.npubEncode(shopPubkey);
    } catch {
      return "";
    }
  }, [shopPubkey]);

  const contactNavLink: StorefrontNavLink | null = useMemo(() => {
    if (storefront.contactEmail)
      return { label: "Contact", href: `mailto:${storefront.contactEmail}` };
    if (sellerNpub)
      return {
        label: "Contact",
        href: `orders?pk=${sellerNpub}&isInquiry=true`,
        isPage: true,
      };
    return null;
  }, [storefront.contactEmail, sellerNpub]);

  const sellerCommunity = useMemo(() => {
    if (!showCommunity || !shopPubkey) return null;
    for (const c of communityContext.communities.values()) {
      if (c.pubkey === shopPubkey) return c;
    }
    return null;
  }, [showCommunity, shopPubkey, communityContext.communities]);

  const defaultNavLinks: StorefrontNavLink[] = useMemo(() => {
    let links: StorefrontNavLink[] = hasNav
      ? [...storefront.navLinks!]
      : [{ label: "Shop", href: "" }];
    if (!isShopOwner) {
      links = links.filter(
        (l) => l.href !== "my-listings" && l.href !== "/my-listings"
      );
    }
    const alreadyHasOrders = links.some(
      (l) => l.href === "orders" || l.href === "/orders"
    );
    if (!alreadyHasOrders) {
      links.push({ label: "Orders", href: "orders", isPage: true });
    }
    if (isShopOwner) {
      const alreadyHasListings = links.some(
        (l) => l.href === "my-listings" || l.href === "/my-listings"
      );
      if (!alreadyHasListings) {
        links.push({ label: "My Listings", href: "my-listings", isPage: true });
      }
    }
    if (showWallet) {
      const alreadyHasWallet = links.some(
        (l) => l.href === "wallet" || l.href === "/wallet"
      );
      if (!alreadyHasWallet) {
        links.push({ label: "Wallet", href: "wallet", isPage: true });
      }
    }
    if (showCommunity) {
      const alreadyHas = links.some(
        (l) => l.href === "community" || l.href === "/community"
      );
      if (!alreadyHas) {
        links.push({ label: "Community", href: "community", isPage: true });
      }
    }
    if (contactNavLink) {
      const alreadyHasContact = links.some(
        (l) => l.label?.toLowerCase() === "contact"
      );
      if (!alreadyHasContact) {
        links.push(contactNavLink);
      }
    }
    return links;
  }, [
    hasNav,
    storefront.navLinks,
    showCommunity,
    showWallet,
    isShopOwner,
    contactNavLink,
  ]);

  const cssVars = {
    "--sf-primary": colors.primary,
    "--sf-secondary": colors.secondary,
    "--sf-accent": colors.accent,
    "--sf-bg": colors.background,
    "--sf-text": colors.text,
    "--sf-nav-text": navTextColor,
  } as React.CSSProperties;

  const fontStyles = {
    ...(fontHeading
      ? { "--font-heading": `'${fontHeading}', sans-serif` }
      : {}),
    ...(fontBody ? { "--font-body": `'${fontBody}', sans-serif` } : {}),
  } as React.CSSProperties;

  const defaultFooter: StorefrontFooter = hasFooter
    ? storefront.footer!
    : { showPoweredBy: true };

  const homeHref = isCustomDomain
    ? "/"
    : shopSlug
      ? `/shop/${shopSlug}`
      : "/marketplace";

  const cartButtonContent = (
    <>
      <ShoppingCartIcon className="h-5 w-5" />
      {cartQuantity > 0 && (
        <span
          className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold"
          style={{
            backgroundColor: colors.primary,
            color: colors.secondary,
          }}
        >
          {cartQuantity}
        </span>
      )}
    </>
  );

  const themedCss = `
    body.sf-active [data-overlay-container] .border-black { border-color: var(--sf-secondary) !important; }
    body.sf-active [data-overlay-container] .bg-white { background-color: var(--sf-bg) !important; }
    body.sf-active [data-overlay-container] .text-black { color: var(--sf-text) !important; }
    body.sf-active [data-overlay-container] .bg-primary-yellow { background-color: var(--sf-primary) !important; }
    body.sf-active [data-overlay-container] .bg-primary-blue { background-color: var(--sf-secondary) !important; }
    body.sf-active [data-overlay-container] .border-primary-yellow { border-color: var(--sf-primary) !important; }
    body.sf-active [data-overlay-container] .font-heading { font-family: var(--font-heading, inherit); }
    body.sf-active [data-overlay-container] .font-body { font-family: var(--font-body, inherit); }
    body.sf-active nav .text-light-text { color: var(--sf-nav-text) !important; }
  `;

  return (
    <ShopstrHandoffContext.Provider value={shopstrHandoff}>
      <Head>
        <title>{shopName}</title>
        {googleFontsUrl && (
          <>
            <link rel="preconnect" href="https://fonts.googleapis.com" />
            <link
              rel="preconnect"
              href="https://fonts.gstatic.com"
              crossOrigin="anonymous"
            />
            <link href={googleFontsUrl} rel="stylesheet" />
          </>
        )}
        <style>{`
          .font-heading { font-family: var(--font-heading, inherit); }
          .font-body { font-family: var(--font-body, inherit); }
        `}</style>
        <style>{themedCss}</style>
      </Head>
      <div
        className="min-h-screen"
        style={{
          ...cssVars,
          ...fontStyles,
          backgroundColor: "var(--sf-bg)",
          color: "var(--sf-text)",
        }}
      >
        <nav
          className="fixed top-0 right-0 left-0 z-50 border-b"
          style={{
            backgroundColor: colors.secondary,
            borderColor: colors.primary + "33",
          }}
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-2 md:px-6">
            <Link href={homeHref} className="flex items-center gap-2">
              {canShowPicture && (
                <img
                  src={safePictureUrl}
                  alt={shopName}
                  className="h-8 w-8 rounded-full object-cover"
                  onError={() => setPictureError(true)}
                />
              )}
              <span
                className="font-heading text-lg font-bold"
                style={{ color: navTextColor }}
              >
                {shopName}
              </span>
            </Link>

            {defaultNavLinks.length > 0 && (
              <div className="hidden items-center gap-1 lg:flex">
                {defaultNavLinks.map((link, idx) => {
                  const navHref = sanitizeStorefrontNavHref(
                    link,
                    shopSlug,
                    homeHref
                  );
                  const handoffHref = getShopstrHandoffHref(
                    navHref,
                    shopstrHandoff
                  );
                  const href = handoffHref ?? navHref;
                  const isActive = currentPage
                    ? link.href === currentPage
                    : link.href === "" || link.href === "/";
                  const linkStyle = {
                    color: isActive ? colors.primary : navTextColor + "CC",
                  };
                  const linkClass =
                    "rounded-md px-3 py-2 text-sm font-medium transition-colors";
                  if (handoffHref) {
                    return (
                      <a
                        key={idx}
                        href={href}
                        className={linkClass}
                        style={linkStyle}
                      >
                        {link.label}
                      </a>
                    );
                  }
                  if (isExternalStorefrontHref(href)) {
                    return (
                      <a
                        key={idx}
                        href={href}
                        target={href.startsWith("http") ? "_blank" : undefined}
                        rel={
                          href.startsWith("http")
                            ? "noopener noreferrer"
                            : undefined
                        }
                        className={linkClass}
                        style={linkStyle}
                      >
                        {link.label}
                      </a>
                    );
                  }
                  return (
                    <Link
                      key={idx}
                      href={href}
                      className={linkClass}
                      style={linkStyle}
                    >
                      {link.label}
                    </Link>
                  );
                })}
              </div>
            )}

            <div className="flex items-center gap-2">
              {cartHandoffHref ? (
                <a
                  href={cartHandoffHref}
                  aria-label="Cart"
                  className="relative rounded-md p-2 transition-colors"
                  style={{ color: navTextColor }}
                >
                  {cartButtonContent}
                </a>
              ) : (
                <button
                  onClick={() => router.push("/cart")}
                  aria-label="Cart"
                  className="relative rounded-md p-2 transition-colors"
                  style={{ color: navTextColor }}
                >
                  {cartButtonContent}
                </button>
              )}

              <div className="hidden md:flex">
                {isLoggedIn && userPubkey ? (
                  <ProfileWithDropdown
                    pubkey={userPubkey}
                    baseClassname="flex-shrink-0 hover:bg-opacity-80 rounded-3xl hover:scale-105 hover:shadow-lg"
                    dropDownKeys={[
                      "shop_profile",
                      "user_profile",
                      "settings",
                      "logout",
                    ]}
                    nameClassname="lg:block"
                  />
                ) : (
                  <button
                    onClick={onOpen}
                    className="rounded-md px-4 py-1.5 text-sm font-medium transition-colors"
                    style={{
                      backgroundColor: colors.primary,
                      color: colors.secondary,
                    }}
                  >
                    Sign In
                  </button>
                )}
              </div>

              <button
                className="flex h-8 w-8 items-center justify-center rounded md:hidden"
                onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                style={{ color: navTextColor }}
              >
                {mobileMenuOpen ? (
                  <XMarkIcon className="h-6 w-6" />
                ) : (
                  <Bars3Icon className="h-6 w-6" />
                )}
              </button>
            </div>
          </div>

          {mobileMenuOpen && (
            <div
              className="border-t md:hidden"
              style={{
                backgroundColor: colors.secondary,
                borderColor: colors.primary + "22",
              }}
            >
              {defaultNavLinks.length > 0 &&
                defaultNavLinks.map((link, idx) => {
                  const navHref = sanitizeStorefrontNavHref(
                    link,
                    shopSlug,
                    homeHref
                  );
                  const handoffHref = getShopstrHandoffHref(
                    navHref,
                    shopstrHandoff
                  );
                  const href = handoffHref ?? navHref;
                  const mobileClass = "block px-6 py-3 text-sm font-medium";
                  const mobileStyle = { color: navTextColor + "CC" };
                  if (handoffHref) {
                    return (
                      <a
                        key={idx}
                        href={href}
                        className={mobileClass}
                        style={mobileStyle}
                        onClick={() => setMobileMenuOpen(false)}
                      >
                        {link.label}
                      </a>
                    );
                  }
                  if (isExternalStorefrontHref(href)) {
                    return (
                      <a
                        key={idx}
                        href={href}
                        target={href.startsWith("http") ? "_blank" : undefined}
                        rel={
                          href.startsWith("http")
                            ? "noopener noreferrer"
                            : undefined
                        }
                        className={mobileClass}
                        style={mobileStyle}
                        onClick={() => setMobileMenuOpen(false)}
                      >
                        {link.label}
                      </a>
                    );
                  }
                  return (
                    <Link
                      key={idx}
                      href={href}
                      className={mobileClass}
                      style={mobileStyle}
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      {link.label}
                    </Link>
                  );
                })}
              {isLoggedIn && userPubkey ? (
                <div className="px-4 py-3">
                  <ProfileWithDropdown
                    pubkey={userPubkey}
                    baseClassname="flex-shrink-0 hover:bg-opacity-80 rounded-3xl"
                    dropDownKeys={[
                      "shop_profile",
                      "user_profile",
                      "settings",
                      "logout",
                    ]}
                    nameClassname=""
                  />
                </div>
              ) : (
                <button
                  onClick={() => {
                    onOpen();
                    setMobileMenuOpen(false);
                  }}
                  className="block w-full px-6 py-3 text-left text-sm font-medium"
                  style={{ color: navTextColor + "CC" }}
                >
                  Sign In
                </button>
              )}
            </div>
          )}
        </nav>

        {isCustomDomainSubpage && isWaitingForShopProfile ? (
          <div className="flex min-h-screen items-center justify-center pt-14">
            <ShopstrSpinner />
          </div>
        ) : builtInPage === "order-confirmation" ? (
          <div className="pt-14">
            <StorefrontOrderConfirmation
              colors={colors}
              shopName={shopName}
              shopSlug={shopSlug}
              shopPubkey={shopPubkey}
            />
          </div>
        ) : builtInPage === "my-listings" ? (
          <div className="pt-14">
            <StorefrontMyListings shopPubkey={shopPubkey} colors={colors} />
          </div>
        ) : builtInPage === "orders" ? (
          <div className="pt-14">
            <StorefrontOrders colors={colors} />
          </div>
        ) : builtInPage === "wallet" ? (
          <div className="pt-14">
            {showWallet ? (
              <StorefrontWallet colors={colors} />
            ) : (
              <div className="flex min-h-screen flex-col items-center justify-center py-24 text-center">
                <h2
                  className="font-heading text-2xl font-bold"
                  style={{ color: colors.text }}
                >
                  Page Not Found
                </h2>
                <p
                  className="mt-2 text-sm"
                  style={{ color: colors.text + "99" }}
                >
                  This page doesn&apos;t exist.
                </p>
              </div>
            )}
          </div>
        ) : builtInPage === "community" ? (
          <div className="pt-14">
            {showCommunity ? (
              <StorefrontCommunity
                shopPubkey={shopPubkey}
                community={sellerCommunity}
                colors={colors}
                isLoading={communityContext.isLoading}
              />
            ) : (
              <div className="flex min-h-screen flex-col items-center justify-center py-24 text-center">
                <h2
                  className="font-heading text-2xl font-bold"
                  style={{ color: colors.text }}
                >
                  Page Not Found
                </h2>
                <p
                  className="mt-2 text-sm"
                  style={{ color: colors.text + "99" }}
                >
                  This page doesn&apos;t exist.
                </p>
              </div>
            )}
          </div>
        ) : policyPageData ? (
          <div className="pt-14">
            <StorefrontPolicyPage policy={policyPageData} colors={colors} />
          </div>
        ) : customPage || activeSections.length > 0 ? (
          <div className="pt-14">
            {activeSections.map((section) => (
              <SectionRenderer
                key={section.id}
                section={section}
                colors={colors}
                shopName={shopName}
                shopPicture={pictureUrl}
                shopPubkey={shopPubkey}
                products={sellerProducts}
              />
            ))}
          </div>
        ) : isCustomDomainSubpage ? (
          <div className="flex min-h-screen flex-col items-center justify-center py-24 text-center">
            <h2 className="font-heading text-2xl font-bold">Page Not Found</h2>
            <Link href={homeHref} className="mt-2 text-sm underline">
              Back to Shop
            </Link>
          </div>
        ) : (
          <>
            {landingStyle === "hero" && (
              <div className="pt-14">
                <StorefrontHero
                  shopName={shopName}
                  shopAbout={shopAbout}
                  bannerUrl={bannerUrl}
                  pictureUrl={pictureUrl}
                  colors={colors}
                  productCount={productCount}
                  reviewCount={reviewCount}
                />
              </div>
            )}

            {landingStyle === "classic" && (
              <div className="pt-14">
                {showBanner && (
                  <div className="w-full">
                    <img
                      src={safeBannerUrl}
                      alt={`${shopName} Banner`}
                      className="h-[200px] w-full object-cover md:h-[280px]"
                      onError={() => setBannerError(true)}
                    />
                  </div>
                )}
                <div
                  className="border-b px-6 py-8"
                  style={{ borderColor: colors.primary + "33" }}
                >
                  <div className="mx-auto flex max-w-6xl items-center gap-6">
                    {canShowPicture ? (
                      <img
                        src={safePictureUrl}
                        alt={shopName}
                        className="h-20 w-20 rounded-full border-4 object-cover"
                        style={{ borderColor: colors.primary }}
                        onError={() => setPictureError(true)}
                      />
                    ) : (
                      pictureUrl &&
                      shopInitial && (
                        <div
                          role="img"
                          aria-label={shopName}
                          className="flex h-20 w-20 items-center justify-center rounded-full border-4 text-2xl font-bold"
                          style={{
                            borderColor: colors.primary,
                            backgroundColor: colors.primary + "22",
                            color: "var(--sf-text)",
                          }}
                        >
                          {shopInitial}
                        </div>
                      )
                    )}
                    <div>
                      <h1
                        className="font-heading text-3xl font-bold"
                        style={{ color: "var(--sf-text)" }}
                      >
                        {shopName}
                      </h1>
                      {shopAbout && (
                        <p className="font-body mt-2 max-w-2xl opacity-70">
                          {shopAbout}
                        </p>
                      )}
                      <div className="mt-2 flex items-center gap-3 text-sm opacity-60">
                        <span>{productCount} products</span>
                        {reviewCount > 0 && <span>{reviewCount} reviews</span>}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {landingStyle === "minimal" && (
              <div className="px-6 pt-20 pb-4">
                <div className="mx-auto max-w-6xl">
                  <div className="flex items-center gap-4">
                    {canShowPicture ? (
                      <img
                        src={safePictureUrl}
                        alt={shopName}
                        className="h-12 w-12 rounded-full object-cover"
                        style={{ borderColor: colors.primary }}
                        onError={() => setPictureError(true)}
                      />
                    ) : (
                      pictureUrl &&
                      shopInitial && (
                        <div
                          role="img"
                          aria-label={shopName}
                          className="flex h-12 w-12 items-center justify-center rounded-full border-2 text-lg font-bold"
                          style={{
                            borderColor: colors.primary,
                            backgroundColor: colors.primary + "22",
                            color: "var(--sf-text)",
                          }}
                        >
                          {shopInitial}
                        </div>
                      )
                    )}
                    <h1
                      className="font-heading text-2xl font-bold"
                      style={{ color: "var(--sf-text)" }}
                    >
                      {shopName}
                    </h1>
                  </div>
                </div>
              </div>
            )}

            <div
              className={`mx-auto max-w-6xl px-4 py-8 md:px-6 ${
                landingStyle !== "minimal" ? "" : "pt-4"
              }`}
            >
              <StorefrontProductGrid
                products={sellerProducts}
                layout={layout}
                colors={colors}
              />
            </div>
          </>
        )}

        <StorefrontFooterComponent
          footer={defaultFooter}
          colors={colors}
          shopName={shopName}
          shopSlug={shopSlug}
        />
      </div>
      <SignInModal isOpen={isOpen} onClose={onClose} />
    </ShopstrHandoffContext.Provider>
  );
}

function buildGoogleFontsUrl(
  fontHeading: string,
  fontBody: string
): string | null {
  const GOOGLE_FONT_OPTIONS = [
    "Inter",
    "Roboto",
    "Open Sans",
    "Lato",
    "Montserrat",
    "Poppins",
    "Playfair Display",
    "Merriweather",
    "Raleway",
    "Nunito",
    "Oswald",
    "Source Sans 3",
    "PT Serif",
    "Bitter",
    "Crimson Text",
  ];
  const fonts = new Set<string>();
  if (fontHeading && GOOGLE_FONT_OPTIONS.includes(fontHeading))
    fonts.add(fontHeading);
  if (fontBody && GOOGLE_FONT_OPTIONS.includes(fontBody)) fonts.add(fontBody);
  if (fonts.size === 0) return null;
  const families = Array.from(fonts)
    .map((f) => `family=${f.replace(/ /g, "+")}:wght@400;600;700`)
    .join("&");
  return `https://fonts.googleapis.com/css2?${families}&display=swap`;
}

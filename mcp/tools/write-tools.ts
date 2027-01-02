import { z } from "zod/v4";
import { invalidShippingEstimate, shippingEta } from "@/utils/shipping-eta";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  McpNostrSigner,
  McpRelayManager,
  queueFailedRelayPublish,
  RelayDelivery,
  signAndPublishEvent,
  signAndPublishEventWithDelivery,
} from "@/utils/mcp/nostr-signing";
import { ApiKeyRecord, getAgentSigner } from "@/utils/mcp/auth";
import { NostrEvent } from "@/utils/types/types";
import { EventTemplate, getEventHash } from "nostr-tools";
import {
  cacheEvent,
  fetchProductByIdFromDb,
  getDbPool,
  fetchProductByDTagAndPubkey,
  fetchCachedEvents,
  fetchShopProfileByPubkeyFromDb,
} from "@/utils/db/db-service";
import { v4 as uuidv4 } from "uuid";
import { registerTool } from "./register-tool";
import { SHIPPING_OPTIONS } from "@/utils/parsers/product-tag-helpers";
import {
  ageRestrictionTags,
  isAgeRelatedContentWarningTag,
} from "@/utils/parsers/canonical-product-parser";
import {
  checkCustomDomainDns,
  getCustomDomainCnameTarget,
  getCustomDomainKnownIps,
  customDomainOwnershipRecord,
  hasCustomDomainOwnershipRecord,
} from "@/utils/storefront-domain-dns";
import { invokeDiscountCodes } from "@/utils/mcp/internal-api";
import { isVercelCustomDomainProvider } from "@/utils/hosting";
import {
  attachCustomDomainToProvider,
  detachCustomDomainFromProvider,
  refreshCustomDomainStatus,
} from "@/utils/custom-domain-service";
import { normalizeCustomDomain } from "@/utils/storefront-domains";
import {
  DEFAULT_BLOSSOM_SERVER_URL,
  readBoundedResponseText,
  resolveSafeBlossomServerUrl,
} from "./blossom-url-safety";
import {
  canActorSendShippingUpdate,
  canActorUpdateMcpOrderStatus,
} from "./order-status-auth";
import {
  buildDiscountCodeCreateProof,
  buildDiscountCodeDeleteProof,
  buildDiscountCodesListProof,
  buildSignedHttpRequestProofTemplate,
  SIGNED_EVENT_HEADER,
} from "@/utils/nostr/request-auth";
import { getDefaultRelays, withBlastr } from "@/utils/nostr/relay-config";
import { createGiftWrapEvent } from "@/utils/nostr/gift-wrap";
import { unwrapGiftWrap } from "@/utils/nostr/unwrap-gift-wrap";
import {
  AgentWalletError,
  getAgentWalletBalance,
  payInvoiceFromAgentWallet,
  receiveAgentCashuToken,
} from "@/utils/mcp/agent-cashu-wallet";

function noSignerError() {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error:
            "No signing key configured. Set your nsec via the /api/mcp/set-nsec endpoint or during onboarding to use write tools.",
        }),
      },
    ],
    isError: true,
  };
}

function permissionError() {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error:
            "Insufficient permissions. This action requires a full_access API key.",
        }),
      },
    ],
    isError: true,
  };
}

function successResponse(data: any, startTime: number) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            success: true,
            ...data,
            _meta: {
              responseTimeMs: Date.now() - startTime,
              dataSource: "live",
            },
          },
          null,
          2
        ),
      },
    ],
  };
}

function errorResponse(
  message: string,
  details: string,
  startTime: number,
  extra?: Record<string, unknown>
) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: message,
          details,
          ...extra,
          _meta: {
            responseTimeMs: Date.now() - startTime,
            dataSource: "live",
          },
        }),
      },
    ],
    isError: true,
  };
}

const AMOUNT_RE = /^\d+(\.\d+)?$/;
const AMOUNT_MESSAGE = "Use a plain number, for example 12.50";

// Same minimum as the seller form: the site hides listings priced below 1, and a volume or
// weight price replaces the main price at checkout.
const listingPrice = z
  .string()
  .regex(AMOUNT_RE, AMOUNT_MESSAGE)
  .refine((price) => Number(price) >= 1, "Price must be at least 1");

// The seller form leaves out bulk tiers without units or a price.
const bulkTier = z.object({
  units: z.string().regex(/^[1-9]\d*$/, "Use a whole number of 1 or more"),
  price: z
    .string()
    .regex(AMOUNT_RE, AMOUNT_MESSAGE)
    .refine((price) => Number(price) > 0, "Price must be more than 0"),
});

// The earlier tools published one tag per subscription frequency and per required field, and
// "subscription_enabled" instead of "subscription". Readers only look at the first tag of
// each name, so an update merges them while it carries the old tags over.
function carryOverTags(
  existing: string[][],
  replaced: Set<string | undefined>
): string[][] {
  const kept = existing.filter((tag) => !replaced.has(tag[0]!));
  const merged: Record<string, string[]> = {};
  const carried: string[][] = [];
  for (const tag of kept) {
    const name = tag[0]!;
    if (name === "subscription_frequency") {
      merged[name] = [...(merged[name] ?? []), ...tag.slice(1)];
    } else if (name === "required_customer_info") {
      merged[name] = [...(merged[name] ?? []), tag[1] ?? ""];
    } else if (name === "subscription_enabled") {
      if (
        !replaced.has("subscription") &&
        !existing.some((t) => t[0] === "subscription")
      ) {
        carried.push(["subscription", tag[1] ?? "false"]);
      }
    } else {
      carried.push(tag);
    }
  }
  if (merged["subscription_frequency"]) {
    carried.push([
      "subscription_frequency",
      ...new Set(merged["subscription_frequency"]),
    ]);
  }
  if (merged["required_customer_info"]) {
    carried.push([
      "required_customer_info",
      merged["required_customer_info"].filter(Boolean).join(", "),
    ]);
  }
  return carried;
}

// An unparseable date would be published as `valid_until: "NaN"`, which readers drop, so the
// listing would never expire; a past date publishes a listing that is already expired. Returns
// the error to answer with, or null when the date is usable.
function invalidExpirationResponse(
  expiration: string | undefined,
  startTime: number
) {
  if (!expiration) return null;
  const problem = expirationProblem(expiration, Date.now());
  if (!problem) return null;
  return errorResponse("Invalid expiration date", problem, startTime);
}

// Strict ISO 8601 (YYYY-MM-DD, optional time with a required timezone), checked before
// `Date.parse`. `Date.parse` alone is too lenient: it accepts "1" (-> 2000-12-31), "0"
// (-> 1999-12-31), non-ISO forms like "12/31/2026" (read in the server's local timezone), and
// silently rolls impossible dates over ("2026-02-30" -> 2026-03-02), any of which would publish a
// wrong `valid_until`. The timestamp writers use `new Date(...)`, which shares this parsing.
// The timezone group is optional here so a time without one gets its own message below.
const ISO_8601_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const ISO_8601_EXAMPLE = "2030-12-31T23:59:59Z";

// Why `value` cannot be a listing expiration, or null when it can. The seller form only offers
// times from now on (`min` on its datetime input), so a past expiration is refused here too.
function expirationProblem(value: string, now: number): string | null {
  const unreadable = `Could not read "${value}" as a date. Use ISO 8601, for example ${ISO_8601_EXAMPLE}.`;
  const match = ISO_8601_RE.exec(value);
  if (!match || !isValidIso8601Date(match, value)) return unreadable;

  // A date alone is read as UTC midnight, but a time without a zone is read in the server's
  // timezone, so the same input would expire at different moments on different servers.
  if (match[4] !== undefined && match[7] === undefined) {
    return `"${value}" has a time but no timezone. Add Z or an offset such as +05:30, for example ${ISO_8601_EXAMPLE}.`;
  }

  if (Date.parse(value) <= now) {
    return `"${value}" is not in the future, so the listing would be published already expired. Use a later date, for example ${ISO_8601_EXAMPLE}.`;
  }
  return null;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return DAYS_IN_MONTH[month - 1]!;
}

function isValidIso8601Date(match: RegExpExecArray, value: string): boolean {
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;

  // Reject an out-of-range time (incl. ISO 24:00 / leap-second 60) that `Date` would roll over.
  if (match[4] !== undefined) {
    if (Number(match[4]) > 23) return false;
    if (Number(match[5]) > 59) return false;
    if (match[6] !== undefined && Number(match[6]) > 59) return false;
  }

  // Final safety: `Date` must actually parse it to a finite timestamp.
  return !Number.isNaN(Date.parse(value));
}

function walletErrorResponse(
  fallbackMessage: string,
  error: unknown,
  startTime: number
) {
  if (error instanceof AgentWalletError) {
    return errorResponse(
      error.title,
      error.details,
      startTime,
      error.recoveryToken ? { recoveryToken: error.recoveryToken } : undefined
    );
  }
  return errorResponse(
    fallbackMessage,
    error instanceof Error ? error.message : "Unknown error",
    startTime
  );
}

async function getSigner(apiKey: ApiKeyRecord): Promise<McpNostrSigner | null> {
  const result = await getAgentSigner(apiKey);
  if (!result) return null;
  return result.signer as McpNostrSigner;
}

// Spread into a response next to `...delivery`. The two booleans are easy to
// misread as "published", so when no relay accepted the event this adds a plain
// sentence saying where the event is.
function withDeliveryWarning(delivery: RelayDelivery): {
  relayDelivered: boolean;
  queuedForRetry: boolean;
  deliveryWarning?: string;
} {
  if (delivery.relayDelivered) return delivery;
  const deliveryWarning = delivery.queuedForRetry
    ? "No relay accepted this event. It is saved in Shopstr's database and queued for retry, but the queue is only retried when the owner signs in on the web app. Until then it may not be visible on relays."
    : "No relay accepted this event, and it could not be queued for retry. It exists only in Shopstr's database.";
  return { ...delivery, deliveryWarning };
}

// Publishes an event and queues it for the owner when no relay accepts it.
async function publishOrQueue(
  relayManager: McpRelayManager,
  event: NostrEvent,
  ownerPubkey: string
): Promise<RelayDelivery> {
  const relayDelivered = (await relayManager.publish(event)) > 0;
  const queuedForRetry =
    !relayDelivered &&
    (await queueFailedRelayPublish(
      event,
      ownerPubkey,
      relayManager.getRelayUrls()
    ));
  return { relayDelivered, queuedForRetry };
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A profile event's content, or an empty object when there is none to read. */
function parseProfileContent(event?: NostrEvent | null): Record<string, any> {
  try {
    const content = JSON.parse(event?.content || "{}");
    return isPlainObject(content) ? content : {};
  } catch {
    return {};
  }
}

export function registerWriteTools(server: McpServer, apiKey: ApiKeyRecord) {
  const context = { apiKeyId: apiKey.id, pubkey: apiKey.pubkey };
  const reg = (
    name: string,
    description: string,
    inputSchema: any,
    cb: (args: any, extra: any) => any
  ) => registerTool(server, name, description, inputSchema, cb, context);

  reg(
    "set_user_profile",
    "Create or update your Nostr user profile (kind 0). Sets metadata like name, about, picture, lightning address, etc. Fields you leave out keep their current value.",
    {
      name: z.string().optional().describe("Display name"),
      display_name: z.string().optional().describe("Full display name"),
      about: z.string().optional().describe("Bio/description"),
      picture: z.string().optional().describe("Profile picture URL"),
      banner: z.string().optional().describe("Banner image URL"),
      lud16: z
        .string()
        .optional()
        .describe("Lightning address (e.g. user@getalby.com)"),
      nip05: z
        .string()
        .optional()
        .describe("NIP-05 identifier (e.g. user@domain.com)"),
      website: z.string().optional().describe("Website URL"),
      fiat_options: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          "Fiat payment handles — object mapping method names (venmo, cashapp, zelle, etc.) to usernames/handles"
        ),
      payment_preference: z
        .enum(["ecash", "lightning", "fiat"])
        .optional()
        .describe("Preferred payment method (ecash, lightning, or fiat)"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        // The new event replaces the old one, so start from the current profile.
        const [existing] = await fetchCachedEvents(
          0,
          { pubkey: signer.getPubKey(), limit: 1 },
          { rethrow: true }
        );
        const content = parseProfileContent(existing);
        if (params.name !== undefined) content.name = params.name;
        if (params.display_name !== undefined)
          content.display_name = params.display_name;
        if (params.about !== undefined) content.about = params.about;
        if (params.picture !== undefined) content.picture = params.picture;
        if (params.banner !== undefined) content.banner = params.banner;
        if (params.lud16 !== undefined) content.lud16 = params.lud16;
        if (params.nip05 !== undefined) content.nip05 = params.nip05;
        if (params.website !== undefined) content.website = params.website;
        if (params.fiat_options !== undefined)
          content.fiat_options = params.fiat_options;
        if (params.payment_preference !== undefined)
          content.payment_preference = params.payment_preference;

        const eventTemplate: EventTemplate = {
          created_at: Math.floor(Date.now() / 1000),
          content: JSON.stringify(content),
          kind: 0,
          tags: existing?.tags ?? [],
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);
        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            pubkey: signedEvent.pubkey,
            profile: content,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to set user profile",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "set_shop_profile",
    "Create or update your shop profile (kind 30019). Sets shop metadata like name, about, picture, banner, settings, and storefront configuration. Fields you leave out keep their current value.",
    {
      name: z.string().optional().describe("Shop name"),
      about: z.string().optional().describe("Shop description"),
      picture: z.string().optional().describe("Shop logo URL"),
      banner: z.string().optional().describe("Shop banner image URL"),
      theme: z.string().optional().describe("Shop theme color"),
      darkMode: z.boolean().optional().describe("Enable dark mode for shop"),
      freeShippingThreshold: z
        .number()
        .optional()
        .describe("Minimum order amount for free shipping"),
      freeShippingCurrency: z
        .string()
        .optional()
        .describe("Currency for free shipping threshold"),
      merchants: z
        .array(z.string())
        .optional()
        .describe("Array of merchant pubkeys associated with this shop"),
      paymentMethodDiscounts: z
        .record(z.string(), z.number())
        .optional()
        .describe(
          "Per-method discount percentages — object mapping method keys (bitcoin, stripe, venmo, cash, etc.) to discount percentages"
        ),
      storefrontColorScheme: z
        .object({
          primary: z.string().describe("Primary color hex (e.g. '#4a7c59')"),
          secondary: z.string().describe("Secondary color hex"),
          accent: z.string().describe("Accent color hex"),
          background: z.string().describe("Background color hex"),
          text: z.string().describe("Text color hex"),
        })
        .optional()
        .describe("Custom color scheme for the seller's storefront page"),
      storefrontProductLayout: z
        .enum(["grid", "list", "featured"])
        .optional()
        .describe(
          "Product layout style for the storefront: grid, list, or featured"
        ),
      storefrontLandingPageStyle: z
        .enum(["classic", "hero", "minimal"])
        .optional()
        .describe(
          "Landing page style for the storefront: classic, hero, or minimal"
        ),
      shopSlug: z
        .string()
        .optional()
        .describe(
          "URL slug for the storefront (e.g. 'fresh-farm' for shopstr.market/shop/fresh-farm). Must be lowercase alphanumeric with hyphens."
        ),
      storefrontFontHeading: z
        .string()
        .optional()
        .describe("Google Font name for headings (e.g. 'Playfair Display')"),
      storefrontFontBody: z
        .string()
        .optional()
        .describe("Google Font name for body text (e.g. 'Inter')"),
      storefrontSections: z
        .array(
          z.object({
            id: z.string().describe("Unique section ID"),
            type: z
              .enum([
                "hero",
                "about",
                "story",
                "products",
                "testimonials",
                "faq",
                "ingredients",
                "comparison",
                "text",
                "image",
                "contact",
                "reviews",
              ])
              .describe("Section type"),
            enabled: z
              .boolean()
              .optional()
              .describe("Whether section is visible"),
            heading: z.string().optional().describe("Section heading"),
            subheading: z.string().optional().describe("Section subheading"),
            body: z.string().optional().describe("Section body text"),
            image: z.string().optional().describe("Section image URL"),
            imagePosition: z
              .enum(["left", "right"])
              .optional()
              .describe("Image position for about sections"),
            fullWidth: z
              .boolean()
              .optional()
              .describe("Full-width toggle for image sections"),
            ctaText: z
              .string()
              .optional()
              .describe("Call-to-action button text"),
            ctaLink: z
              .string()
              .optional()
              .describe("Call-to-action button link"),
            overlayOpacity: z
              .number()
              .optional()
              .describe("Hero overlay opacity 0-1"),
            items: z
              .array(z.object({ question: z.string(), answer: z.string() }))
              .optional()
              .describe("FAQ items"),
            testimonials: z
              .array(
                z.object({
                  quote: z.string(),
                  author: z.string(),
                  image: z.string().optional(),
                  rating: z
                    .number()
                    .int()
                    .min(1)
                    .max(5)
                    .optional()
                    .describe("Star rating from 1 to 5"),
                })
              )
              .optional()
              .describe("Testimonial items"),
            ingredientItems: z
              .array(
                z.object({
                  name: z.string(),
                  description: z.string().optional(),
                  image: z.string().optional(),
                })
              )
              .optional()
              .describe("Ingredient items"),
            comparisonFeatures: z
              .array(z.string())
              .optional()
              .describe("Comparison row labels"),
            comparisonColumns: z
              .array(
                z.object({ heading: z.string(), values: z.array(z.string()) })
              )
              .optional()
              .describe("Comparison columns"),
            timelineItems: z
              .array(
                z.object({
                  year: z.string().optional(),
                  heading: z.string(),
                  body: z.string(),
                  image: z.string().optional(),
                })
              )
              .optional()
              .describe("Timeline items for story sections"),
            productLayout: z
              .enum(["grid", "list", "featured"])
              .optional()
              .describe("Product layout for product sections"),
            productLimit: z
              .number()
              .optional()
              .describe("Max products to show"),
            email: z.string().optional().describe("Contact email"),
            phone: z.string().optional().describe("Contact phone"),
            address: z.string().optional().describe("Contact address"),
            caption: z.string().optional().describe("Image caption"),
          })
        )
        .optional()
        .describe("Ordered array of homepage sections for the page builder"),
      storefrontPages: z
        .array(
          z.object({
            id: z.string().describe("Page ID"),
            title: z.string().describe("Page title"),
            slug: z.string().describe("URL slug for the page"),
            sections: z
              .array(z.any())
              .describe(
                "Array of sections (same schema as storefrontSections)"
              ),
          })
        )
        .optional()
        .describe("Additional storefront pages (About, Contact, etc.)"),
      storefrontFooter: z
        .object({
          text: z.string().optional().describe("Footer text"),
          socialLinks: z
            .array(
              z.object({
                platform: z.enum([
                  "instagram",
                  "x",
                  "facebook",
                  "youtube",
                  "tiktok",
                  "telegram",
                  "website",
                  "email",
                  "other",
                ]),
                url: z.string(),
                label: z.string().optional(),
              })
            )
            .optional()
            .describe("Social media links"),
          navLinks: z
            .array(
              z.object({
                label: z.string(),
                href: z.string(),
                isPage: z.boolean().optional(),
              })
            )
            .optional()
            .describe("Footer navigation links"),
          showPoweredBy: z
            .boolean()
            .optional()
            .describe("Show 'Powered by Shopstr' in footer"),
        })
        .optional()
        .describe("Footer configuration"),
      storefrontNavLinks: z
        .array(
          z.object({
            label: z.string(),
            href: z.string(),
            isPage: z.boolean().optional(),
          })
        )
        .optional()
        .describe("Top navigation bar links"),
      showCommunityPage: z
        .boolean()
        .optional()
        .describe(
          "Enable a community page on the storefront. When true, a 'Community' link is auto-added to the nav and /shop/{slug}/community shows the seller's community feed."
        ),
      showWalletPage: z
        .boolean()
        .optional()
        .describe(
          "Enable a Bitcoin wallet page on the storefront for Cashu ecash payments. When true, a 'Wallet' link is auto-added to the nav and /shop/{slug}/wallet shows the wallet UI."
        ),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const pubkey = signer.getPubKey();
        // The new event replaces the old one, so start from the current profile.
        const existing = parseProfileContent(
          await fetchShopProfileByPubkeyFromDb(pubkey, { rethrow: true })
        );
        const content: Record<string, any> = { ...existing };
        if (params.name !== undefined) content.name = params.name;
        if (params.about !== undefined) content.about = params.about;
        if (params.merchants !== undefined)
          content.merchants = params.merchants;
        if (params.paymentMethodDiscounts !== undefined)
          content.paymentMethodDiscounts = params.paymentMethodDiscounts;
        const ui: Record<string, any> = {};
        if (params.picture !== undefined) ui.picture = params.picture;
        if (params.banner !== undefined) ui.banner = params.banner;
        if (params.theme !== undefined) ui.theme = params.theme;
        if (params.darkMode !== undefined) ui.darkMode = params.darkMode;
        if (Object.keys(ui).length > 0) {
          content.ui = {
            ...(isPlainObject(existing.ui) ? existing.ui : {}),
            ...ui,
          };
        }
        if (params.freeShippingThreshold !== undefined)
          content.freeShippingThreshold = params.freeShippingThreshold;
        if (params.freeShippingCurrency !== undefined)
          content.freeShippingCurrency = params.freeShippingCurrency;

        const storefront: Record<string, any> = {};
        if (params.storefrontColorScheme !== undefined)
          storefront.colorScheme = params.storefrontColorScheme;
        if (params.storefrontProductLayout !== undefined)
          storefront.productLayout = params.storefrontProductLayout;
        if (params.storefrontLandingPageStyle !== undefined)
          storefront.landingPageStyle = params.storefrontLandingPageStyle;
        if (params.shopSlug !== undefined)
          storefront.shopSlug = params.shopSlug;
        if (params.storefrontFontHeading !== undefined)
          storefront.fontHeading = params.storefrontFontHeading;
        if (params.storefrontFontBody !== undefined)
          storefront.fontBody = params.storefrontFontBody;
        if (params.storefrontSections !== undefined)
          storefront.sections = params.storefrontSections;
        if (params.storefrontPages !== undefined)
          storefront.pages = params.storefrontPages;
        if (params.storefrontFooter !== undefined)
          storefront.footer = params.storefrontFooter;
        if (params.storefrontNavLinks !== undefined)
          storefront.navLinks = params.storefrontNavLinks;
        if (params.showCommunityPage !== undefined)
          storefront.showCommunityPage = params.showCommunityPage;
        if (params.showWalletPage !== undefined)
          storefront.showWalletPage = params.showWalletPage;
        if (Object.keys(storefront).length > 0) {
          content.storefront = {
            ...(isPlainObject(existing.storefront) ? existing.storefront : {}),
            ...storefront,
          };
        }

        const eventTemplate: EventTemplate = {
          created_at: Math.floor(Date.now() / 1000),
          content: JSON.stringify(content),
          kind: 30019,
          tags: [["d", pubkey]],
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);
        await cacheEvent(signedEvent).catch(console.error);

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            pubkey: signedEvent.pubkey,
            shopProfile: content,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to set shop profile",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "register_shop_slug",
    "Register, update, or delete your shop's URL slug for the storefront. The slug becomes part of your shop URL (e.g. shopstr.market/shop/your-slug). Slug must be lowercase alphanumeric with hyphens, 3-50 characters. Reserved words (shop, admin, api, etc.) are not allowed. To delete, set action to 'delete'.",
    {
      slug: z
        .string()
        .optional()
        .describe(
          "URL slug for the storefront (e.g. 'fresh-farm'). Must be lowercase, alphanumeric with hyphens, 3-50 characters. Required for register/update, not needed for delete."
        ),
      action: z
        .enum(["register", "delete"])
        .optional()
        .describe(
          "Action to perform: 'register' (default) to create/update the slug, 'delete' to remove the slug and any associated custom domain."
        ),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const pubkey = signer.getPubKey();

        if (params.action === "delete") {
          const dbPool = getDbPool();
          await dbPool.query("DELETE FROM shop_slugs WHERE pubkey = $1", [
            pubkey,
          ]);
          await dbPool.query("DELETE FROM custom_domains WHERE pubkey = $1", [
            pubkey,
          ]);
          return successResponse({ deleted: true, pubkey }, startTime);
        }

        if (!params.slug) {
          return errorResponse(
            "Missing slug",
            "A slug is required when registering. Provide a slug or set action to 'delete'.",
            startTime
          );
        }

        const slug = params.slug.toLowerCase().trim();
        const slugRegex = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;
        if (slug.length < 3 || slug.length > 50 || !slugRegex.test(slug)) {
          return errorResponse(
            "Invalid slug",
            "Slug must be 3-50 characters, lowercase alphanumeric with hyphens, and cannot start or end with a hyphen.",
            startTime
          );
        }

        const reserved = [
          "shop",
          "admin",
          "api",
          "www",
          "mail",
          "ftp",
          "app",
          "dashboard",
          "settings",
          "marketplace",
          "login",
          "signup",
          "auth",
          "checkout",
          "orders",
          "cart",
          "help",
          "support",
          "about",
          "contact",
          "blog",
          "news",
          "terms",
          "privacy",
          "legal",
        ];
        if (reserved.includes(slug)) {
          return errorResponse(
            "Reserved slug",
            `The slug '${slug}' is reserved and cannot be used.`,
            startTime
          );
        }

        const dbPool = getDbPool();
        const existing = await dbPool.query(
          "SELECT pubkey FROM shop_slugs WHERE slug = $1 AND pubkey != $2",
          [slug, pubkey]
        );
        if (existing.rows.length > 0) {
          return errorResponse(
            "Slug taken",
            `The slug '${slug}' is already registered to another seller.`,
            startTime
          );
        }

        await dbPool.query(
          `INSERT INTO shop_slugs (pubkey, slug, created_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (pubkey) DO UPDATE SET slug = $2`,
          [pubkey, slug]
        );

        return successResponse(
          { slug, storefrontUrl: `/shop/${slug}`, pubkey },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to register shop slug",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "create_product_listing",
    "Publish a new product listing (kind 30402) to the marketplace. Creates a classified listing with title, description, price, images, categories, shipping options, and more.",
    {
      title: z.string().describe("Product title/name"),
      description: z.string().describe("Product description"),
      price: listingPrice.describe("Price amount as string (at least 1)"),
      currency: z.string().describe("Currency (e.g. 'USD', 'sats', 'BTC')"),
      images: z
        .array(z.string())
        .optional()
        .describe("Array of image URLs for the product"),
      categories: z
        .array(z.string())
        .optional()
        .describe("Array of category tags"),
      location: z.string().optional().describe("Product location"),
      shippingOption: z
        .enum(SHIPPING_OPTIONS)
        .optional()
        .describe(
          "Shipping type: 'N/A', 'Free', 'Added Cost', 'Pickup', 'Free/Pickup'"
        ),
      shippingCost: z
        .string()
        .regex(AMOUNT_RE, AMOUNT_MESSAGE)
        .optional()
        .describe("Shipping cost as string (default '0')"),
      quantity: z.string().optional().describe("Available quantity"),
      condition: z
        .string()
        .optional()
        .describe("Item condition (e.g. 'new', 'used')"),
      status: z
        .string()
        .optional()
        .describe("Listing status (e.g. 'active', 'draft')"),
      sizes: z
        .array(z.object({ size: z.string(), quantity: z.string() }))
        .optional()
        .describe("Size options with quantities"),
      volumes: z
        .array(z.object({ volume: z.string(), price: listingPrice }))
        .optional()
        .describe("Volume/variant options with prices"),
      bulk: z
        .array(bulkTier)
        .optional()
        .describe("Bulk/bundle pricing tiers (e.g. 5 units for $100)"),
      pickupLocations: z
        .array(z.string())
        .optional()
        .describe("Pickup location addresses"),
      expiration: z
        .string()
        .optional()
        .describe("Expiration date (ISO 8601 format)"),
      dTag: z
        .string()
        .optional()
        .describe(
          "Custom d-tag identifier. If omitted, one is generated from the title."
        ),
      weights: z
        .array(z.object({ weight: z.string(), price: listingPrice }))
        .optional()
        .describe("Weight/portion options with prices (e.g. '1 lb' for '$12')"),
      herdshareAgreement: z
        .string()
        .optional()
        .describe("URL or text of the herdshare agreement document"),
      requiredCustomerInfo: z
        .array(z.string())
        .optional()
        .describe(
          "Fields the customer must provide at checkout (e.g. ['name', 'address', 'phone'])"
        ),
      subscriptionEnabled: z
        .boolean()
        .optional()
        .describe("Whether this product supports subscriptions"),
      subscriptionDiscount: z
        .number()
        .optional()
        .describe("Percentage discount applied to subscribers (0-100)"),
      subscriptionFrequencies: z
        .array(z.string())
        .optional()
        .describe(
          "Available subscription intervals (e.g. ['weekly', 'biweekly', 'monthly'])"
        ),
      ageRestriction: z
        .union([z.literal(18), z.literal(21)])
        .optional()
        .describe(
          "Mark the listing as age-restricted. Writes NIP-36 content-warning plus ['age-restriction','18'] or ['age-restriction','21']."
        ),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();
      const badExpiration = invalidExpirationResponse(
        params.expiration,
        startTime
      );
      if (badExpiration) return badExpiration;

      try {
        const pubkey = signer.getPubKey();
        const { createHash } = await import("crypto");
        const dTag =
          params.dTag ||
          createHash("sha256")
            .update(params.title + Date.now())
            .digest("hex")
            .substring(0, 16);

        const tags: string[][] = [
          ["d", dTag],
          ["alt", `Product listing: ${params.title}`],
          ["title", params.title],
          ["summary", params.description],
          ["price", params.price, params.currency],
          ["location", params.location || ""],
          [
            "shipping",
            params.shippingOption || "N/A",
            params.shippingCost || "0",
            params.currency,
          ],
        ];

        if (params.images) {
          for (const img of params.images) {
            tags.push(["image", img]);
          }
        }

        if (params.categories) {
          for (const cat of params.categories) {
            tags.push(["t", cat]);
          }
        }
        tags.push(["t", "MilkMarket"]);

        if (params.quantity) {
          tags.push(["quantity", params.quantity]);
        }

        if (params.sizes) {
          for (const s of params.sizes) {
            tags.push(["size", s.size, s.quantity]);
          }
        }

        if (params.volumes) {
          for (const v of params.volumes) {
            tags.push(["volume", v.volume, v.price]);
          }
        }

        if (params.bulk) {
          for (const b of params.bulk) {
            tags.push(["bulk", b.units, b.price]);
          }
        }

        if (params.condition) {
          tags.push(["condition", params.condition]);
        }

        if (params.status) {
          tags.push(["status", params.status]);
        }

        if (params.expiration) {
          const unixTime = Math.floor(
            new Date(params.expiration).getTime() / 1000
          );
          tags.push(["valid_until", unixTime.toString()]);
        }

        if (params.pickupLocations) {
          for (const loc of params.pickupLocations) {
            tags.push(["pickup_location", loc.trim()]);
          }
        }

        if (params.weights) {
          for (const w of params.weights) {
            tags.push(["weight", w.weight, w.price]);
          }
        }

        if (params.herdshareAgreement) {
          tags.push(["herdshare_agreement", params.herdshareAgreement]);
        }

        if (params.requiredCustomerInfo?.length) {
          tags.push([
            "required_customer_info",
            params.requiredCustomerInfo.join(", "),
          ]);
        }

        if (params.subscriptionEnabled !== undefined) {
          tags.push(["subscription", String(params.subscriptionEnabled)]);
        }

        if (params.subscriptionDiscount !== undefined) {
          tags.push([
            "subscription_discount",
            String(params.subscriptionDiscount),
          ]);
        }

        if (params.subscriptionFrequencies?.length) {
          tags.push([
            "subscription_frequency",
            ...params.subscriptionFrequencies,
          ]);
        }

        if (params.ageRestriction === 18 || params.ageRestriction === 21) {
          tags.push(...ageRestrictionTags(params.ageRestriction));
        }

        const created_at = Math.floor(Date.now() / 1000);
        tags.push(["published_at", String(created_at)]);

        const eventTemplate: EventTemplate = {
          created_at,
          kind: 30402,
          tags,
          content: params.description,
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);

        const handlerDTag = uuidv4();
        const origin =
          process.env.NEXT_PUBLIC_BASE_URL || "https://shopstr.market";

        const handlerEvent: EventTemplate = {
          kind: 31990,
          tags: [
            ["d", handlerDTag],
            ["k", "30402"],
            ["web", `${origin}/marketplace/<bech-32>`, "npub"],
            ["web", `${origin}/listing/<bech-32>`, "naddr"],
          ],
          content: "",
          created_at: Math.floor(Date.now() / 1000),
        };

        const recEvent: EventTemplate = {
          kind: 31989,
          tags: [
            ["d", "30402"],
            ["a", `31990:${pubkey}:${handlerDTag}`, "", "web"],
          ],
          content: "",
          created_at: Math.floor(Date.now() / 1000),
        };

        await signAndPublishEvent(signer, recEvent).catch(console.error);
        await signAndPublishEvent(signer, handlerEvent).catch(console.error);

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            pubkey: signedEvent.pubkey,
            dTag,
            listing: {
              title: params.title,
              price: params.price,
              currency: params.currency,
              categories: params.categories || [],
            },
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to create product listing",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "update_product_listing",
    "Update an existing product listing by publishing a new event with the same d-tag. All fields are optional — fields you leave out keep their current value.",
    {
      dTag: z.string().describe("The d-tag of the listing to update"),
      title: z.string().optional().describe("Updated product title"),
      description: z
        .string()
        .optional()
        .describe("Updated product description"),
      price: listingPrice.optional().describe("Updated price (at least 1)"),
      currency: z.string().optional().describe("Updated currency"),
      images: z.array(z.string()).optional().describe("Updated image URLs"),
      categories: z.array(z.string()).optional().describe("Updated categories"),
      location: z.string().optional().describe("Updated location"),
      shippingOption: z
        .enum(SHIPPING_OPTIONS)
        .optional()
        .describe("Updated shipping type"),
      shippingCost: z
        .string()
        .regex(AMOUNT_RE, AMOUNT_MESSAGE)
        .optional()
        .describe("Updated shipping cost"),
      quantity: z.string().optional().describe("Updated quantity"),
      condition: z.string().optional().describe("Updated condition"),
      status: z.string().optional().describe("Updated status"),
      sizes: z
        .array(z.object({ size: z.string(), quantity: z.string() }))
        .optional()
        .describe("Updated size options with quantities"),
      volumes: z
        .array(z.object({ volume: z.string(), price: listingPrice }))
        .optional()
        .describe("Updated volume/variant options with prices"),
      bulk: z
        .array(bulkTier)
        .optional()
        .describe("Updated bulk/bundle pricing tiers"),
      pickupLocations: z
        .array(z.string())
        .optional()
        .describe("Updated pickup location addresses"),
      expiration: z
        .string()
        .optional()
        .describe("Updated expiration date (ISO 8601 format)"),
      weights: z
        .array(z.object({ weight: z.string(), price: listingPrice }))
        .optional()
        .describe("Updated weight/portion options with prices"),
      herdshareAgreement: z
        .string()
        .optional()
        .describe("Updated herdshare agreement URL or text"),
      requiredCustomerInfo: z
        .array(z.string())
        .optional()
        .describe("Updated required customer info fields"),
      subscriptionEnabled: z
        .boolean()
        .optional()
        .describe("Whether this product supports subscriptions"),
      subscriptionDiscount: z
        .number()
        .optional()
        .describe("Updated subscriber discount percentage (0-100)"),
      subscriptionFrequencies: z
        .array(z.string())
        .optional()
        .describe("Updated subscription interval options"),
      ageRestriction: z
        .union([z.literal(18), z.literal(21), z.null()])
        .optional()
        .describe(
          "Set 18 or 21 to mark the listing age-restricted, or null to clear the age-restriction tags. Omit to keep the current value."
        ),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();
      const badExpiration = invalidExpirationResponse(
        params.expiration,
        startTime
      );
      if (badExpiration) return badExpiration;

      try {
        // The new event replaces the old one, so anything not carried over
        // from the current listing is lost.
        const existing = await fetchProductByDTagAndPubkey(
          params.dTag,
          signer.getPubKey(),
          { rethrow: true }
        );
        if (!existing) {
          return errorResponse(
            "Listing not found",
            `No listing with d-tag "${params.dTag}" for this account`,
            startTime
          );
        }
        const oldPrice = existing.tags.find((tag) => tag[0] === "price");
        const oldShipping = existing.tags.find((tag) => tag[0] === "shipping");

        const tags: string[][] = [["d", params.dTag]];

        if (params.title) {
          tags.push(["alt", `Product listing: ${params.title}`]);
          tags.push(["title", params.title]);
        }
        if (params.description) {
          tags.push(["summary", params.description]);
        }
        const price = params.price || oldPrice?.[1];
        const currency = params.currency || oldPrice?.[2];
        if ((params.price || params.currency) && price && currency) {
          tags.push(["price", price, currency]);
        }
        if (params.location) {
          tags.push(["location", params.location]);
        }
        const shippingOption = params.shippingOption || oldShipping?.[1];
        if ((params.shippingOption || params.shippingCost) && shippingOption) {
          if (
            !(SHIPPING_OPTIONS as readonly string[]).includes(shippingOption)
          ) {
            return errorResponse(
              "Invalid shipping type",
              `The stored shipping type "${shippingOption}" is not one the site reads. Send shippingOption as well, one of: ${SHIPPING_OPTIONS.join(", ")}`,
              startTime
            );
          }
          // an old cost only carries over while the shipping type is the same
          const oldCost =
            shippingOption === oldShipping?.[1] ? oldShipping?.[2] : undefined;
          tags.push([
            "shipping",
            shippingOption,
            params.shippingCost || oldCost || "0",
            params.currency || oldShipping?.[3] || oldPrice?.[2] || "",
          ]);
        }
        if (params.images) {
          for (const img of params.images) {
            tags.push(["image", img]);
          }
        }
        if (params.categories) {
          for (const cat of params.categories) {
            tags.push(["t", cat]);
          }
          tags.push(["t", "MilkMarket"]);
        }
        if (params.quantity) {
          tags.push(["quantity", params.quantity]);
        }
        if (params.condition) {
          tags.push(["condition", params.condition]);
        }
        if (params.status) {
          tags.push(["status", params.status]);
        }
        if (params.sizes) {
          for (const s of params.sizes) {
            tags.push(["size", s.size, s.quantity]);
          }
        }
        if (params.volumes) {
          for (const v of params.volumes) {
            tags.push(["volume", v.volume, v.price]);
          }
        }
        if (params.bulk) {
          for (const b of params.bulk) {
            tags.push(["bulk", b.units, b.price]);
          }
        }
        if (params.pickupLocations) {
          for (const loc of params.pickupLocations) {
            tags.push(["pickup_location", loc.trim()]);
          }
        }
        if (params.expiration) {
          const unixTime = Math.floor(
            new Date(params.expiration).getTime() / 1000
          );
          tags.push(["valid_until", unixTime.toString()]);
        }

        if (params.weights) {
          for (const w of params.weights) {
            tags.push(["weight", w.weight, w.price]);
          }
        }

        if (params.herdshareAgreement) {
          tags.push(["herdshare_agreement", params.herdshareAgreement]);
        }

        if (params.requiredCustomerInfo?.length) {
          tags.push([
            "required_customer_info",
            params.requiredCustomerInfo.join(", "),
          ]);
        }

        if (params.subscriptionEnabled !== undefined) {
          tags.push(["subscription", String(params.subscriptionEnabled)]);
        }

        if (params.subscriptionDiscount !== undefined) {
          tags.push([
            "subscription_discount",
            String(params.subscriptionDiscount),
          ]);
        }

        if (params.subscriptionFrequencies?.length) {
          tags.push([
            "subscription_frequency",
            ...params.subscriptionFrequencies,
          ]);
        }

        if (params.ageRestriction === 18 || params.ageRestriction === 21) {
          tags.push(...ageRestrictionTags(params.ageRestriction));
        }

        const created_at = Math.floor(Date.now() / 1000);
        tags.push(["published_at", String(created_at)]);

        const replaced = new Set(tags.map((tag) => tag[0]));
        if (params.ageRestriction !== undefined) {
          replaced.add("age-restriction");
          // Writing a new age-restricted content-warning must not drop other
          // warnings such as ["content-warning","weapons"].
          replaced.delete("content-warning");
        }
        // an empty list clears the field, so it replaces the old tags too
        const lists: [unknown, string][] = [
          [params.images, "image"],
          [params.categories, "t"],
          [params.sizes, "size"],
          [params.volumes, "volume"],
          [params.bulk, "bulk"],
          [params.pickupLocations, "pickup_location"],
          [params.weights, "weight"],
          [params.requiredCustomerInfo, "required_customer_info"],
          // the seller form's name for the same field, which readers prefer
          [params.requiredCustomerInfo, "required"],
          [params.subscriptionFrequencies, "subscription_frequency"],
        ];
        for (const [value, name] of lists) {
          if (value) replaced.add(name);
        }
        // what these tools used to publish instead of "subscription"
        if (params.subscriptionEnabled !== undefined) {
          replaced.add("subscription_enabled");
        }
        if (params.quantity) {
          replaced.add("stock");
        }
        tags.push(
          ...carryOverTags(existing.tags, replaced).filter((tag) =>
            params.ageRestriction === undefined
              ? true
              : !isAgeRelatedContentWarningTag(tag)
          )
        );

        const eventTemplate: EventTemplate = {
          created_at,
          kind: 30402,
          tags,
          content: params.description || existing.content,
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            pubkey: signedEvent.pubkey,
            dTag: params.dTag,
            updated: true,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to update product listing",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "delete_listing",
    "Delete a product listing or any Nostr event by publishing a deletion event (kind 5).",
    {
      eventIds: z.array(z.string()).describe("Array of event IDs to delete"),
      reason: z.string().optional().describe("Reason for deletion"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        // Listings are addressable, so deletions carry `a` and `k` tags
        // alongside the `e` tags.
        const authorPubkey = signer.getPubKey();
        const addresses = new Set<string>();
        const kinds = new Set<string>();
        for (const id of params.eventIds as string[]) {
          const listing = await fetchProductByIdFromDb(id);
          if (listing?.pubkey !== authorPubkey) continue;
          const dTag = listing.tags.find((tag) => tag[0] === "d")?.[1];
          if (dTag) addresses.add(`${listing.kind}:${listing.pubkey}:${dTag}`);
          kinds.add(String(listing.kind));
        }

        const eventTemplate: EventTemplate = {
          kind: 5,
          content: params.reason || "Deletion request",
          tags: [
            ...params.eventIds.map((id: string) => ["e", id]),
            ...[...addresses].map((address) => ["a", address]),
            ...[...kinds].map((kind) => ["k", kind]),
          ],
          created_at: Math.floor(Date.now() / 1000),
        };

        // The durable cache write drops the listing and tombstones it so it
        // cannot be searched, ordered, or re-cached from relays.
        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(
            signer,
            eventTemplate,
            undefined,
            { requireDurableCache: true }
          );

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            deletedEventIds: params.eventIds,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to delete listing",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "publish_review",
    "Publish a review (kind 31555) for a product or seller. Includes content text and ratings.",
    {
      content: z.string().describe("Review text content"),
      productId: z
        .string()
        .optional()
        .describe(
          "Product event ID being reviewed. The review is addressed to that listing, so it shows on the listing page."
        ),
      sellerPubkey: z
        .string()
        .optional()
        .describe("Seller pubkey being reviewed"),
      ratings: z
        .array(
          z.object({
            category: z
              .string()
              .describe(
                "Rating category. Shopstr uses 'thumb' (overall), 'quality', 'accuracy', 'value', 'delivery'"
              ),
            // The site clamps every rating into 0..1 when it reads a review
            // (parseRatingValue), so a value outside it would show as a
            // different score than the one sent: 2 on a 1-5 scale becomes 1.
            value: z
              .number()
              .min(0)
              .max(1)
              .describe("Rating value from 0 (bad) to 1 (good)"),
          })
        )
        .optional()
        .describe("Array of rating categories and values"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        if (!params.productId && !params.sellerPubkey) {
          return errorResponse(
            "Missing target",
            "Either productId or sellerPubkey is required",
            startTime
          );
        }

        let dTag: string;
        const tags: string[][] = [];

        if (params.productId) {
          // Shopstr reads product reviews by the listing address, so the d
          // tag must be "a:30402:<seller>:<listing d tag>" (NIP-85).
          const product = await fetchProductByIdFromDb(params.productId, {
            rethrow: true,
          });
          const productDTag =
            product?.kind === 30402
              ? product.tags.find((tag) => tag[0] === "d")?.[1]
              : undefined;
          if (!product || !productDTag) {
            return errorResponse(
              "Product not found",
              `No cached listing has the event id ${params.productId}`,
              startTime
            );
          }
          if (params.sellerPubkey && params.sellerPubkey !== product.pubkey) {
            return errorResponse(
              "Seller mismatch",
              "sellerPubkey is not the seller of productId",
              startTime
            );
          }
          dTag = `a:30402:${product.pubkey}:${productDTag}`;
          tags.push(
            ["d", dTag],
            ["e", params.productId],
            ["p", product.pubkey]
          );
        } else {
          dTag = `${signer.getPubKey()}:${params.sellerPubkey}`;
          tags.push(["d", dTag], ["p", params.sellerPubkey!]);
        }

        if (params.ratings) {
          for (const r of params.ratings) {
            tags.push(["rating", r.value.toString(), r.category]);
          }
        }

        const eventTemplate: EventTemplate = {
          created_at: Math.floor(Date.now() / 1000),
          content: params.content,
          kind: 31555,
          tags,
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);
        await cacheEvent(signedEvent).catch(console.error);

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            pubkey: signedEvent.pubkey,
            review: {
              content: params.content,
              ratings: params.ratings,
              dTag,
            },
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to publish review",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "create_community_post",
    "Create a post in a Nostr community (kind 1111). Supports top-level posts and replies.",
    {
      content: z.string().describe("Post content text"),
      communityId: z
        .string()
        .describe(
          "Community address in format 'kind:pubkey:d-tag' (e.g. '34550:<pubkey>:<d-tag>')"
        ),
      communityPubkey: z.string().describe("Community creator's public key"),
      parentEventId: z
        .string()
        .optional()
        .describe("Parent event ID for replies"),
      parentPubkey: z
        .string()
        .optional()
        .describe("Parent event author pubkey (for replies)"),
      parentKind: z
        .number()
        .optional()
        .describe("Parent event kind (for replies)"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const tags: string[][] = [];

        tags.push(["A", params.communityId]);
        tags.push(["P", params.communityPubkey]);
        tags.push(["K", "34550"]);

        if (params.parentEventId) {
          tags.push(["a", params.communityId]);
          tags.push(["e", params.parentEventId, ""]);
          if (params.parentPubkey) tags.push(["p", params.parentPubkey, ""]);
          if (params.parentKind) tags.push(["k", String(params.parentKind)]);
        } else {
          tags.push(["a", params.communityId]);
          tags.push(["p", params.communityPubkey]);
          tags.push(["k", "34550"]);
        }

        const eventTemplate: EventTemplate = {
          kind: 1111,
          created_at: Math.floor(Date.now() / 1000),
          tags,
          content: params.content,
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);
        await cacheEvent(signedEvent).catch(console.error);

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            pubkey: signedEvent.pubkey,
            communityId: params.communityId,
            isReply: !!params.parentEventId,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to create community post",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "send_direct_message",
    "Send an encrypted direct message using NIP-17 gift wrap (kind 1059/13/14). Supports plain messages, listing inquiries, and order-related messages.",
    {
      recipientPubkey: z.string().describe("Recipient's public key (hex)"),
      message: z.string().describe("Message content"),
      subject: z
        .string()
        .optional()
        .describe(
          "Message subject (e.g. 'listing-inquiry', 'order-payment', 'shipping-info', 'general')"
        ),
      productAddress: z
        .string()
        .optional()
        .describe(
          "Product address for listing inquiries (format: '30402:<pubkey>:<d-tag>')"
        ),
      orderId: z
        .string()
        .optional()
        .describe("Order ID for order-related messages"),
      isOrder: z
        .boolean()
        .optional()
        .describe("Whether this is an order-related message"),
      orderAmount: z
        .number()
        .optional()
        .describe("Order amount (for order messages)"),
      status: z
        .string()
        .optional()
        .describe("Order status (for order messages)"),
      tracking: z
        .string()
        .optional()
        .describe("Tracking number (for shipping updates)"),
      carrier: z
        .string()
        .optional()
        .describe("Shipping carrier (for shipping updates)"),
      address: z.string().optional().describe("Shipping address (for orders)"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const senderPubkey = signer.getPubKey();
        const defaultRelays = getDefaultRelays();
        const relayHint = defaultRelays[0] || "wss://relay.damus.io";

        const innerTags: string[][] = [
          ["p", params.recipientPubkey, relayHint],
          ["subject", params.subject || "general"],
        ];

        if (params.isOrder) {
          innerTags.push(["order", params.orderId || uuidv4()]);
          if (params.orderAmount)
            innerTags.push(["amount", params.orderAmount.toString()]);
          if (params.status) innerTags.push(["status", params.status]);
          if (params.tracking) innerTags.push(["tracking", params.tracking]);
          if (params.carrier) innerTags.push(["carrier", params.carrier]);
          if (params.address) innerTags.push(["address", params.address]);
          if (params.productAddress) {
            innerTags.push(["item", params.productAddress, "1"]);
          }
        } else if (params.productAddress) {
          innerTags.push(["a", params.productAddress, relayHint]);
        }

        const innerEvent = {
          pubkey: senderPubkey,
          created_at: Math.floor(Date.now() / 1000),
          content: params.message,
          kind: 14,
          tags: innerTags,
        };

        const innerEventForHash = {
          ...innerEvent,
          id: "",
          sig: "",
        };
        const innerEventId = getEventHash(innerEventForHash as any);
        const fullInnerEvent = { id: innerEventId, ...innerEvent };

        const stringifiedInner = JSON.stringify(fullInnerEvent);

        const recipientWrap = await createGiftWrapEvent(
          stringifiedInner,
          params.recipientPubkey,
          { signer, relayHint }
        );

        const senderWrap = await createGiftWrapEvent(
          stringifiedInner,
          senderPubkey,
          { signer, relayHint }
        );

        const relayManager = new McpRelayManager(withBlastr(defaultRelays));

        let delivery: RelayDelivery;
        try {
          await cacheEvent(recipientWrap as any);
          await cacheEvent(senderWrap as any);
          delivery = await publishOrQueue(
            relayManager,
            recipientWrap,
            senderPubkey
          );
          await publishOrQueue(relayManager, senderWrap, senderPubkey);
        } finally {
          relayManager.close();
        }

        return successResponse(
          {
            messageId: innerEventId,
            recipientPubkey: params.recipientPubkey,
            subject: params.subject || "general",
            isOrder: params.isOrder || false,
            ...delivery,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to send direct message",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "update_order_address",
    "Update the shipping address for an existing order. Sends an encrypted address change request to the seller via NIP-17 gift-wrapped DM and updates the order record.",
    {
      orderId: z.string().describe("The order ID to update"),
      sellerPubkey: z.string().describe("The seller's public key (hex format)"),
      newAddress: z
        .string()
        .describe("The new delivery address as a single string"),
      productTitle: z
        .string()
        .optional()
        .describe("Product title for context in the message to seller"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const {
          getMcpOrder,
          isMcpOrderAddressEditable,
          updateMcpOrderAddress,
        } = await import("@/mcp/tools/purchase-tools");

        const order = await getMcpOrder(params.orderId);

        if (!order || order.buyer_pubkey !== apiKey.pubkey) {
          return errorResponse(
            "Order not found",
            `No order found with ID "${params.orderId}" for your account`,
            startTime
          );
        }

        if (params.sellerPubkey !== order.seller_pubkey) {
          return errorResponse(
            "Seller mismatch",
            `Provided seller pubkey does not match order "${params.orderId}"`,
            startTime
          );
        }

        if (!isMcpOrderAddressEditable(order.order_status)) {
          return errorResponse(
            "Cannot update order address",
            `Shipping address cannot be updated once order status is "${order.order_status}".`,
            startTime
          );
        }

        const updatedOrder = await updateMcpOrderAddress(
          params.orderId,
          apiKey.pubkey,
          { address: params.newAddress }
        );

        if (!updatedOrder) {
          return errorResponse(
            "Cannot update order address",
            `Order "${params.orderId}" can no longer be modified for your account.`,
            startTime
          );
        }

        const message =
          `Address change request for order ${params.orderId.substring(
            0,
            8
          )}...` +
          (params.productTitle ? ` (${params.productTitle})` : "") +
          `\n\nNew Address: ${params.newAddress}`;

        const senderPubkey = signer.getPubKey();
        const defaultRelays = getDefaultRelays();

        const innerEvent = {
          pubkey: senderPubkey,
          created_at: Math.floor(Date.now() / 1000),
          content: message,
          kind: 14,
          tags: [
            ["p", updatedOrder.seller_pubkey],
            ["subject", "address-change"],
            ["order", params.orderId],
            ["address", params.newAddress],
          ] as string[][],
        };

        const innerEventForHash = { ...innerEvent, id: "", sig: "" };
        const innerEventId = getEventHash(innerEventForHash as any);
        const fullInnerEvent = { id: innerEventId, ...innerEvent };

        const sellerWrap = await createGiftWrapEvent(
          JSON.stringify(fullInnerEvent),
          updatedOrder.seller_pubkey,
          { signer }
        );

        const relayManager = new McpRelayManager(withBlastr(defaultRelays));

        let delivery: RelayDelivery;
        try {
          await cacheEvent(sellerWrap as any);
          delivery = await publishOrQueue(
            relayManager,
            sellerWrap,
            senderPubkey
          );
        } finally {
          relayManager.close();
        }

        return successResponse(
          {
            orderId: params.orderId,
            newAddress: params.newAddress,
            addressChangeMessageSent: delivery.relayDelivered,
            ...delivery,
            sellerPubkey: updatedOrder.seller_pubkey,
            orderUpdated: true,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to update order address",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "send_shipping_update",
    "Send a shipping update to a buyer via encrypted NIP-17 gift-wrapped DM. Includes tracking number, carrier, and estimated delivery time. Also updates the order status to 'shipped' in the database.",
    {
      orderId: z.string().describe("The order ID this shipment is for"),
      buyerPubkey: z.string().describe("The buyer's public key (hex format)"),
      trackingNumber: z.string().describe("Shipping tracking number"),
      shippingCarrier: z
        .string()
        .describe("Shipping carrier name (e.g. 'USPS', 'FedEx', 'UPS', 'DHL')"),
      deliveryDays: z
        .number()
        .nonnegative()
        .describe("Estimated number of days until delivery"),
      productAddress: z
        .string()
        .optional()
        .describe("Product address (format: 30402:pubkey:dTag) for context"),
      productTitle: z
        .string()
        .optional()
        .describe("Product title for the message text"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const { getMcpOrder, updateMcpOrderStatus } =
          await import("@/mcp/tools/purchase-tools");
        const etaTimestamp = shippingEta(
          params.deliveryDays,
          "days",
          startTime
        );
        if (etaTimestamp === null) {
          return errorResponse(
            "Invalid delivery estimate",
            invalidShippingEstimate,
            startTime
          );
        }
        const order = await getMcpOrder(params.orderId);

        if (!order) {
          return errorResponse(
            "Order not found",
            `No order found with ID "${params.orderId}"`,
            startTime
          );
        }

        if (
          !canActorSendShippingUpdate(order, apiKey.pubkey, params.buyerPubkey)
        ) {
          return errorResponse(
            "Unauthorized order update",
            "Only the seller for this order can send shipping updates to the recorded buyer.",
            startTime
          );
        }

        const senderPubkey = signer.getPubKey();
        const defaultRelays = getDefaultRelays();
        const relayHint: string =
          defaultRelays.length > 0 ? defaultRelays[0]! : "wss://relay.damus.io";

        const currentTimestamp = Math.floor(Date.now() / 1000);
        const humanReadableDate = new Date(
          etaTimestamp * 1000
        ).toLocaleDateString("en-US", {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
        });

        const message = params.productTitle
          ? `Your order${
              params.productTitle ? ` of "${params.productTitle}"` : ""
            } is expected to arrive on ${humanReadableDate}. Your ${
              params.shippingCarrier
            } tracking number is: ${params.trackingNumber}`
          : `Your order is expected to arrive on ${humanReadableDate}. Your ${params.shippingCarrier} tracking number is: ${params.trackingNumber}`;

        const innerTags: string[][] = [
          ["p", order.buyer_pubkey, relayHint],
          ["subject", "shipping-info"],
          ["order", params.orderId],
          ["b", order.buyer_pubkey],
          ["type", "4"],
          ["status", "shipped"],
          ["tracking", params.trackingNumber],
          ["carrier", params.shippingCarrier],
          ["eta", etaTimestamp.toString()],
        ];

        if (params.productAddress) {
          innerTags.push([
            "item",
            params.productAddress,
            String(order.quantity || 1),
          ]);
        }

        const innerEvent = {
          pubkey: senderPubkey,
          created_at: currentTimestamp,
          content: message,
          kind: 14,
          tags: innerTags,
        };

        const innerEventForHash = { ...innerEvent, id: "", sig: "" };
        const innerEventId = getEventHash(innerEventForHash as any);
        const fullInnerEvent = { id: innerEventId, ...innerEvent };

        const buyerWrap = await createGiftWrapEvent(
          JSON.stringify(fullInnerEvent),
          order.buyer_pubkey,
          { signer }
        );

        const relayManager = new McpRelayManager(withBlastr(defaultRelays));

        let delivery: RelayDelivery;
        try {
          await cacheEvent(buyerWrap as any);
          delivery = await publishOrQueue(
            relayManager,
            buyerWrap,
            senderPubkey
          );
        } finally {
          relayManager.close();
        }

        const updatedOrder = await updateMcpOrderStatus(
          params.orderId,
          "shipped",
          apiKey.pubkey
        );

        if (!updatedOrder) {
          return errorResponse(
            "Unauthorized order update",
            "Unable to mark this order as shipped for your account.",
            startTime
          );
        }

        return successResponse(
          {
            orderId: params.orderId,
            buyerPubkey: order.buyer_pubkey,
            trackingNumber: params.trackingNumber,
            carrier: params.shippingCarrier,
            estimatedDelivery: humanReadableDate,
            etaTimestamp,
            status: "shipped",
            messageSent: delivery.relayDelivered,
            ...delivery,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to send shipping update",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "update_order_status",
    "Update the status of an order and optionally notify the counterparty via encrypted DM. Sellers can confirm, ship, or mark orders delivered. Buyers can cancel orders.",
    {
      orderId: z.string().describe("The order ID to update"),
      status: z
        .enum(["confirmed", "shipped", "delivered", "cancelled"])
        .describe("New order status"),
      buyerPubkey: z
        .string()
        .optional()
        .describe(
          "Buyer's pubkey (hex format) — optional confirmation when seller sends a notification DM"
        ),
      message: z
        .string()
        .optional()
        .describe(
          "Custom message to include in the notification DM to the buyer/seller"
        ),
      productAddress: z
        .string()
        .optional()
        .describe("Product address for context in the notification"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const { getMcpOrder, updateMcpOrderStatus } =
          await import("@/mcp/tools/purchase-tools");
        const order = await getMcpOrder(params.orderId);

        if (!order) {
          return errorResponse(
            "Order not found",
            `No order found with ID "${params.orderId}"`,
            startTime
          );
        }

        if (
          !canActorUpdateMcpOrderStatus(order, params.status, apiKey.pubkey)
        ) {
          return errorResponse(
            "Unauthorized order update",
            params.status === "cancelled"
              ? "Only the buyer for this order can cancel it."
              : `Only the seller for this order can mark it as ${params.status}.`,
            startTime
          );
        }

        if (params.buyerPubkey && params.buyerPubkey !== order.buyer_pubkey) {
          return errorResponse(
            "Buyer mismatch",
            `Provided buyer pubkey does not match order "${params.orderId}"`,
            startTime
          );
        }

        const updatedOrder = await updateMcpOrderStatus(
          params.orderId,
          params.status,
          apiKey.pubkey
        );

        if (!updatedOrder) {
          return errorResponse(
            "Unauthorized order update",
            `Unable to update order "${params.orderId}" for your account`,
            startTime
          );
        }

        let notificationSent = false;
        let notificationWarning: string | undefined;
        let delivery: RelayDelivery | undefined;

        const isBuyerCancellation = params.status === "cancelled";
        const recipientPubkey = isBuyerCancellation
          ? order.seller_pubkey
          : order.buyer_pubkey;

        const shouldSendNotification = Boolean(
          isBuyerCancellation || (params.buyerPubkey && params.message)
        );

        if (shouldSendNotification) {
          try {
            const senderPubkey = signer.getPubKey();
            const defaultRelays = getDefaultRelays();
            const relayHint: string =
              defaultRelays.length > 0
                ? defaultRelays[0]!
                : "wss://relay.damus.io";

            const subjectMap: Record<string, string> = {
              confirmed: "order-info",
              shipped: "shipping-info",
              delivered: "order-completed",
              cancelled: "order-info",
            };

            const wireStatusMap: Record<string, string> = {
              confirmed: "confirmed",
              shipped: "shipped",
              delivered: "completed",
              cancelled: "canceled",
            };

            let resolvedProductAddress = params.productAddress;
            if (!resolvedProductAddress) {
              try {
                const { fetchProductByIdFromDb } =
                  await import("@/utils/db/db-service");
                const productEvent = await fetchProductByIdFromDb(
                  order.product_id
                );
                if (productEvent) {
                  const dTag =
                    productEvent.tags?.find(
                      (t: string[]) => t[0] === "d"
                    )?.[1] || productEvent.id;
                  resolvedProductAddress = `30402:${order.seller_pubkey}:${dTag}`;
                }
              } catch {}
            }
            if (!resolvedProductAddress) {
              resolvedProductAddress = order.product_id.includes(":")
                ? order.product_id
                : `30402:${order.seller_pubkey}:${order.product_id}`;
            }

            const innerTags: string[][] = [
              ["p", recipientPubkey, relayHint],
              ["subject", subjectMap[params.status] || "order-info"],
              ["order", params.orderId],
              ["status", wireStatusMap[params.status] || params.status],
              ["b", order.buyer_pubkey],
            ];
            if (resolvedProductAddress) {
              innerTags.push([
                "item",
                resolvedProductAddress,
                String(order.quantity || 1),
              ]);
            }

            const messageText =
              params.message && params.message.trim().length > 0
                ? params.message.trim()
                : isBuyerCancellation
                  ? "Order has been cancelled by the buyer."
                  : "";

            const innerEvent = {
              pubkey: senderPubkey,
              created_at: Math.floor(Date.now() / 1000),
              content: messageText,
              kind: 14,
              tags: innerTags,
            };

            const innerEventForHash = { ...innerEvent, id: "", sig: "" };
            const innerEventId = getEventHash(innerEventForHash as any);
            const fullInnerEvent = { id: innerEventId, ...innerEvent };

            const wrapEvent = await createGiftWrapEvent(
              JSON.stringify(fullInnerEvent),
              recipientPubkey,
              { signer }
            );

            const relayManager = new McpRelayManager(withBlastr(defaultRelays));
            try {
              await cacheEvent(wrapEvent as any);
              delivery = await publishOrQueue(
                relayManager,
                wrapEvent,
                senderPubkey
              );
              notificationSent = delivery.relayDelivered;
              if (!delivery.relayDelivered) {
                const update = isBuyerCancellation
                  ? "Order was cancelled"
                  : "Order status was updated";
                const retry = delivery.queuedForRetry
                  ? "It is queued for retry."
                  : "It could not be queued for retry.";
                notificationWarning = `${update} in the database, but no relay accepted the notification DM. ${retry}`;
              }
            } finally {
              relayManager.close();
            }
          } catch (dmError) {
            console.error("Failed to send status notification DM:", dmError);
            notificationWarning = isBuyerCancellation
              ? "Order was cancelled in the database, but the notification DM could not be delivered to the seller."
              : "Order status was updated in the database, but the notification DM could not be delivered.";
          }
        }

        return successResponse(
          {
            orderId: params.orderId,
            status: params.status,
            orderUpdated: true,
            notificationSent,
            ...delivery,
            ...(notificationWarning ? { warning: notificationWarning } : {}),
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to update order status",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "list_messages",
    "Fetch and decrypt your incoming messages (NIP-17 gift-wrapped DMs). Returns decrypted message content, sender, subject, and read status. Use to check inquiries, order messages, address changes, and other DMs.",
    {
      unreadOnly: z
        .boolean()
        .optional()
        .describe("Only return unread messages (default false)"),
      subject: z
        .string()
        .optional()
        .describe(
          "Filter by subject tag: 'listing-inquiry', 'order-payment', 'order-info', 'address-change', 'shipping-info', 'order-completed', or any custom subject"
        ),
      limit: z
        .number()
        .optional()
        .describe("Max number of messages to return (default 20)"),
      senderPubkey: z
        .string()
        .optional()
        .describe("Filter by sender pubkey (hex format)"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const { fetchAllMessagesFromDb } =
          await import("@/utils/db/db-service");

        const allMessages = await fetchAllMessagesFromDb(apiKey.pubkey);

        let filtered = allMessages;
        if (params.unreadOnly) {
          filtered = filtered.filter((m) => !m.is_read);
        }

        const limit = params.limit || 20;
        // Without a subject or sender filter, look at a bounded window so we
        // don't decrypt the whole inbox. With one, the matches can sit
        // anywhere in the inbox, so keep scanning until there are enough.
        const hasContentFilter = Boolean(params.subject || params.senderPubkey);
        const candidates = hasContentFilter
          ? filtered
          : filtered.slice(0, limit * 3);

        const decryptedMessages: any[] = [];

        for (const msg of candidates) {
          // One extra match tells us whether there is a next page.
          if (decryptedMessages.length > limit) break;

          try {
            // Rejects rumors whose pubkey does not match the seal signer,
            // so the reported sender cannot be forged.
            const innerMessage = await unwrapGiftWrap(msg, signer);
            if (!innerMessage) continue;

            const tags = innerMessage.tags;
            const tagsMap = new Map<string, string>();
            for (const tag of tags) {
              if (tag.length >= 2) {
                tagsMap.set(tag[0]!, tag[1]!);
              }
            }

            const msgSubject = tagsMap.get("subject") || "general";

            if (params.subject && msgSubject !== params.subject) continue;
            if (
              params.senderPubkey &&
              innerMessage.pubkey !== params.senderPubkey
            )
              continue;

            decryptedMessages.push({
              eventId: msg.id,
              senderPubkey: innerMessage.pubkey,
              content: innerMessage.content,
              subject: msgSubject,
              orderId: tagsMap.get("order") || null,
              productAddress: tagsMap.get("a") || null,
              address: tagsMap.get("address") || null,
              createdAt: innerMessage.created_at,
              isRead: msg.is_read,
            });
          } catch {
            continue;
          }
        }

        return successResponse(
          {
            messages: decryptedMessages.slice(0, limit),
            total: Math.min(decryptedMessages.length, limit),
            hasMore: decryptedMessages.length > limit,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to list messages",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "mark_messages_read",
    "Mark specific messages as read by their event IDs.",
    {
      messageIds: z
        .array(z.string())
        .describe("Array of message event IDs to mark as read"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();

      try {
        let updatedCount = 0;
        if (params.messageIds.length > 0) {
          const { getDbPool } = await import("@/utils/db/db-service");
          const pool = getDbPool();
          let client;
          try {
            client = await pool.connect();
            const result = await client.query(
              `UPDATE message_events
               SET is_read = TRUE
               WHERE id = ANY($1)
                 AND (
                   pubkey = $2
                   OR EXISTS (
                     SELECT 1
                     FROM jsonb_array_elements(tags) elem
                     WHERE elem->>0 = 'p' AND elem->>1 = $2
                   )
                 )`,
              [params.messageIds, apiKey.pubkey]
            );
            updatedCount = result?.rowCount ?? 0;
          } finally {
            if (client) client.release();
          }
        }

        return successResponse(
          {
            markedRead: updatedCount,
            messageIds: params.messageIds,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to mark messages as read",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "set_relay_list",
    "Publish your relay list (kind 10002, NIP-65). Configures which relays you read from and write to.",
    {
      relays: z
        .array(
          z.object({
            url: z.string().describe("Relay WebSocket URL (wss://...)"),
            type: z
              .enum(["read", "write", "both"])
              .optional()
              .describe("Relay type: 'read', 'write', or 'both' (default)"),
          })
        )
        .describe("Array of relay configurations"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const tags: string[][] = [];
        for (const relay of params.relays) {
          if (relay.type === "read") {
            tags.push(["r", relay.url, "read"]);
          } else if (relay.type === "write") {
            tags.push(["r", relay.url, "write"]);
          } else {
            tags.push(["r", relay.url]);
          }
        }

        const eventTemplate: EventTemplate = {
          kind: 10002,
          created_at: Math.floor(Date.now() / 1000),
          tags,
          content: "",
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);
        await cacheEvent(signedEvent).catch(console.error);

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            relayCount: params.relays.length,
            relays: params.relays,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to set relay list",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "set_blossom_servers",
    "Publish your Blossom media server list (kind 10063). Configures which servers to use for media uploads.",
    {
      servers: z.array(z.string()).describe("Array of Blossom server URLs"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const tags: string[][] = params.servers.map((s: string) => [
          "server",
          s,
        ]);

        const eventTemplate: EventTemplate = {
          kind: 10063,
          created_at: Math.floor(Date.now() / 1000),
          tags,
          content: "",
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);
        await cacheEvent(signedEvent).catch(console.error);

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            serverCount: params.servers.length,
            servers: params.servers,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to set blossom servers",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "upload_media",
    "Upload media to a Blossom server. Creates a signed authorization event (kind 24242) and uploads the file. Returns the URL of the uploaded media.",
    {
      fileBase64: z.string().describe("Base64-encoded file content"),
      fileName: z.string().describe("File name with extension"),
      mimeType: z
        .string()
        .describe("MIME type of the file (e.g. 'image/jpeg', 'image/png')"),
      serverUrl: z
        .string()
        .optional()
        .describe(
          "Blossom server URL to upload to (default: https://cdn.nostrcheck.me)"
        ),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const safeTarget = await resolveSafeBlossomServerUrl(
          params.serverUrl ?? DEFAULT_BLOSSOM_SERVER_URL
        );
        if (!safeTarget.ok) {
          return errorResponse(
            "Invalid serverUrl",
            safeTarget.error,
            startTime
          );
        }

        const fileBuffer = Buffer.from(params.fileBase64, "base64");
        const binaryData = new Uint8Array(
          fileBuffer.buffer as ArrayBuffer,
          fileBuffer.byteOffset,
          fileBuffer.byteLength
        );
        const { createHash: cryptoCreateHash } = await import("node:crypto");
        const hash = cryptoCreateHash("sha256")
          .update(binaryData)
          .digest("hex");

        const authEvent: EventTemplate = {
          kind: 24242,
          content: `Upload ${params.fileName}`,
          created_at: Math.floor(Date.now() / 1000),
          tags: [
            ["t", "upload"],
            ["x", hash],
            ["size", binaryData.length.toString()],
            [
              "expiration",
              Math.floor((Date.now() + 24 * 60 * 60 * 1000) / 1000).toString(),
            ],
          ],
        };

        const signedAuth = signer.sign(authEvent);
        const authBase64 = Buffer.from(JSON.stringify(signedAuth)).toString(
          "base64"
        );
        const authorization = `Nostr ${authBase64}`;

        const maxErrorBytes = 8 * 1024;
        const maxSuccessBytes = 64 * 1024;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30_000);
        let response: Response;
        try {
          response = await fetch(safeTarget.uploadUrl, {
            method: "PUT",
            body: new Blob([binaryData], {
              type: params.mimeType,
            }),
            headers: {
              authorization,
              "content-type": params.mimeType,
            },
            redirect: "manual",
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout);
        }

        if (
          response.type === "opaqueredirect" ||
          (response.status >= 300 && response.status < 400)
        ) {
          await response.body?.cancel?.().catch(() => {});
          return errorResponse(
            "Upload failed",
            "Blossom server redirects are not allowed",
            startTime
          );
        }

        if (!response.ok) {
          const { text: errorText, truncated } = await readBoundedResponseText(
            response,
            maxErrorBytes
          );
          const suffix = truncated ? "... (truncated)" : "";
          return errorResponse(
            "Upload failed",
            `Server responded with ${response.status}: ${errorText}${suffix}`,
            startTime
          );
        }

        const rawContentLength = response.headers?.get?.("content-length");
        const parsedContentLength = rawContentLength
          ? Number(rawContentLength)
          : NaN;
        if (
          Number.isFinite(parsedContentLength) &&
          parsedContentLength > maxSuccessBytes
        ) {
          await response.body?.cancel?.().catch(() => {});
          return errorResponse(
            "Upload failed",
            "Blossom server response exceeded maximum allowed size",
            startTime
          );
        }

        let result: { url?: string; sha256?: string; size?: number };
        if (response.body?.getReader) {
          const { text: bodyText, truncated } = await readBoundedResponseText(
            response,
            maxSuccessBytes
          );
          if (truncated) {
            return errorResponse(
              "Upload failed",
              "Blossom server response exceeded maximum allowed size",
              startTime
            );
          }
          result = JSON.parse(bodyText);
        } else {
          result = await response.json();
        }

        return successResponse(
          {
            url: result.url,
            sha256: result.sha256 || hash,
            size: result.size || binaryData.length,
            serverUrl: safeTarget.serverUrl,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to upload media",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "create_discount_code",
    "Create a discount code for your shop. Codes are percentage-based and can have optional expiration dates.",
    {
      code: z.string().describe("Discount code string (e.g. 'SUMMER20')"),
      discountPercentage: z
        .number()
        .gt(0)
        .max(100)
        .describe("Discount percentage, greater than 0 and at most 100"),
      expiration: z
        .number()
        .optional()
        .describe("Expiration as Unix timestamp (optional)"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const pubkey = signer.getPubKey();
        const signedEvent = signer.sign(
          buildSignedHttpRequestProofTemplate(
            buildDiscountCodeCreateProof({
              code: params.code,
              pubkey,
              discountPercentage: params.discountPercentage,
              expiration: params.expiration,
            })
          )
        );
        const res = await invokeDiscountCodes({
          method: "POST",
          path: "/api/db/discount-codes",
          headers: {
            "Content-Type": "application/json",
            [SIGNED_EVENT_HEADER]: JSON.stringify(signedEvent),
          },
          body: {
            code: params.code,
            pubkey,
            discountPercentage: params.discountPercentage,
            expiration: params.expiration,
          },
        });
        const data = await res.json();
        if (!res.ok) {
          return errorResponse(
            "Failed to create discount code",
            data.error || "Unknown error",
            startTime
          );
        }
        return successResponse(
          {
            code: params.code,
            discountPercentage: params.discountPercentage,
            expiration: params.expiration,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to create discount code",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "delete_discount_code",
    "Delete one of your discount codes.",
    {
      code: z.string().describe("Discount code to delete"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const pubkey = signer.getPubKey();
        const signedEvent = signer.sign(
          buildSignedHttpRequestProofTemplate(
            buildDiscountCodeDeleteProof({
              code: params.code,
              pubkey,
            })
          )
        );
        const res = await invokeDiscountCodes({
          method: "DELETE",
          path: "/api/db/discount-codes",
          headers: {
            "Content-Type": "application/json",
            [SIGNED_EVENT_HEADER]: JSON.stringify(signedEvent),
          },
          body: { code: params.code, pubkey },
        });
        const data = await res.json();
        if (!res.ok) {
          return errorResponse(
            "Failed to delete discount code",
            data.error || "Unknown error",
            startTime
          );
        }
        return successResponse({ code: params.code, deleted: true }, startTime);
      } catch (error) {
        return errorResponse(
          "Failed to delete discount code",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "list_discount_codes",
    "List your shop's discount codes.",
    {},
    async () => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const pubkey = signer.getPubKey();
        const signedEvent = signer.sign(
          buildSignedHttpRequestProofTemplate(
            buildDiscountCodesListProof(pubkey)
          )
        );
        const res = await invokeDiscountCodes({
          method: "GET",
          path: `/api/db/discount-codes?pubkey=${pubkey}`,
          headers: {
            [SIGNED_EVENT_HEADER]: JSON.stringify(signedEvent),
          },
        });
        const data = await res.json();
        return successResponse(
          {
            count: Array.isArray(data) ? data.length : 0,
            codes: data,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to list discount codes",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "get_cashu_balance",
    "Check your Cashu wallet balance by querying stored proof events.",
    {
      mintUrl: z.string().optional().describe("Filter by specific mint URL"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const balance = await getAgentWalletBalance(signer, params.mintUrl);
        return successResponse({ ...balance, unit: "sats" }, startTime);
      } catch (error) {
        return walletErrorResponse(
          "Failed to get Cashu balance",
          error,
          startTime
        );
      }
    }
  );

  reg(
    "receive_cashu_tokens",
    "Receive a Cashu token. The token is swapped at its mint so the proofs are yours alone, then stored as an encrypted proof event (kind 7375). Spent, duplicate and forged tokens are rejected.",
    {
      token: z.string().describe("Serialized Cashu token string to receive"),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const received = await receiveAgentCashuToken(signer, params.token);
        return successResponse(received, startTime);
      } catch (error) {
        return walletErrorResponse(
          "Failed to receive Cashu tokens",
          error,
          startTime
        );
      }
    }
  );

  reg(
    "set_cashu_mints",
    "Configure your Cashu wallet mints by publishing a wallet configuration event (kind 17375).",
    {
      mints: z
        .array(z.string())
        .describe(
          "Array of Cashu mint URLs (e.g. ['https://mint.minibits.cash/Bitcoin'])"
        ),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const pubkey = signer.getPubKey();
        const mintTags = params.mints.map((m: string) => ["mint", m]);
        const encryptedContent = signer.encrypt(
          pubkey,
          JSON.stringify(mintTags)
        );

        const relays = withBlastr(getDefaultRelays());
        const tags: string[][] = [["d", pubkey]];
        for (const relay of relays) {
          tags.push(["relay", relay]);
        }

        const eventTemplate: EventTemplate = {
          kind: 17375,
          created_at: Math.floor(Date.now() / 1000),
          tags,
          content: encryptedContent,
        };

        const { event: signedEvent, delivery } =
          await signAndPublishEventWithDelivery(signer, eventTemplate);

        return successResponse(
          {
            eventId: signedEvent.id,
            ...withDeliveryWarning(delivery),
            mints: params.mints,
            mintCount: params.mints.length,
          },
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to set Cashu mints",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );

  reg(
    "send_cashu_payment",
    "Pay a Lightning invoice from your stored Cashu wallet. Only the proofs needed for the invoice are spent; the change stays in your wallet.",
    {
      invoice: z.string().describe("Lightning invoice (bolt11) to pay"),
      mintUrl: z
        .string()
        .optional()
        .describe(
          "Cashu mint URL to use for melting (default: https://mint.minibits.cash/Bitcoin)"
        ),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const payment = await payInvoiceFromAgentWallet(
          signer,
          params.invoice,
          params.mintUrl
        );
        return successResponse(payment, startTime);
      } catch (error) {
        return walletErrorResponse(
          "Failed to send Cashu payment",
          error,
          startTime
        );
      }
    }
  );

  reg(
    "manage_custom_domain",
    "Verify and register a custom domain for your Shopstr storefront. Checks that the domain's CNAME or A record points to shopstr.market and that a TXT record at _shopstr-verify.<domain> holds your pubkey, then records the mapping in the database.",
    {
      domain: z
        .string()
        .describe(
          "Custom domain to verify and register (e.g. 'shop.myfarm.com')"
        ),
      action: z
        .enum(["verify", "register", "remove"])
        .describe(
          "'verify' checks DNS records, 'register' verifies and saves the mapping, 'remove' deletes the mapping"
        ),
      shopSlug: z
        .string()
        .optional()
        .describe(
          "Optional. Your shop slug is read from your account. If given, it must match."
        ),
    },
    async (params) => {
      const startTime = Date.now();
      if (apiKey.permissions !== "full_access") return permissionError();
      const signer = await getSigner(apiKey);
      if (!signer) return noSignerError();

      try {
        const pubkey = signer.getPubKey();

        if (params.action === "remove") {
          const pool = await getDbPool();
          const removing =
            normalizeCustomDomain(params.domain) ?? params.domain;
          await detachCustomDomainFromProvider(removing);
          await pool.query(
            `DELETE FROM custom_domains WHERE pubkey = $1 AND domain = $2`,
            [pubkey, removing]
          );
          return successResponse(
            { domain: params.domain, removed: true },
            startTime
          );
        }

        const domain = normalizeCustomDomain(params.domain);
        if (!domain) {
          return errorResponse(
            "Invalid domain",
            `${params.domain} is not a valid custom domain. Use a domain you own, like shop.myfarm.com.`,
            startTime
          );
        }

        const { dnsOk, cnameOk, aOk, resolvedCname, resolvedIps } =
          await checkCustomDomainDns(domain);
        const ownership = customDomainOwnershipRecord(domain, pubkey);
        const ownershipOk = await hasCustomDomainOwnershipRecord(
          domain,
          pubkey
        );
        const ownershipStep = `add a TXT record at ${ownership.host} with the value ${ownership.value}`;

        if (params.action === "verify") {
          const steps = [
            ...(dnsOk
              ? []
              : [
                  `Please add a CNAME record pointing ${domain} to ${getCustomDomainCnameTarget()}, or an A record pointing to ${getCustomDomainKnownIps()[0]}.`,
                ]),
            ...(ownershipOk
              ? []
              : [
                  dnsOk
                    ? `Add a TXT record at ${ownership.host} with the value ${ownership.value}.`
                    : `Then ${ownershipStep}.`,
                ]),
          ];
          return successResponse(
            {
              domain,
              dnsOk,
              cnameOk,
              aOk,
              resolvedCname,
              resolvedIps,
              ownershipOk,
              ownershipRecord: ownership,
              instructions:
                steps.length === 0
                  ? "DNS is correctly configured."
                  : steps.join(" "),
            },
            startTime
          );
        }

        if (params.action === "register" && isVercelCustomDomainProvider()) {
          const pool = await getDbPool();
          const slugResult = await pool.query(
            "SELECT slug FROM shop_slugs WHERE pubkey = $1",
            [pubkey]
          );
          const shopSlug: string | undefined = slugResult.rows[0]?.slug;
          if (!shopSlug) {
            return errorResponse(
              "No shop slug",
              "Set up a shop slug with register_shop_slug before registering a custom domain.",
              startTime
            );
          }
          await pool.query(
            `INSERT INTO custom_domains (pubkey, domain, shop_slug, verified, status)
             VALUES ($1, $2, $3, FALSE, 'pending')
             ON CONFLICT (pubkey) DO UPDATE
               SET domain = EXCLUDED.domain,
                   shop_slug = EXCLUDED.shop_slug,
                   verified = FALSE,
                   status = 'pending',
                   updated_at = NOW()`,
            [pubkey, domain, shopSlug]
          );
          const attached = await attachCustomDomainToProvider(pubkey, domain);
          return successResponse(
            {
              domain,
              shopSlug,
              registered: true,
              status: attached.status,
              records: attached.dnsRecords,
              error: attached.lastError,
            },
            startTime
          );
        }

        if (params.action === "verify" && isVercelCustomDomainProvider()) {
          const refreshed = await refreshCustomDomainStatus(pubkey, domain);
          return successResponse(
            {
              domain,
              status: refreshed.status,
              verified: refreshed.verified,
              records: refreshed.dnsRecords,
              error: refreshed.lastError,
            },
            startTime
          );
        }

        if (params.action === "register") {
          if (!dnsOk) {
            return errorResponse(
              "DNS verification failed",
              `Domain ${domain} does not point to ${getCustomDomainCnameTarget()}. Please configure your DNS first.`,
              startTime
            );
          }
          if (!ownershipOk) {
            return errorResponse(
              "Ownership verification failed",
              `Add a TXT record at ${ownership.host} with the value ${ownership.value}, then try again.`,
              startTime
            );
          }
          const pool = await getDbPool();
          const slugResult = await pool.query(
            "SELECT slug FROM shop_slugs WHERE pubkey = $1",
            [pubkey]
          );
          const shopSlug: string | undefined = slugResult.rows[0]?.slug;
          if (!shopSlug) {
            return errorResponse(
              "No shop slug",
              "Set up a shop slug with register_shop_slug before registering a custom domain.",
              startTime
            );
          }
          if (params.shopSlug && params.shopSlug !== shopSlug) {
            return errorResponse(
              "Shop slug mismatch",
              `shopSlug does not match your shop slug "${shopSlug}".`,
              startTime
            );
          }
          try {
            await pool.query(
              `INSERT INTO custom_domains (pubkey, domain, shop_slug, verified)
               VALUES ($1, $2, $3, TRUE)
               ON CONFLICT (pubkey) DO UPDATE
                 SET domain = EXCLUDED.domain,
                     shop_slug = EXCLUDED.shop_slug,
                     verified = TRUE,
                     updated_at = NOW()`,
              [pubkey, domain, shopSlug]
            );
          } catch (error) {
            if ((error as { code?: string })?.code === "23505") {
              return errorResponse(
                "Domain already registered",
                `Domain ${domain} is already registered to another account.`,
                startTime
              );
            }
            throw error;
          }
          return successResponse(
            {
              domain,
              shopSlug,
              registered: true,
              dnsOk,
            },
            startTime
          );
        }

        return errorResponse(
          "Invalid action",
          `Unknown action: ${params.action}`,
          startTime
        );
      } catch (error) {
        return errorResponse(
          "Failed to manage custom domain",
          error instanceof Error ? error.message : "Unknown error",
          startTime
        );
      }
    }
  );
}

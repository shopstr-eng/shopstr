import { StorefrontColorScheme, StorefrontFooter } from "@/utils/types/types";
import {
  POLICY_LABELS,
  POLICY_KEYS,
  POLICY_SLUGS,
  getDefaultPolicies,
} from "@/utils/storefront-policies";
import Link from "next/link";
import { useContext } from "react";
import { getNavTextColor } from "@/utils/storefront-colors";
import {
  getShopstrHandoffHref,
  isExternalStorefrontHref,
  sanitizeStorefrontNavHref,
  sanitizeStorefrontSocialLink,
} from "@/utils/storefront-links";
import { ShopstrHandoffContext } from "./shopstr-handoff-context";

interface StorefrontFooterProps {
  footer: StorefrontFooter;
  colors: StorefrontColorScheme;
  shopName: string;
  shopSlug: string;
}

const SOCIAL_ICONS: Record<string, string> = {
  instagram: "📷",
  x: "𝕏",
  facebook: "📘",
  youtube: "▶",
  tiktok: "♪",
  telegram: "✈",
  website: "🌐",
  email: "✉",
  other: "🔗",
};

export default function StorefrontFooterComponent({
  footer,
  colors,
  shopName,
  shopSlug,
}: StorefrontFooterProps) {
  const socialLinks = footer.socialLinks || [];
  const navLinks = footer.navLinks || [];
  const showPoweredBy = footer.showPoweredBy !== false;

  const policies = footer.policies || {};
  const defaults = getDefaultPolicies(shopName);

  const enabledPolicies = POLICY_KEYS.filter((key) => {
    const policy = policies[key] || defaults[key];
    return policy && policy.enabled;
  });

  const footerTextColor = getNavTextColor(colors.secondary);
  const handoff = useContext(ShopstrHandoffContext);
  const policyBase = shopSlug ? `/shop/${shopSlug}` : "";

  return (
    <footer
      className="border-t px-4 py-12 md:px-6"
      style={{
        backgroundColor: colors.secondary,
        borderColor: colors.primary + "22",
        color: footerTextColor,
      }}
    >
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-col items-center gap-8 md:flex-row md:items-start md:justify-between">
          <div className="text-center md:text-left">
            <h3 className="font-heading text-lg font-bold">{shopName}</h3>
            {footer.text && (
              <p className="font-body mt-2 max-w-sm text-sm opacity-60">
                {footer.text}
              </p>
            )}
          </div>

          {navLinks.length > 0 && (
            <div className="flex flex-wrap justify-center gap-x-6 gap-y-2">
              {navLinks.map((link, idx) => {
                const navHref = sanitizeStorefrontNavHref(link, shopSlug);
                const handoffHref = getShopstrHandoffHref(navHref, handoff);
                const href = handoffHref ?? navHref;

                if (handoffHref) {
                  return (
                    <a
                      key={idx}
                      href={href}
                      className="font-body text-sm opacity-60 transition-opacity hover:opacity-100"
                      style={{ color: footerTextColor }}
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
                      className="font-body text-sm opacity-60 transition-opacity hover:opacity-100"
                      style={{ color: footerTextColor }}
                    >
                      {link.label}
                    </a>
                  );
                }

                return (
                  <Link
                    key={idx}
                    href={href}
                    className="font-body text-sm opacity-60 transition-opacity hover:opacity-100"
                    style={{ color: footerTextColor }}
                  >
                    {link.label}
                  </Link>
                );
              })}
            </div>
          )}

          {socialLinks.length > 0 && (
            <div className="flex gap-4">
              {socialLinks.map((social, idx) => {
                const href = sanitizeStorefrontSocialLink(social.url);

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
                    className="flex h-10 w-10 items-center justify-center rounded-full text-lg transition-transform hover:scale-110"
                    style={{
                      backgroundColor: colors.primary + "22",
                      color: colors.primary,
                    }}
                    title={social.label || social.platform}
                  >
                    {SOCIAL_ICONS[social.platform] || SOCIAL_ICONS.other}
                  </a>
                );
              })}
            </div>
          )}
        </div>

        {enabledPolicies.length > 0 && (
          <div
            className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2 border-t pt-6"
            style={{ borderColor: footerTextColor + "11" }}
          >
            {enabledPolicies.map((key) => (
              <Link
                key={key}
                href={`${policyBase}/${POLICY_SLUGS[key]}`}
                className="font-body text-xs opacity-40 transition-opacity hover:opacity-80"
                style={{ color: footerTextColor }}
              >
                {POLICY_LABELS[key]}
              </Link>
            ))}
          </div>
        )}

        {showPoweredBy && (
          <div
            className={`${
              enabledPolicies.length > 0 ? "mt-4" : "mt-8 border-t pt-6"
            } text-center text-sm opacity-40`}
            style={
              enabledPolicies.length > 0
                ? {}
                : { borderColor: footerTextColor + "11" }
            }
          >
            Powered by{" "}
            {handoff ? (
              <a
                href={handoff.origin}
                className="underline"
                style={{ color: colors.primary }}
              >
                Shopstr
              </a>
            ) : (
              <Link
                href="/"
                className="underline"
                style={{ color: colors.primary }}
              >
                Shopstr
              </Link>
            )}
          </div>
        )}
      </div>
    </footer>
  );
}

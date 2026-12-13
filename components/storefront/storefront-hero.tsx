import { useEffect, useState } from "react";
import { StorefrontColorScheme } from "@/utils/types/types";
import { sanitizeUrl } from "@braintree/sanitize-url";
import { getNavTextColor } from "@/utils/storefront-colors";

interface StorefrontHeroProps {
  shopName: string;
  shopAbout: string;
  bannerUrl: string;
  pictureUrl: string;
  colors: StorefrontColorScheme;
  productCount: number;
  reviewCount: number;
}

export default function StorefrontHero({
  shopName,
  shopAbout,
  bannerUrl,
  pictureUrl,
  colors,
  productCount,
  reviewCount,
}: StorefrontHeroProps) {
  // Text sits on the secondary-colored hero background — use luminance-based contrast.
  const heroTextColor = getNavTextColor(colors.secondary);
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

  return (
    <div
      className="relative overflow-hidden"
      style={{ backgroundColor: colors.secondary }}
    >
      {showBanner && (
        <div className="absolute inset-0">
          <img
            src={safeBannerUrl}
            alt=""
            className="h-full w-full object-cover opacity-30"
            onError={() => setBannerError(true)}
          />
          <div
            className="absolute inset-0"
            style={{
              background: `linear-gradient(to bottom, ${colors.secondary}99, ${colors.secondary})`,
            }}
          />
        </div>
      )}

      <div className="relative mx-auto flex max-w-6xl flex-col items-center px-6 pt-28 pb-12 text-center md:pt-32 md:pb-16">
        {canShowPicture ? (
          <img
            src={safePictureUrl}
            alt={shopName}
            className="mb-6 h-24 w-24 rounded-full border-4 object-cover shadow-lg md:h-32 md:w-32"
            style={{ borderColor: colors.primary }}
            onError={() => setPictureError(true)}
          />
        ) : (
          pictureUrl &&
          shopInitial && (
            <div
              role="img"
              aria-label={shopName}
              className="mb-6 flex h-24 w-24 items-center justify-center rounded-full border-4 text-3xl font-bold shadow-lg md:h-32 md:w-32 md:text-4xl"
              style={{
                borderColor: colors.primary,
                backgroundColor: colors.primary + "22",
                color: heroTextColor,
              }}
            >
              {shopInitial}
            </div>
          )
        )}

        <h1
          className="text-4xl font-bold md:text-5xl"
          style={{ color: heroTextColor }}
        >
          {shopName}
        </h1>

        {shopAbout && (
          <p
            className="mt-4 max-w-xl text-lg"
            style={{ color: heroTextColor + "CC" }}
          >
            {shopAbout}
          </p>
        )}

        <div
          className="mt-6 flex items-center gap-6 text-sm"
          style={{ color: heroTextColor + "99" }}
        >
          <span className="flex items-center gap-1">
            <span
              className="text-lg font-bold"
              style={{ color: colors.primary }}
            >
              {productCount}
            </span>{" "}
            products
          </span>
          {reviewCount > 0 && (
            <span className="flex items-center gap-1">
              <span
                className="text-lg font-bold"
                style={{ color: colors.primary }}
              >
                {reviewCount}
              </span>{" "}
              reviews
            </span>
          )}
        </div>

        <a
          href="#products"
          className="mt-8 inline-block rounded-lg px-8 py-3 text-base font-bold transition-transform hover:-translate-y-0.5"
          style={{
            backgroundColor: colors.primary,
            color: colors.secondary,
          }}
        >
          Browse Products
        </a>
      </div>
    </div>
  );
}

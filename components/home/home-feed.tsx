"use client";

import { useContext, useEffect, useState } from "react";
import { ShopMapContext } from "@/utils/context/context";
import { ShopProfile } from "../../utils/types/types";
import { sanitizeUrl } from "@braintree/sanitize-url";
import { useRouter } from "next/router";

import MarketplacePage from "./marketplace";

const HomeFeed = ({
  focusedPubkey,
  setFocusedPubkey,
  selectedSection,
  setSelectedSection,
}: {
  focusedPubkey: string;
  setFocusedPubkey: (value: string) => void;
  selectedSection: string;
  setSelectedSection: (value: string) => void;
}) => {
  const router = useRouter();

  const [shopBannerURL, setShopBannerURL] = useState("");
  const [isFetchingShop, setIsFetchingShop] = useState(false);
  const [bannerError, setBannerError] = useState(false);

  const shopMapContext = useContext(ShopMapContext);

  useEffect(() => {
    setIsFetchingShop(true);
    setBannerError(false);
    if (
      focusedPubkey &&
      shopMapContext.shopData.has(focusedPubkey) &&
      typeof shopMapContext.shopData.get(focusedPubkey) != "undefined"
    ) {
      const shopProfile: ShopProfile | undefined =
        shopMapContext.shopData.get(focusedPubkey);
      if (shopProfile) {
        setShopBannerURL(shopProfile.content.ui.banner);
      }
    }
    setIsFetchingShop(false);
  }, [focusedPubkey, shopMapContext, router.pathname]);

  useEffect(() => {
    setBannerError(false);
  }, [shopBannerURL]);

  const safeBannerUrl = shopBannerURL ? sanitizeUrl(shopBannerURL) : "";
  const showBanner = Boolean(
    focusedPubkey &&
    safeBannerUrl &&
    safeBannerUrl !== "about:blank" &&
    !isFetchingShop &&
    !bannerError
  );

  return (
    <>
      {showBanner && (
        <div className="bg-light-bg dark:bg-dark-bg flex h-auto w-full items-center justify-center bg-cover bg-center">
          <img
            src={safeBannerUrl}
            alt="Shop Banner"
            className="max-h-[210px] w-full items-center justify-center object-cover"
            onError={() => setBannerError(true)}
          />
        </div>
      )}
      <div className="flex flex-1 flex-col">
        <div className="flex min-h-screen flex-1">
          <MarketplacePage
            focusedPubkey={focusedPubkey}
            setFocusedPubkey={setFocusedPubkey}
            selectedSection={selectedSection}
            setSelectedSection={setSelectedSection}
          />
        </div>
      </div>
    </>
  );
};

export default HomeFeed;

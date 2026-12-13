import { useEffect, useState, useContext } from "react";
import { useRouter } from "next/router";
import { ShopMapContext } from "@/utils/context/context";
import StorefrontLayout from "@/components/storefront/storefront-layout";
import ShopstrSpinner from "@/components/utility-components/shopstr-spinner";
import { GetServerSideProps } from "next";
import { OgMetaProps, DEFAULT_OG } from "@/components/og-head";
import {
  fetchShopPubkeyBySlug,
  fetchShopProfileByPubkeyFromDb,
} from "@/utils/db/db-service";

type ShopSubPageProps = {
  ogMeta: OgMetaProps;
};

export const getServerSideProps: GetServerSideProps<ShopSubPageProps> = async (
  context
) => {
  const { shopPath } = context.query;
  const pathParts = Array.isArray(shopPath) ? shopPath : [];
  const slug = pathParts[0] || "";

  if (!slug) {
    return { props: { ogMeta: DEFAULT_OG } };
  }

  try {
    const pubkey = await fetchShopPubkeyBySlug(slug);
    if (pubkey) {
      const shopEvent = await fetchShopProfileByPubkeyFromDb(pubkey);
      if (shopEvent) {
        const content = JSON.parse(shopEvent.content);
        return {
          props: {
            ogMeta: {
              title: content.name ? `${content.name} Shop` : "Shopstr Shop",
              description: content.about || "Check out this shop on Shopstr!",
              image: content.ui?.picture || "/shopstr-2000x2000.png",
              url: `/shop/${pathParts.join("/")}`,
            },
          },
        };
      }
    }
  } catch (error) {
    console.error("SSR OG fetch error for shop sub-page:", error);
  }

  return {
    props: {
      ogMeta: {
        ...DEFAULT_OG,
        title: "Shopstr Shop",
        description: "Check out this shop on Shopstr!",
        url: `/shop/${pathParts.join("/")}`,
      },
    },
  };
};

export default function ShopSubPage() {
  const router = useRouter();
  const { shopPath } = router.query;
  const shopMapContext = useContext(ShopMapContext);
  const [shopPubkey, setShopPubkey] = useState<string>("");
  const [initialShopConfig, setInitialShopConfig] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [initialCreatedAt, setInitialCreatedAt] = useState<number>(0);
  const [lookupState, setLookupState] = useState<
    "loading" | "found" | "not-found" | "error"
  >("loading");
  const [retryCount, setRetryCount] = useState(0);

  const pathParts = Array.isArray(shopPath) ? shopPath : [];
  const slug = pathParts[0] || "";
  const subPage = pathParts[1] || "";

  useEffect(() => {
    if (!slug) return;
    let isActive = true;

    setLookupState("loading");
    setShopPubkey("");
    setInitialShopConfig(null);
    setInitialCreatedAt(0);

    const lookupBySlug = async () => {
      let lookupFailed = false;
      if (!shopMapContext.isLoading) {
        for (const [pubkey, shop] of shopMapContext.shopData.entries()) {
          if (shop?.content?.storefront?.shopSlug === slug) {
            if (!isActive) return;
            setShopPubkey(pubkey);
            setLookupState("found");
            return;
          }
        }
      }

      try {
        const res = await fetch(
          `/api/storefront/lookup?slug=${encodeURIComponent(slug)}`
        );
        if (!isActive) return;
        if (res.ok) {
          const data = await res.json();
          if (!isActive) return;
          if (data.pubkey) {
            setShopPubkey(data.pubkey);
            if (data.shopConfig) setInitialShopConfig(data.shopConfig);
            if (data.createdAt) setInitialCreatedAt(Number(data.createdAt));
            setLookupState("found");
            return;
          }
          // A successful response without a pubkey confirms there is no
          // registered storefront. Still check the local profile fallback.
        } else {
          lookupFailed = true;
        }
      } catch {
        lookupFailed = true;
      }

      if (!isActive || shopMapContext.isLoading) return;

      for (const [pubkey, shop] of shopMapContext.shopData.entries()) {
        const shopName = shop?.content?.name;
        if (shopName) {
          const generatedSlug = shopName
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, "-")
            .replace(/-+/g, "-")
            .replace(/^-|-$/g, "");
          if (generatedSlug === slug) {
            if (!isActive) return;
            setShopPubkey(pubkey);
            setLookupState("found");
            return;
          }
        }
      }

      setLookupState(lookupFailed ? "error" : "not-found");
    };

    lookupBySlug();
    return () => {
      isActive = false;
    };
  }, [slug, shopMapContext.shopData, shopMapContext.isLoading, retryCount]);

  if (lookupState === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center pt-20">
        <ShopstrSpinner />
      </div>
    );
  }

  if (lookupState === "error") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center px-4 pt-20 text-center">
        <h1 className="text-3xl font-bold">Couldn&apos;t load this shop</h1>
        <p className="mt-4 max-w-md text-gray-500">
          The storefront lookup failed. Check your connection and try again.
        </p>
        <button
          type="button"
          onClick={() => setRetryCount((count) => count + 1)}
          className="bg-primary-blue mt-6 rounded-lg px-6 py-3 font-bold text-white transition-transform hover:-translate-y-0.5"
        >
          Retry
        </button>
      </div>
    );
  }

  if (lookupState === "not-found" || !shopPubkey) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center pt-20">
        <h1 className="text-3xl font-bold">Page Not Found</h1>
        <p className="mt-4 text-gray-500">This page doesn&apos;t exist.</p>
        <a
          href={`/shop/${slug}`}
          className="bg-primary-blue mt-6 rounded-lg px-6 py-3 font-bold text-white transition-transform hover:-translate-y-0.5"
        >
          Back to Shop
        </a>
      </div>
    );
  }

  return (
    <StorefrontLayout
      shopPubkey={shopPubkey}
      currentPage={subPage}
      initialSlug={slug}
      initialShopConfig={initialShopConfig}
      initialCreatedAt={initialCreatedAt}
    />
  );
}

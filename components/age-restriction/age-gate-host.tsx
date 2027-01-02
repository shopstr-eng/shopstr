import { useContext, useEffect, useMemo } from "react";
import { useRouter } from "next/router";
import { ProductContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import parseTags, {
  type ProductData,
} from "@/utils/parsers/product-parser-functions";
import {
  eventMatchesListingIdentifier,
  getListingRouteIdentifier,
} from "@/utils/listing-identifiers";
import { findProductBySlug } from "@/utils/url-slugs";
import {
  getListingAgeThreshold,
  sellerAgeThreshold,
} from "@/utils/age-restriction";
import { AgeRestrictionProvider } from "./age-restriction-context";
import AgeGateModal from "./age-gate-modal";
import { useAgeRestriction } from "./age-restriction-context";
import type { AgeRestrictionYears } from "@/utils/age-restriction";

export function AgeGateTrigger({
  enabled,
  threshold,
  sellerPubkey,
  source,
}: {
  enabled: boolean;
  threshold?: AgeRestrictionYears;
  sellerPubkey?: string;
  source: "listing" | "store";
}) {
  const { requestGate, isConfirmedFor } = useAgeRestriction();
  const { pubkey: userPubkey, isAuthStateResolved } = useContext(SignerContext);
  // Tests may omit the flag; treat that as already resolved.
  const authReady = isAuthStateResolved ?? true;

  useEffect(() => {
    if (
      !enabled ||
      !threshold ||
      !authReady ||
      (sellerPubkey && sellerPubkey === userPubkey) ||
      isConfirmedFor(threshold)
    ) {
      return;
    }
    requestGate({ threshold, sellerPubkey, source });
  }, [
    authReady,
    enabled,
    isConfirmedFor,
    requestGate,
    sellerPubkey,
    source,
    threshold,
    userPubkey,
  ]);

  return null;
}

function AgeGateController({ focusedPubkey }: { focusedPubkey?: string }) {
  const router = useRouter();
  const { productEvents } = useContext(ProductContext);
  const { pubkey: userPubkey, isAuthStateResolved } = useContext(SignerContext);
  const authReady = isAuthStateResolved ?? true;
  const { requestGate, clearGate, isConfirmedFor } = useAgeRestriction();

  const parsedProducts = useMemo(
    () =>
      (productEvents || [])
        .map((event) => parseTags(event))
        .filter((product): product is ProductData => Boolean(product)),
    [productEvents]
  );

  useEffect(() => {
    const pathname = router.pathname || "";
    const isListing = pathname.startsWith("/listing");
    const isStore =
      (pathname.startsWith("/marketplace") && Boolean(focusedPubkey)) ||
      pathname.startsWith("/shop");

    if (!authReady) {
      return;
    }

    if (isListing) {
      const identifier = getListingRouteIdentifier(router.query?.productId);
      if (!identifier) {
        clearGate();
        return;
      }
      const product =
        findProductBySlug(identifier, parsedProducts) ||
        parsedProducts.find((item) =>
          productEvents.some(
            (event) =>
              event.id === item.id &&
              eventMatchesListingIdentifier(event, identifier)
          )
        );
      const threshold = getListingAgeThreshold(product);
      if (
        product &&
        threshold &&
        product.pubkey !== userPubkey &&
        !isConfirmedFor(threshold)
      ) {
        requestGate({
          threshold,
          sellerPubkey: product.pubkey,
          source: "listing",
        });
        return;
      }
      if (product) clearGate();
      return;
    }

    if (isStore) {
      const storePubkey = focusedPubkey;
      if (!storePubkey) {
        return;
      }
      if (storePubkey === userPubkey) {
        clearGate();
        return;
      }
      const sellerProducts = parsedProducts.filter(
        (product) => product.pubkey === storePubkey
      );
      const threshold = sellerAgeThreshold(sellerProducts);
      if (threshold && !isConfirmedFor(threshold)) {
        requestGate({
          threshold,
          sellerPubkey: storePubkey,
          source: "store",
        });
        return;
      }
      if (sellerProducts.length > 0) clearGate();
      return;
    }

    clearGate();
  }, [
    authReady,
    clearGate,
    focusedPubkey,
    isConfirmedFor,
    parsedProducts,
    productEvents,
    requestGate,
    router.pathname,
    router.query?.productId,
    userPubkey,
  ]);

  return <AgeGateModal />;
}

export default function AgeGateHost({
  focusedPubkey,
  children,
}: {
  focusedPubkey?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();

  const handleLeave = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
      return;
    }
    void router.push("/");
  };

  return (
    <AgeRestrictionProvider onLeave={handleLeave}>
      {children}
      <AgeGateController focusedPubkey={focusedPubkey} />
    </AgeRestrictionProvider>
  );
}

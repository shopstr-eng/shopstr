import { useCallback, useContext, useMemo } from "react";
import { nip19 } from "nostr-tools";
import { ProfileMapContext, ShopMapContext } from "@/utils/context/context";
import { useCopyToClipboard } from "@/utils/hooks/useCopyToClipboard";
import { getProfileSlug } from "@/utils/url-slugs";
import { ProfileData } from "@/utils/types/types";

export function safeNpubEncode(pubkey: string): string {
  if (!pubkey) return "";
  try {
    return nip19.npubEncode(pubkey);
  } catch {
    return "";
  }
}

export function buildStorefrontPath(
  pubkey: string,
  profileData: Map<string, ProfileData>
): string {
  if (!pubkey) return "/marketplace";
  try {
    const slug = getProfileSlug(pubkey, profileData);
    if (slug) {
      return `/marketplace/${slug}`;
    }
  } catch {
    // Fall back to safe npub encoding when pubkey/profile data is incomplete.
  }
  const npub = safeNpubEncode(pubkey);
  return npub ? `/marketplace/${npub}` : `/marketplace/${pubkey}`;
}

export function useStorefrontShare(focusedPubkey: string) {
  const { profileData } = useContext(ProfileMapContext);
  const { shopData } = useContext(ShopMapContext);

  const { copied: copiedShareUrl, copy: copyShareUrl } = useCopyToClipboard();
  const { copied: copiedNpub, copy: copyNpub } = useCopyToClipboard();

  const sellerNpub = useMemo(
    () => safeNpubEncode(focusedPubkey),
    [focusedPubkey]
  );

  const storefrontPath = useMemo(
    () => buildStorefrontPath(focusedPubkey, profileData),
    [focusedPubkey, profileData]
  );

  const handleShareStorefront = useCallback(async () => {
    if (!focusedPubkey || typeof window === "undefined") return;

    const url = `${window.location.origin}${storefrontPath}`;
    const rawShopName = shopData.get(focusedPubkey)?.content?.name;
    const title =
      typeof rawShopName === "string" && rawShopName.trim()
        ? `${rawShopName.trim()} on Shopstr`
        : "Shopstr Storefront";

    if (
      typeof navigator !== "undefined" &&
      typeof navigator.share === "function"
    ) {
      try {
        await navigator.share({ title, url });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return;
        }
        // Fall back to clipboard copy if Web Share is unavailable or blocked.
      }
    }

    await copyShareUrl(url);
  }, [copyShareUrl, focusedPubkey, shopData, storefrontPath]);

  const handleCopyNpub = useCallback(async () => {
    if (!sellerNpub) return;
    await copyNpub(sellerNpub);
  }, [copyNpub, sellerNpub]);

  return {
    sellerNpub,
    storefrontPath,
    copiedShareUrl,
    copiedNpub,
    handleShareStorefront,
    handleCopyNpub,
  };
}

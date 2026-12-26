import type { ProductData } from "@/utils/parsers/product-parser-functions";
import type { ProfileData } from "@/utils/types/types";
import { nip19 } from "nostr-tools";

export interface ListingSlugCandidate {
  id: string;
  title: string;
  pubkey: string;
}

export function titleToSlug(title: string): string {
  if (!title) return "";
  return title
    .trim()
    .replace(/[#?&\/\\%=+<>{}|^~\[\]`@!$*()"';:,]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function getListingSlug(
  product: ListingSlugCandidate,
  allProducts: ListingSlugCandidate[]
): string {
  const baseSlug = titleToSlug(product.title);
  // Browsers normalize standalone dot segments before routing the request.
  if (!baseSlug || baseSlug === "." || baseSlug === "..") {
    return product.id;
  }

  const collisions = allProducts.filter(
    (p) => titleToSlug(p.title) === baseSlug
  );

  if (collisions.length <= 1) {
    return baseSlug;
  }

  // The pubkey suffix only tells sellers apart. When the same seller has
  // another listing with this title, both would get the same slug and the
  // link would open whichever listing is found first, so use the id.
  const pubkeyPrefix = product.pubkey.substring(0, 8);
  const sameSellerCollision = collisions.some(
    (p) => p.id !== product.id && p.pubkey.substring(0, 8) === pubkeyPrefix
  );
  if (sameSellerCollision) {
    return product.id;
  }

  return `${baseSlug}-${pubkeyPrefix}`;
}

export function findListingBySlug<T extends ListingSlugCandidate>(
  slug: string,
  allProducts: T[]
): T | undefined {
  const pubkeySuffixMatch = slug.match(/^(.+)-([a-f0-9]{8})$/);
  if (pubkeySuffixMatch) {
    const baseSlug = pubkeySuffixMatch[1]!;
    const pubkeyFragment = pubkeySuffixMatch[2]!;
    const match = allProducts.find(
      (p) =>
        titleToSlug(p.title) === baseSlug && p.pubkey.startsWith(pubkeyFragment)
    );
    if (match) return match;
  }

  const plainMatches = allProducts.filter((p) => titleToSlug(p.title) === slug);
  if (plainMatches.length >= 1) {
    return plainMatches[0];
  }

  return undefined;
}

export function findProductBySlug(
  slug: string,
  allProducts: ProductData[]
): ProductData | undefined {
  return findListingBySlug(slug, allProducts);
}

export function profileNameToSlug(name: string): string {
  if (!name) return "";
  return name
    .trim()
    .replace(/[#?&\/\\%=+<>{}|^~\[\]`@!$*()"';:,]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function getProfileSlug(
  pubkey: string,
  profileData: Map<string, ProfileData>
): string {
  const profile = profileData.get(pubkey);
  const name = profile?.content?.name;
  if (!name) {
    return nip19.npubEncode(pubkey);
  }

  const baseSlug = profileNameToSlug(name);
  if (!baseSlug) {
    return nip19.npubEncode(pubkey);
  }

  const collisions = Array.from(profileData.values()).filter(
    (p) => p.content?.name && profileNameToSlug(p.content.name) === baseSlug
  );

  if (collisions.length <= 1) {
    return baseSlug;
  }

  return `${baseSlug}-${pubkey.substring(0, 8)}`;
}

export function findPubkeyByProfileSlug(
  slug: string,
  profileData: Map<string, ProfileData>
): string | undefined {
  const matches: string[] = [];
  for (const [pubkey, profile] of profileData.entries()) {
    if (
      profile.content?.name &&
      profileNameToSlug(profile.content.name) === slug
    ) {
      matches.push(pubkey);
    }
  }

  if (matches.length === 1) {
    return matches[0];
  }

  if (matches.length > 1) {
    return undefined;
  }

  const pubkeySuffixMatch = slug.match(/^(.+)-([a-f0-9]{8})$/);
  if (pubkeySuffixMatch) {
    const baseSlug = pubkeySuffixMatch[1]!;
    const pubkeyFragment = pubkeySuffixMatch[2]!;
    for (const [pubkey, profile] of profileData.entries()) {
      if (
        profile.content?.name &&
        profileNameToSlug(profile.content.name) === baseSlug &&
        pubkey.startsWith(pubkeyFragment)
      ) {
        return pubkey;
      }
    }
  }

  return undefined;
}

export function isNaddr(str: string): boolean {
  return str.startsWith("naddr1");
}

export function isNpub(str: string): boolean {
  return str.startsWith("npub1");
}

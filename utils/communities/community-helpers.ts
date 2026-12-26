import { sanitizeUrl } from "@braintree/sanitize-url";
import type { Community } from "@/utils/types/types";

export type CommunitySortOption = "newest" | "name" | "moderators";

export function getSafeCommunityImageUrl(image?: string): string | null {
  if (!image) return null;
  const sanitized = sanitizeUrl(image).trim();
  if (
    !sanitized ||
    sanitized === "about:blank" ||
    /^(javascript|data|vbscript):/i.test(sanitized)
  ) {
    return null;
  }
  return sanitized;
}

export function filterAndSortCommunities(
  communities: readonly Community[],
  {
    query = "",
    sortBy = "newest",
  }: { query?: string; sortBy?: CommunitySortOption } = {}
): Community[] {
  const normalizedQuery = query.trim().toLowerCase();

  const filtered = normalizedQuery
    ? communities.filter(
        (community) =>
          community.name.toLowerCase().includes(normalizedQuery) ||
          community.description.toLowerCase().includes(normalizedQuery)
      )
    : [...communities];

  return filtered.sort((a, b) => {
    switch (sortBy) {
      case "name":
        return a.name.localeCompare(b.name);
      case "moderators": {
        const diff = (b.moderators?.length ?? 0) - (a.moderators?.length ?? 0);
        return diff !== 0 ? diff : b.createdAt - a.createdAt;
      }
      case "newest":
      default:
        return b.createdAt - a.createdAt;
    }
  });
}

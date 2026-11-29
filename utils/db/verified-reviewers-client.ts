// Session cache of successful answers. The key includes the set of reviewers
// the page knows about, so a new review asks the server again.
const verifiedReviewersCache = new Map<string, Set<string>>();

export function clearVerifiedReviewersCache(): void {
  verifiedReviewersCache.clear();
}

// Reviewers of the listing `30402:<merchantPubkey>:<d>` whose purchase the
// server could verify. Never throws: any failure resolves to an empty set, so
// the badge is simply absent.
export async function fetchVerifiedReviewers(
  merchantPubkey: string,
  d: string,
  reviewerKey = ""
): Promise<Set<string>> {
  const cacheKey = `${merchantPubkey}:${d}:${reviewerKey}`;
  const cached = verifiedReviewersCache.get(cacheKey);
  if (cached) return cached;

  try {
    const response = await fetch(
      `/api/db/fetch-verified-reviewers?${new URLSearchParams({
        merchantPubkey,
        d,
      })}`
    );
    if (!response.ok) {
      console.warn("Failed to load verified reviewers:", response.status);
      return new Set();
    }
    const data = await response.json();
    const verifiedReviewers = new Set<string>(
      Array.isArray(data?.verifiedReviewers)
        ? data.verifiedReviewers.filter(
            (pubkey: unknown): pubkey is string => typeof pubkey === "string"
          )
        : []
    );
    verifiedReviewersCache.set(cacheKey, verifiedReviewers);
    return verifiedReviewers;
  } catch (error) {
    console.warn("Failed to load verified reviewers:", error);
    return new Set();
  }
}

// Session cache. The key includes the set of reviewers the page knows about,
// so a new review asks the server again. It keeps the pending request too, so
// the title summary and the reviews section, which ask at the same time, share
// one request. A failure is removed, so it is retried next time.
const verifiedReviewersCache = new Map<string, Promise<Set<string>>>();

export function clearVerifiedReviewersCache(): void {
  verifiedReviewersCache.clear();
}

// Null on any failure.
async function requestVerifiedReviewers(
  merchantPubkey: string,
  d: string
): Promise<Set<string> | null> {
  try {
    const response = await fetch(
      `/api/db/fetch-verified-reviewers?${new URLSearchParams({
        merchantPubkey,
        d,
      })}`
    );
    if (!response.ok) {
      console.warn("Failed to load verified reviewers:", response.status);
      return null;
    }
    const data = await response.json();
    return new Set<string>(
      Array.isArray(data?.verifiedReviewers)
        ? data.verifiedReviewers.filter(
            (pubkey: unknown): pubkey is string => typeof pubkey === "string"
          )
        : []
    );
  } catch (error) {
    console.warn("Failed to load verified reviewers:", error);
    return null;
  }
}

// Reviewers of the listing `30402:<merchantPubkey>:<d>` whose purchase the
// server could verify. Never rejects: any failure resolves to an empty set, so
// the badge is simply absent.
export function fetchVerifiedReviewers(
  merchantPubkey: string,
  d: string,
  reviewerKey = ""
): Promise<Set<string>> {
  const cacheKey = `${merchantPubkey}:${d}:${reviewerKey}`;
  const cached = verifiedReviewersCache.get(cacheKey);
  if (cached) return cached;

  const request = requestVerifiedReviewers(merchantPubkey, d).then(
    (verifiedReviewers) => {
      if (verifiedReviewers) return verifiedReviewers;
      if (verifiedReviewersCache.get(cacheKey) === request) {
        verifiedReviewersCache.delete(cacheKey);
      }
      return new Set<string>();
    }
  );
  verifiedReviewersCache.set(cacheKey, request);
  return request;
}

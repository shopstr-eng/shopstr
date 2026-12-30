import {
  clearVerifiedReviewersCache,
  fetchVerifiedReviewers,
} from "../verified-reviewers-client";

const MERCHANT = "a".repeat(64);

describe("fetchVerifiedReviewers", () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    clearVerifiedReviewersCache();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const ok = (body: unknown) => ({ ok: true, json: async () => body });

  it("returns the verified reviewers as a Set", async () => {
    fetchMock.mockResolvedValue(ok({ verifiedReviewers: ["b", "c"] }));

    const result = await fetchVerifiedReviewers(MERCHANT, "listing", "b,c,d");

    expect(result).toEqual(new Set(["b", "c"]));
  });

  it("returns an empty Set for a non-OK response", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429 });

    await expect(fetchVerifiedReviewers(MERCHANT, "listing")).resolves.toEqual(
      new Set()
    );
  });

  it("returns an empty Set when fetch throws", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));

    await expect(fetchVerifiedReviewers(MERCHANT, "listing")).resolves.toEqual(
      new Set()
    );
  });

  it("ignores a malformed body", async () => {
    fetchMock.mockResolvedValue(ok({ verifiedReviewers: [1, "b", null] }));

    await expect(fetchVerifiedReviewers(MERCHANT, "listing")).resolves.toEqual(
      new Set(["b"])
    );
  });

  it("encodes a d tag with colons and spaces", async () => {
    fetchMock.mockResolvedValue(ok({ verifiedReviewers: [] }));

    await fetchVerifiedReviewers(MERCHANT, "my item:v2");

    const url = fetchMock.mock.calls[0][0] as string;
    expect(url.startsWith("/api/db/fetch-verified-reviewers?")).toBe(true);
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("merchantPubkey")).toBe(MERCHANT);
    expect(params.get("d")).toBe("my item:v2");
    expect(url).not.toContain(" ");
    expect(url).toContain("d=my+item%3Av2");
  });

  it("serves a repeat call with the same key from the cache", async () => {
    fetchMock.mockResolvedValue(ok({ verifiedReviewers: ["b"] }));

    await fetchVerifiedReviewers(MERCHANT, "listing", "b,c");
    const again = await fetchVerifiedReviewers(MERCHANT, "listing", "b,c");

    expect(again).toEqual(new Set(["b"]));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await fetchVerifiedReviewers(MERCHANT, "listing", "b,c,d");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares one request between calls made before it answers", async () => {
    let answer!: (value: unknown) => void;
    fetchMock.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );

    const first = fetchVerifiedReviewers(MERCHANT, "listing", "b,c");
    const second = fetchVerifiedReviewers(MERCHANT, "listing", "b,c");
    answer(ok({ verifiedReviewers: ["b"] }));

    await expect(first).resolves.toEqual(new Set(["b"]));
    await expect(second).resolves.toEqual(new Set(["b"]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a failed request that callers shared", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(ok({ verifiedReviewers: ["b"] }));

    const [first, second] = await Promise.all([
      fetchVerifiedReviewers(MERCHANT, "listing", "b"),
      fetchVerifiedReviewers(MERCHANT, "listing", "b"),
    ]);
    expect(first).toEqual(new Set());
    expect(second).toEqual(new Set());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(
      fetchVerifiedReviewers(MERCHANT, "listing", "b")
    ).resolves.toEqual(new Set(["b"]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failure", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce(ok({ verifiedReviewers: ["b"] }));

    await fetchVerifiedReviewers(MERCHANT, "listing", "b");
    await expect(
      fetchVerifiedReviewers(MERCHANT, "listing", "b")
    ).resolves.toEqual(new Set(["b"]));
  });
});

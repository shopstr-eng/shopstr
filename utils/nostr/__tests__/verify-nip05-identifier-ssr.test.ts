/**
 * @jest-environment node
 */
import { verifyNip05Identifier } from "@/utils/nostr/nostr-helper-functions";

// No `window` exists in this environment, which is what server-side rendering
// looks like. A jsdom test cannot unset `window` (it is read-only there).
describe("verifyNip05Identifier without a window", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("really runs without a window", () => {
    expect(typeof window).toBe("undefined");
  });

  it("returns false and does not fetch when no baseUrl is supplied", async () => {
    const result = await verifyNip05Identifier(
      "user@example.com",
      "some-pubkey"
    );

    expect(result).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("builds the request from the baseUrl when one is supplied", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ verified: true }),
    });

    const result = await verifyNip05Identifier(
      "user@example.com",
      "some-pubkey",
      {
        baseUrl: "https://app.example",
      }
    );

    expect(result).toBe(true);
    const calledUrl = (global.fetch as jest.Mock).mock.calls[0][0] as string;
    expect(calledUrl).toContain("https://app.example/api/nostr/verify-nip05?");
    expect(calledUrl).toContain("nip05=user%40example.com");
  });
});

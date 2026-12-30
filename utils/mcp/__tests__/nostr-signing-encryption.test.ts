/**
 * @jest-environment node
 */
import { decryptNsec, encryptNsec } from "@/utils/mcp/nostr-signing";

jest.mock("@/utils/db/db-service", () => ({
  cacheEvent: jest.fn(),
  cacheEventStrict: jest.fn(),
}));

describe("stored key encryption", () => {
  const originalKey = process.env.MCP_ENCRYPTION_KEY;
  const secret = "a".repeat(64);

  beforeAll(() => {
    process.env.MCP_ENCRYPTION_KEY = "test-encryption-key";
  });

  afterAll(() => {
    if (originalKey === undefined) delete process.env.MCP_ENCRYPTION_KEY;
    else process.env.MCP_ENCRYPTION_KEY = originalKey;
  });

  it("decrypts what it encrypted", () => {
    expect(decryptNsec(encryptNsec(secret))).toBe(secret);
  });

  // GCM accepts a shorter tag unless the expected length is stated.
  it.each([4, 8, 12])("rejects an auth tag cut to %i bytes", (bytes) => {
    const [iv, tag, data] = encryptNsec(secret).split(":");

    expect(() =>
      decryptNsec(`${iv}:${tag!.slice(0, bytes * 2)}:${data}`)
    ).toThrow();
  });
});

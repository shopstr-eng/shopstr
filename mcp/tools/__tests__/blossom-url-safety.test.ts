/**
 * @jest-environment node
 */
const lookupMock = jest.fn();

jest.mock("dns/promises", () => ({
  lookup: (...args: unknown[]) => lookupMock(...args),
}));

import {
  DEFAULT_BLOSSOM_SERVER_URL,
  normalizeBlossomServerUrl,
  readBoundedResponseText,
  resolveSafeBlossomServerUrl,
} from "../blossom-url-safety";

describe("normalizeBlossomServerUrl", () => {
  it("accepts and normalizes valid https origins with optional trailing slashes", () => {
    expect(normalizeBlossomServerUrl(DEFAULT_BLOSSOM_SERVER_URL)).toBe(
      "https://cdn.nostrcheck.me"
    );
    expect(normalizeBlossomServerUrl("  https://blossom.example/  ")).toBe(
      "https://blossom.example"
    );
    expect(normalizeBlossomServerUrl("https://blossom.example:443/")).toBe(
      "https://blossom.example"
    );
  });

  it.each([
    ["non-string", 123],
    ["empty string", "   "],
    ["malformed URL", "not-a-url"],
    ["http scheme", "http://cdn.nostrcheck.me"],
    ["file scheme", "file:///etc/passwd"],
    ["ftp scheme", "ftp://cdn.nostrcheck.me"],
    ["embedded credentials", "https://user:pass@cdn.nostrcheck.me"],
    ["custom port", "https://cdn.nostrcheck.me:8443"],
    ["non-root path", "https://cdn.nostrcheck.me/v1"],
    ["query string", "https://cdn.nostrcheck.me/?next=http://127.0.0.1"],
    ["fragment", "https://cdn.nostrcheck.me/#frag"],
    ["oversized URL", `https://cdn.nostrcheck.me/${"a".repeat(600)}`],
  ])("rejects %s", (_label, value) => {
    expect(normalizeBlossomServerUrl(value)).toBeNull();
  });
});

describe("resolveSafeBlossomServerUrl", () => {
  beforeEach(() => {
    lookupMock.mockReset();
    lookupMock.mockResolvedValue([{ family: 4, address: "93.184.216.34" }]);
  });

  it("resolves a public HTTPS host to its normalized serverUrl and /upload URL", async () => {
    await expect(
      resolveSafeBlossomServerUrl("https://blossom.example/")
    ).resolves.toEqual({
      ok: true,
      serverUrl: "https://blossom.example",
      uploadUrl: "https://blossom.example/upload",
    });
    expect(lookupMock).toHaveBeenCalledWith("blossom.example", { all: true });
  });

  it.each([
    "http://cdn.nostrcheck.me",
    "http://127.0.0.1:8080",
    "http://169.254.169.254",
    "https://127.0.0.1",
    "https://10.0.0.1",
    "https://172.16.0.5",
    "https://192.168.1.10",
    "https://169.254.169.254",
    "https://localhost",
    "https://service.local",
    "https://[::1]",
    "https://[fe80::1]",
    "https://[fc00::1]",
    "https://[::ffff:127.0.0.1]",
  ])("rejects unsafe or non-HTTPS target %s", async (target) => {
    const result = await resolveSafeBlossomServerUrl(target);
    expect(result.ok).toBe(false);
  });

  it("rejects domains whose DNS lookup returns any private or loopback IP", async () => {
    lookupMock.mockResolvedValueOnce([
      { family: 4, address: "93.184.216.34" },
      { family: 4, address: "127.0.0.1" },
    ]);

    await expect(
      resolveSafeBlossomServerUrl("https://rebind.example")
    ).resolves.toEqual({
      ok: false,
      error: "Blossom server host is not allowed",
    });
  });

  it("rejects domains when DNS resolution fails", async () => {
    lookupMock.mockRejectedValueOnce(new Error("ENOTFOUND"));

    await expect(
      resolveSafeBlossomServerUrl("https://missing.example")
    ).resolves.toEqual({
      ok: false,
      error: "Blossom server host is not allowed",
    });
  });
});

describe("readBoundedResponseText", () => {
  it("reads full text when within maxBytes and cancels stream when exceeding maxBytes", async () => {
    const encoder = new TextEncoder();
    const cancel = jest.fn().mockResolvedValue(undefined);
    const releaseLock = jest.fn();
    let reads = 0;

    const oversizedResponse = {
      body: {
        getReader: () => ({
          read: jest.fn(async () => {
            reads += 1;
            if (reads === 1) {
              return { done: false, value: encoder.encode("abcdef") };
            }
            return { done: false, value: encoder.encode("ghijkl") };
          }),
          cancel,
          releaseLock,
        }),
      },
    } as unknown as Response;

    const result = await readBoundedResponseText(oversizedResponse, 5);
    expect(result).toEqual({ text: "abcde", truncated: true });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it("truncates non-streaming text() fallbacks exceeding maxBytes", async () => {
    const fallbackResponse = {
      text: jest.fn().mockResolvedValue("abcdefghij"),
    } as unknown as Response;

    const result = await readBoundedResponseText(fallbackResponse, 4);
    expect(result).toEqual({ text: "abcd", truncated: true });
  });
});

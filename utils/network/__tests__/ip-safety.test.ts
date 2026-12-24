/**
 * @jest-environment node
 */
const lookupMock = jest.fn();

jest.mock("dns/promises", () => ({
  lookup: (...args: unknown[]) => lookupMock(...args),
}));

import {
  isPrivateIPv4,
  isPrivateIPv6,
  isSafePublicHostname,
  stripTrailingDots,
} from "../ip-safety";

describe("stripTrailingDots", () => {
  it("trims whitespace, lowercases, and removes all trailing dots", () => {
    expect(stripTrailingDots("  LOCALHOST...  ")).toBe("localhost");
    expect(stripTrailingDots("Mint.Example.COM.")).toBe("mint.example.com");
    expect(stripTrailingDots("...")).toBe("");
  });
});

describe("isPrivateIPv4", () => {
  it.each([
    "10.0.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "0.0.0.0",
    "100.64.0.1",
    "100.127.255.254",
    "198.18.0.1",
    "198.19.255.254",
    "224.0.0.1",
    "255.255.255.255",
    "not-an-ip",
    "999.0.0.1",
    "0127.0.0.1",
  ])("blocks private, reserved, or malformed IPv4 %s", (ip) => {
    expect(isPrivateIPv4(ip)).toBe(true);
  });

  it.each([
    "8.8.8.8",
    "93.184.216.34",
    "172.15.255.255",
    "172.32.0.1",
    "100.63.255.255",
    "198.17.255.255",
    "198.20.0.1",
  ])("allows public IPv4 %s", (ip) => {
    expect(isPrivateIPv4(ip)).toBe(false);
  });
});

describe("isPrivateIPv6", () => {
  it.each([
    "::",
    "::1",
    "0:0:0:0:0:0:0:1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:7f00:1",
    "::ffff:198.18.0.1",
    "::ffff:0:127.0.0.1",
    "::ffff:0:7f00:1",
    "::127.0.0.1",
    "::7f00:1",
    "64:ff9b::10.0.0.1",
    "64:ff9b:1::1",
    "100::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "febf:ffff::1",
    "fec0::1",
    "ff02::1",
    "2002:c0a8:101::1",
    "2002:7f00:1::1",
    "not-ipv6",
  ])("blocks special-use, private-embedded, or malformed IPv6 %s", (ip) => {
    expect(isPrivateIPv6(ip)).toBe(true);
  });

  it.each([
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    "::ffff:808:808",
    "::ffff:0:8.8.8.8",
    "64:ff9b::8.8.8.8",
    "fe8::1",
    "2002:0808:0808::1",
  ])("allows public IPv6 %s", (ip) => {
    expect(isPrivateIPv6(ip)).toBe(false);
  });
});

describe("isSafePublicHostname", () => {
  beforeEach(() => {
    lookupMock.mockReset();
    lookupMock.mockResolvedValue([{ family: 4, address: "93.184.216.34" }]);
  });

  it.each([
    "",
    ".",
    "localhost",
    "localhost.",
    "sub.localhost..",
    "mint.local.",
    "127.0.0.1.",
    "[::1]",
    "[8.8.8.8]",
    "[bad",
    "8.8.8.8%eth0",
    "fe80::1%eth0",
  ])("rejects %s without invoking DNS lookup", async (host) => {
    await expect(isSafePublicHostname(host)).resolves.toBe(false);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("strips trailing dots before DNS lookup and validates all returned addresses", async () => {
    await expect(isSafePublicHostname("mint.example.com.")).resolves.toBe(true);
    expect(lookupMock).toHaveBeenCalledWith("mint.example.com", { all: true });

    lookupMock.mockResolvedValueOnce([
      { family: 4, address: "93.184.216.34" },
      { family: 6, address: "::7f00:1" },
    ]);
    await expect(isSafePublicHostname("dualstack.example.com")).resolves.toBe(
      false
    );
  });
});

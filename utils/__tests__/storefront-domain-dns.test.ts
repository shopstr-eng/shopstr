const mockResolveCname = jest.fn();
const mockResolve4 = jest.fn();
const mockResolveTxt = jest.fn();

jest.mock("dns", () => ({
  resolveCname: (...args: unknown[]) => (mockResolveCname as any)(...args),
  resolve4: (...args: unknown[]) => (mockResolve4 as any)(...args),
  resolveTxt: (...args: unknown[]) => mockResolveTxt(...args),
}));

import {
  checkCustomDomainDns,
  CUSTOM_DOMAIN_KNOWN_IPS,
  customDomainOwnershipRecord,
  hasCustomDomainOwnershipRecord,
} from "@/utils/storefront-domain-dns";

function cnames(result: string[] | Error) {
  mockResolveCname.mockImplementationOnce((_d: string, cb: any) =>
    result instanceof Error ? cb(result) : cb(null, result)
  );
}

function ips(domain: string, result: string[] | Error) {
  mockResolve4.mockImplementationOnce((d: string, cb: any) => {
    expect(d).toBe(domain);
    result instanceof Error ? cb(result) : cb(null, result);
  });
}

describe("checkCustomDomainDns", () => {
  beforeEach(() => {
    mockResolveCname.mockReset();
    mockResolve4.mockReset();
    mockResolveCname.mockImplementation((_d: string, cb: any) =>
      cb(new Error("ENODATA"))
    );
    mockResolve4.mockImplementation((_d: string, cb: any) =>
      cb(new Error("ENOTFOUND"))
    );
  });

  it.each(["shopstr.market", "edge.shopstr.store", "EDGE.SHOPSTR.MARKET"])(
    "accepts a CNAME to %s and skips A lookups",
    async (target) => {
      cnames([target]);
      const result = await checkCustomDomainDns("shop.example.com");
      expect(result).toMatchObject({ dnsOk: true, cnameOk: true, aOk: false });
      expect(mockResolve4).not.toHaveBeenCalled();
    }
  );

  it("rejects a CNAME that only ends with the target text", async () => {
    cnames(["evilshopstr.market"]);
    const result = await checkCustomDomainDns("shop.example.com");
    expect(result.cnameOk).toBe(false);
    expect(result.dnsOk).toBe(false);
    expect(result.resolvedCname).toBe("evilshopstr.market");
  });

  it("checks every CNAME record, not just the first", async () => {
    cnames(["other.example.net", "shopstr.market"]);
    const result = await checkCustomDomainDns("shop.example.com");
    expect(result.cnameOk).toBe(true);
    expect(result.resolvedCname).toBe("other.example.net");
  });

  it("accepts the known Shopstr IP without a live lookup", async () => {
    ips("shop.example.com", [CUSTOM_DOMAIN_KNOWN_IPS[0]!]);
    const result = await checkCustomDomainDns("shop.example.com");
    expect(result).toMatchObject({ dnsOk: true, aOk: true, cnameOk: false });
    expect(mockResolve4).toHaveBeenCalledTimes(1);
  });

  it("accepts an A record that matches the live shopstr.market IPs", async () => {
    ips("shop.example.com", ["9.9.9.9"]);
    ips("shopstr.market", ["8.8.8.8", "9.9.9.9"]);
    const result = await checkCustomDomainDns("shop.example.com");
    expect(result.aOk).toBe(true);
    expect(result.dnsOk).toBe(true);
  });

  it("rejects an A record that matches nothing", async () => {
    ips("shop.example.com", ["1.2.3.4"]);
    ips("shopstr.market", ["8.8.8.8"]);
    const result = await checkCustomDomainDns("shop.example.com");
    expect(result).toMatchObject({
      dnsOk: false,
      aOk: false,
      resolvedIps: ["1.2.3.4"],
    });
  });

  it("is not ok when the live shopstr.market lookup fails", async () => {
    ips("shop.example.com", ["1.2.3.4"]);
    const result = await checkCustomDomainDns("shop.example.com");
    expect(result.dnsOk).toBe(false);
  });

  it("is not ok and does not throw when every lookup fails", async () => {
    const result = await checkCustomDomainDns("shop.example.com");
    expect(result).toEqual({
      dnsOk: false,
      cnameOk: false,
      aOk: false,
      resolvedCname: null,
      resolvedIps: [],
    });
    expect(mockResolve4).toHaveBeenCalledTimes(1);
  });

  it("falls back to A records when the CNAME exists but points elsewhere", async () => {
    cnames(["lb.example.net"]);
    ips("shop.example.com", [CUSTOM_DOMAIN_KNOWN_IPS[0]!]);
    const result = await checkCustomDomainDns("shop.example.com");
    expect(result).toMatchObject({ cnameOk: false, aOk: true, dnsOk: true });
  });
});

describe("custom domain ownership record", () => {
  const pubkey = "a".repeat(64);
  const record = customDomainOwnershipRecord("shop.example.com", pubkey);

  function txt(result: string[][] | Error) {
    mockResolveTxt.mockImplementationOnce(
      (d: string, cb: (err: Error | null, records?: string[][]) => void) => {
        expect(d).toBe("_shopstr-verify.shop.example.com");
        result instanceof Error ? cb(result) : cb(null, result);
      }
    );
  }

  beforeEach(() => {
    mockResolveTxt.mockReset();
  });

  it("names a TXT record under the domain that holds the pubkey", () => {
    expect(record).toEqual({
      type: "TXT",
      host: "_shopstr-verify.shop.example.com",
      value: `shopstr-verify=${pubkey}`,
    });
  });

  it("is found when the TXT record holds this pubkey", async () => {
    txt([["v=spf1 -all"], [record.value]]);
    await expect(
      hasCustomDomainOwnershipRecord("shop.example.com", pubkey)
    ).resolves.toBe(true);
  });

  it("joins a TXT record that DNS returns in several pieces", async () => {
    txt([[record.value.slice(0, 20), record.value.slice(20)]]);
    await expect(
      hasCustomDomainOwnershipRecord("shop.example.com", pubkey)
    ).resolves.toBe(true);
  });

  it("is not found when the record names another pubkey", async () => {
    txt([[`shopstr-verify=${"b".repeat(64)}`]]);
    await expect(
      hasCustomDomainOwnershipRecord("shop.example.com", pubkey)
    ).resolves.toBe(false);
  });

  it("is not found, and does not throw, when the lookup fails", async () => {
    txt(new Error("ENODATA"));
    await expect(
      hasCustomDomainOwnershipRecord("shop.example.com", pubkey)
    ).resolves.toBe(false);
  });
});

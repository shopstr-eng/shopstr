import {
  addDomainToVercelProject,
  relatedCustomDomainHosts,
  __resetVercelDomainRateLimits,
} from "@/utils/vercel-domains";

describe("vercel domain helpers", () => {
  const original = {
    VERCEL_API_TOKEN: process.env.VERCEL_API_TOKEN,
    VERCEL_PROJECT_ID: process.env.VERCEL_PROJECT_ID,
    VERCEL_TEAM_ID: process.env.VERCEL_TEAM_ID,
  };

  beforeEach(() => {
    __resetVercelDomainRateLimits();
    process.env.VERCEL_API_TOKEN = "token";
    process.env.VERCEL_PROJECT_ID = "prj_123";
    delete process.env.VERCEL_TEAM_ID;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("adds www for an apex domain and the apex for www", () => {
    expect(relatedCustomDomainHosts("example.com")).toEqual([
      "example.com",
      "www.example.com",
    ]);
    expect(relatedCustomDomainHosts("www.example.com")).toEqual([
      "www.example.com",
      "example.com",
    ]);
    expect(relatedCustomDomainHosts("shop.example.com")).toEqual([
      "shop.example.com",
    ]);
  });

  it("maps a claimed-domain response to seller instructions", async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      status: 409,
      json: async () => ({
        error: { message: "Domain is already in use by another account" },
      }),
    });

    const result = await addDomainToVercelProject(
      "shop.example.com",
      fetchImpl as unknown as typeof fetch
    );
    expect(result.claimedByOtherAccount).toBe(true);
    expect(result.error).toMatch(/another Vercel account/);
  });

  it("returns verification records from the add response", async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        verified: false,
        verification: [
          {
            type: "TXT",
            domain: "_vercel.shop.example.com",
            value: "vc-domain-verify=abc",
          },
        ],
      }),
    });

    const result = await addDomainToVercelProject(
      "shop.example.com",
      fetchImpl as unknown as typeof fetch
    );
    expect(result.status).toBe("pending");
    expect(result.records).toEqual(
      expect.arrayContaining([
        {
          type: "TXT",
          name: "_vercel.shop.example.com",
          value: "vc-domain-verify=abc",
        },
        {
          type: "CNAME",
          name: "shop.example.com",
          value: "cname.vercel-dns.com",
        },
      ])
    );
  });
});

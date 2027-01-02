import {
  getConfiguredPlatformHosts,
  getDbPoolMax,
  shouldRunHodlRecoveryInProcess,
  shouldUseStatelessMcpSessions,
} from "@/utils/hosting";

describe("hosting flags", () => {
  const original = {
    VERCEL: process.env.VERCEL,
    HODL_RECOVERY_IN_PROCESS: process.env.HODL_RECOVERY_IN_PROCESS,
    MCP_SESSION_MODE: process.env.MCP_SESSION_MODE,
    PG_POOL_MAX: process.env.PG_POOL_MAX,
    VERCEL_URL: process.env.VERCEL_URL,
    VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
    STOREFRONT_PLATFORM_HOSTS: process.env.STOREFRONT_PLATFORM_HOSTS,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("keeps the in-process HODL loop on when Vercel is unset", () => {
    delete process.env.VERCEL;
    delete process.env.HODL_RECOVERY_IN_PROCESS;
    expect(shouldRunHodlRecoveryInProcess()).toBe(true);
  });

  it("turns the in-process HODL loop off on Vercel by default", () => {
    process.env.VERCEL = "1";
    delete process.env.HODL_RECOVERY_IN_PROCESS;
    expect(shouldRunHodlRecoveryInProcess()).toBe(false);
  });

  it("lets HODL_RECOVERY_IN_PROCESS override the host default", () => {
    process.env.VERCEL = "1";
    process.env.HODL_RECOVERY_IN_PROCESS = "true";
    expect(shouldRunHodlRecoveryInProcess()).toBe(true);

    delete process.env.VERCEL;
    process.env.HODL_RECOVERY_IN_PROCESS = "false";
    expect(shouldRunHodlRecoveryInProcess()).toBe(false);
  });

  it("uses in-memory MCP sessions off Vercel and stateless sessions on Vercel", () => {
    delete process.env.VERCEL;
    delete process.env.MCP_SESSION_MODE;
    expect(shouldUseStatelessMcpSessions()).toBe(false);

    process.env.VERCEL = "1";
    expect(shouldUseStatelessMcpSessions()).toBe(true);

    process.env.MCP_SESSION_MODE = "memory";
    expect(shouldUseStatelessMcpSessions()).toBe(false);
  });

  it("uses a small pool on Vercel and keeps the Replit pool size otherwise", () => {
    delete process.env.PG_POOL_MAX;
    delete process.env.VERCEL;
    expect(getDbPoolMax()).toBe(10);

    process.env.VERCEL = "1";
    expect(getDbPoolMax()).toBe(2);

    process.env.PG_POOL_MAX = "4";
    expect(getDbPoolMax()).toBe(4);
  });

  it("collects Vercel deployment hosts and STOREFRONT_PLATFORM_HOSTS", () => {
    process.env.VERCEL_URL = "shopstr-git-preview.vercel.app";
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "shopstr.vercel.app";
    process.env.STOREFRONT_PLATFORM_HOSTS = "preview.example, other.example";
    expect(getConfiguredPlatformHosts()).toEqual(
      expect.arrayContaining([
        "shopstr-git-preview.vercel.app",
        "shopstr.vercel.app",
        "preview.example",
        "other.example",
      ])
    );
  });
});

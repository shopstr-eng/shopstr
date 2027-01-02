import {
  isMaintenanceExemptPath,
  isMaintenanceMode,
  isReadOnlyMode,
  isSafeReadMethod,
} from "@/utils/maintenance";

describe("maintenance flags", () => {
  const originalMaintenance = process.env.SHOPSTR_MAINTENANCE_MODE;
  const originalReadOnly = process.env.SHOPSTR_READ_ONLY;

  afterEach(() => {
    if (originalMaintenance === undefined) {
      delete process.env.SHOPSTR_MAINTENANCE_MODE;
    } else {
      process.env.SHOPSTR_MAINTENANCE_MODE = originalMaintenance;
    }
    if (originalReadOnly === undefined) delete process.env.SHOPSTR_READ_ONLY;
    else process.env.SHOPSTR_READ_ONLY = originalReadOnly;
  });

  it("stays off unless the env flag is set", () => {
    delete process.env.SHOPSTR_MAINTENANCE_MODE;
    delete process.env.SHOPSTR_READ_ONLY;
    expect(isMaintenanceMode()).toBe(false);
    expect(isReadOnlyMode()).toBe(false);
  });

  it("treats maintenance mode as read-only", () => {
    process.env.SHOPSTR_MAINTENANCE_MODE = "true";
    expect(isMaintenanceMode()).toBe(true);
    expect(isReadOnlyMode()).toBe(true);
  });

  it("allows health checks and safe methods", () => {
    expect(isMaintenanceExemptPath("/api/health")).toBe(true);
    expect(isSafeReadMethod("GET")).toBe(true);
    expect(isSafeReadMethod("POST")).toBe(false);
  });
});

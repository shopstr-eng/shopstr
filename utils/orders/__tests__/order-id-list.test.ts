import {
  MAX_ORDER_ID_LENGTH,
  parseOrderIdList,
} from "@/utils/orders/order-id-list";

describe("parseOrderIdList", () => {
  it("accepts a single string and trims it", () => {
    expect(parseOrderIdList("  order-1 ")).toEqual({
      ok: true,
      orderIds: ["order-1"],
    });
  });

  it("trims, drops blanks and de-duplicates an array", () => {
    expect(parseOrderIdList(["a", " a ", "", "  ", "b"])).toEqual({
      ok: true,
      orderIds: ["a", "b"],
    });
  });

  it("treats a missing value as an empty list", () => {
    expect(parseOrderIdList(undefined)).toEqual({ ok: true, orderIds: [] });
    expect(parseOrderIdList(null)).toEqual({ ok: true, orderIds: [] });
  });

  it("rejects values that are not strings", () => {
    expect(parseOrderIdList(42)).toMatchObject({ ok: false, status: 400 });
    expect(parseOrderIdList(["a", 1])).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("rejects ids longer than the maximum length", () => {
    expect(
      parseOrderIdList(["x".repeat(MAX_ORDER_ID_LENGTH + 1)])
    ).toMatchObject({ ok: false, status: 400 });
  });

  // Postgres text cannot hold a NUL byte, so one such id made the whole
  // lookup throw and the endpoint answer 500.
  it("rejects ids containing a NUL character", () => {
    expect(parseOrderIdList(["order-1", "bad\0id"])).toEqual({
      ok: false,
      status: 400,
      error: "Invalid order ID. Order IDs cannot contain NUL characters.",
    });
    expect(parseOrderIdList("bad\0id")).toMatchObject({
      ok: false,
      status: 400,
    });
  });
});

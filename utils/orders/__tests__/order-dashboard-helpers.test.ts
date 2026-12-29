import { getPublicKey, nip19 } from "nostr-tools";
import {
  buildOrdersCsv,
  escapeCsvCell,
  filterDashboardOrders,
  getOrderStatusCounts,
  type DashboardOrderRecord,
} from "../order-dashboard-helpers";

const ALICE = getPublicKey(new Uint8Array(32).fill(1));
const BOB = getPublicKey(new Uint8Array(32).fill(2));
const ALICE_NPUB = nip19.npubEncode(ALICE);
const BOB_NPUB = nip19.npubEncode(BOB);

function makeOrder(
  overrides: Partial<DashboardOrderRecord> = {}
): DashboardOrderRecord {
  return {
    orderId: "7f0c1a52-3d4e-4b6f-8a9b-0c1d2e3f4a5b",
    buyerPubkey: ALICE,
    sellerPubkey: BOB,
    productAddress: `30402:${BOB}:raw-milk`,
    productTitle: "Raw Whole Milk",
    quantity: 2,
    amount: 5000,
    currency: "sats",
    status: "pending",
    orderCreatedAt: 1734700000,
    isSale: true,
    ...overrides,
  };
}

describe("order-dashboard-helpers", () => {
  describe("filterDashboardOrders", () => {
    const orders: DashboardOrderRecord[] = [
      makeOrder({
        orderId: "ord-1111",
        productTitle: "Pasture Butter",
        status: "pending",
      }),
      makeOrder({
        orderId: "ord-2222",
        productTitle: "Raw Honey",
        status: "confirmed",
        isSale: false,
      }),
      makeOrder({
        orderId: "ord-3333",
        productTitle: "Goat Cheese",
        status: "shipped",
        tracking: "1Z999AA101",
        carrier: "UPS",
      }),
      makeOrder({
        orderId: "ord-4444",
        productTitle: "Sourdough Loaf",
        status: "completed",
      }),
      makeOrder({
        orderId: "ord-5555",
        productTitle: "Grassfed Beef",
        status: "canceled",
      }),
      makeOrder({
        orderId: "ord-6666",
        productTitle: "Maple Syrup",
        status: "cancelled",
      }),
    ];

    it("filters by status including completed/delivered and canceled/cancelled aliases", () => {
      expect(
        filterDashboardOrders(orders, { status: "all" }).map((o) => o.orderId)
      ).toEqual([
        "ord-1111",
        "ord-2222",
        "ord-3333",
        "ord-4444",
        "ord-5555",
        "ord-6666",
      ]);

      expect(
        filterDashboardOrders(orders, { status: "pending" }).map(
          (o) => o.orderId
        )
      ).toEqual(["ord-1111"]);

      expect(
        filterDashboardOrders(orders, { status: "completed" }).map(
          (o) => o.orderId
        )
      ).toEqual(["ord-4444"]);

      expect(
        filterDashboardOrders(orders, { status: "canceled" }).map(
          (o) => o.orderId
        )
      ).toEqual(["ord-5555", "ord-6666"]);
    });

    it("searches across order ID, product title, pubkey/npub, and tracking number", () => {
      expect(
        filterDashboardOrders(orders, { query: "ORD-2222" }).map(
          (o) => o.orderId
        )
      ).toEqual(["ord-2222"]);

      expect(
        filterDashboardOrders(orders, { query: "honey" }).map((o) => o.orderId)
      ).toEqual(["ord-2222"]);

      expect(
        filterDashboardOrders(orders, { query: "1z999aa" }).map(
          (o) => o.orderId
        )
      ).toEqual(["ord-3333"]);

      expect(
        filterDashboardOrders(orders, { query: ALICE_NPUB.slice(0, 16) }).length
      ).toBe(6);

      expect(
        filterDashboardOrders(orders, {
          query: BOB_NPUB,
          status: "confirmed",
        }).map((o) => o.orderId)
      ).toEqual(["ord-2222"]);
    });

    it("computes per-status counts", () => {
      expect(getOrderStatusCounts(orders)).toEqual({
        all: 6,
        pending: 1,
        confirmed: 1,
        shipped: 1,
        completed: 1,
        canceled: 2,
      });
    });
  });

  describe("escapeCsvCell & buildOrdersCsv", () => {
    it("neutralizes formula-injection prefixes and escapes RFC 4180 characters", () => {
      expect(escapeCsvCell("=CMD('calc')")).toBe("'=CMD('calc')");
      expect(escapeCsvCell("+1+1")).toBe("'+1+1");
      expect(escapeCsvCell("-100")).toBe("'-100");
      expect(escapeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
      expect(escapeCsvCell("  =1+1")).toBe("'  =1+1");
      expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
      expect(escapeCsvCell('Line 1, "quoted"')).toBe('"Line 1, ""quoted"""');
    });

    it.each([
      [3, 6, 18],
      [undefined, 6, 6],
      [3, 1, 3],
      [3, undefined, 3],
    ])(
      "exports quantity %s with bundle size %s as %i units",
      (quantity, selectedBulkOption, units) => {
        const csv = buildOrdersCsv([
          makeOrder({ quantity, selectedBulkOption }),
        ]);
        expect(csv).toContain(`,Raw Whole Milk x ${units},`);
      }
    );

    it("does not multiply the unit count already sent by MCP", () => {
      const order = makeOrder({
        orderId: "mcp_1700000000000_1234abcd",
        quantity: 18,
        selectedBulkOption: 6,
      });
      expect(buildOrdersCsv([order])).toContain(",Raw Whole Milk x 18,");
    });

    it("builds a complete CSV with optional Type column and sanitized values", () => {
      const csv = buildOrdersCsv(
        [
          makeOrder({
            orderId: "ord-1",
            productTitle: '=EVIL("A")',
            address: "123 Farm Ln, Apt 2",
            tracking: "TRK-99",
            carrier: "USPS",
            paymentMethod: "Cashu",
            donationAmount: 42,
          }),
        ],
        { includeTypeColumn: true }
      );

      const lines = csv.split("\r\n");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("Order ID,Type,Counterparty,Amount");
      expect(lines[1]).toContain("ord-1,Sale,");
      expect(lines[1]).toContain(`"123 Farm Ln, Apt 2"`);
      expect(lines[1]).toContain(`"'=EVIL(""A"") x 2"`);
      expect(lines[1]).toContain("USPS,TRK-99,42");

      const sellerCsv = buildOrdersCsv([makeOrder()], {
        includeTypeColumn: false,
      });
      expect(sellerCsv.split("\r\n")[0]).not.toContain(",Type,");
    });
  });
});

import {
  adoptStorefrontSellerFromUrl,
  getStorefrontCartQuantity,
} from "../storefront-cart";

describe("getStorefrontCartQuantity", () => {
  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
  });

  it("returns the total cart count when no seller pubkey is provided", () => {
    localStorage.setItem(
      "cart",
      JSON.stringify([
        { id: "1", pubkey: "seller-a" },
        { id: "2", pubkey: "seller-b" },
        { id: "3", pubkey: "seller-a" },
      ])
    );

    expect(getStorefrontCartQuantity()).toBe(3);
  });

  it("returns only the matching seller count for storefront carts", () => {
    localStorage.setItem(
      "cart",
      JSON.stringify([
        { id: "1", pubkey: "seller-a" },
        { id: "2", pubkey: "seller-b" },
        { id: "3", pubkey: "seller-a" },
      ])
    );

    expect(getStorefrontCartQuantity("seller-a")).toBe(2);
    expect(getStorefrontCartQuantity("seller-b")).toBe(1);
  });

  it("returns zero and removes malformed cart storage", () => {
    const removeItemSpy = jest.spyOn(Storage.prototype, "removeItem");
    localStorage.setItem("cart", "{bad-json");

    expect(getStorefrontCartQuantity("seller-a")).toBe(0);
    expect(removeItemSpy).toHaveBeenCalledWith("cart");
  });
});

describe("adoptStorefrontSellerFromUrl", () => {
  const seller = "c".repeat(64);

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("scopes the cart to the shop named in the URL", () => {
    expect(adoptStorefrontSellerFromUrl(`?storefront=${seller}`)).toBe(seller);
    expect(localStorage.getItem("sf_seller_pubkey")).toBe(seller);
    expect(sessionStorage.getItem("sf_seller_pubkey")).toBe(seller);
  });

  it("drops the slug of a different shop seen earlier", () => {
    localStorage.setItem("sf_seller_pubkey", "d".repeat(64));
    localStorage.setItem("sf_shop_slug", "other");
    sessionStorage.setItem("sf_shop_slug", "other");

    adoptStorefrontSellerFromUrl(`?storefront=${seller}`);

    expect(localStorage.getItem("sf_seller_pubkey")).toBe(seller);
    expect(localStorage.getItem("sf_shop_slug")).toBeNull();
    expect(sessionStorage.getItem("sf_shop_slug")).toBeNull();
  });

  it("keeps the slug when the shop is unchanged", () => {
    localStorage.setItem("sf_seller_pubkey", seller);
    localStorage.setItem("sf_shop_slug", "farm");

    adoptStorefrontSellerFromUrl(`?storefront=${seller}`);

    expect(localStorage.getItem("sf_shop_slug")).toBe("farm");
  });

  it.each([
    "",
    "?storefront=",
    "?storefront=abc",
    `?storefront=${"C".repeat(64)}`,
  ])("ignores %j", (search) => {
    localStorage.setItem("sf_seller_pubkey", "d".repeat(64));
    expect(adoptStorefrontSellerFromUrl(search)).toBeNull();
    expect(localStorage.getItem("sf_seller_pubkey")).toBe("d".repeat(64));
  });
});

import { getNavTextColor } from "@/utils/storefront-colors";

const DARK = "#1a1a1a";
const LIGHT = "#ffffff";

describe("getNavTextColor", () => {
  it("uses dark text on light six-digit colors", () => {
    expect(getNavTextColor("#ffffff")).toBe(DARK);
    expect(getNavTextColor("#F5F5DC")).toBe(DARK);
  });

  it("uses light text on dark six-digit colors", () => {
    expect(getNavTextColor("#000000")).toBe(LIGHT);
    expect(getNavTextColor("#4a7c59")).toBe(LIGHT);
  });

  it("treats three-digit shorthand like its six-digit form", () => {
    expect(getNavTextColor("#fff")).toBe(DARK);
    expect(getNavTextColor("#FFE")).toBe(DARK);
    expect(getNavTextColor("#000")).toBe(LIGHT);
    expect(getNavTextColor("#47a")).toBe(getNavTextColor("#4477aa"));
  });

  it("ignores surrounding whitespace", () => {
    expect(getNavTextColor(" #ffffff ")).toBe(DARK);
  });

  it("falls back to light text for values it cannot parse", () => {
    expect(getNavTextColor("")).toBe(LIGHT);
    expect(getNavTextColor("#ffff")).toBe(LIGHT);
    expect(getNavTextColor("#gggggg")).toBe(LIGHT);
    expect(getNavTextColor("white")).toBe(LIGHT);
  });
});

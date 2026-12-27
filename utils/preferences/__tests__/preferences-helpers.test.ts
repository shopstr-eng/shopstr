import { promoteToPrimary } from "../preferences-helpers";

describe("promoteToPrimary", () => {
  it("moves an existing item to index 0 while preserving order of others", () => {
    expect(
      promoteToPrimary(
        ["https://mint.a", "https://mint.b", "https://mint.c"],
        "https://mint.c"
      )
    ).toEqual(["https://mint.c", "https://mint.a", "https://mint.b"]);
  });

  it("prepends a new item without mutating the original array", () => {
    const original = ["https://mint.a"];
    expect(promoteToPrimary(original, "https://mint.b")).toEqual([
      "https://mint.b",
      "https://mint.a",
    ]);
    expect(original).toEqual(["https://mint.a"]);
  });

  it("returns a shallow copy unchanged when target is empty", () => {
    expect(promoteToPrimary(["https://mint.a"], "")).toEqual([
      "https://mint.a",
    ]);
  });
});

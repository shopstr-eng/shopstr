import {
  confirmationSatisfies,
  getListingAgeThreshold,
  readAgeConfirmation,
  sellerAgeThreshold,
  writeAgeConfirmation,
} from "@/utils/age-restriction";
import { STORAGE_KEYS } from "@/utils/storage";

describe("age-restriction helpers", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-age-confirmed");
  });

  it("treats content warnings without an age tag as 18+", () => {
    expect(getListingAgeThreshold({ contentWarning: true })).toBe(18);
    expect(getListingAgeThreshold({ ageRestriction: 21 })).toBe(21);
    expect(getListingAgeThreshold({})).toBeUndefined();
  });

  it("uses the highest seller threshold", () => {
    expect(
      sellerAgeThreshold([{ ageRestriction: 18 }, { ageRestriction: 21 }, {}])
    ).toBe(21);
  });

  it("lets a 21+ confirmation satisfy 18+ and expires old records", () => {
    expect(confirmationSatisfies(21, 18)).toBe(true);
    expect(confirmationSatisfies(18, 21)).toBe(false);

    writeAgeConfirmation(21);
    expect(readAgeConfirmation()).toBe(21);
    expect(document.documentElement.getAttribute("data-age-confirmed")).toBe(
      "21"
    );

    window.localStorage.setItem(
      STORAGE_KEYS.AGE_CONFIRMATION,
      JSON.stringify({ confirmedAge: 21, expiresAt: Date.now() - 1 })
    );
    expect(readAgeConfirmation()).toBeUndefined();
  });
});

import locations from "@/public/locationSelection.json";
import {
  hasValidShippingPostcode,
  isShippingPostcodeRequired,
} from "../shipping-postcode";

// Picker countries on the UPU list of destinations without postcodes
// https://www.upu.int/UPU/media/upu/documents/PostCode/General-Addressing-Issues.pdf#page=4
const NO_POSTCODE_COUNTRIES = [
  "Angola",
  "Antigua & Barbuda",
  "Bahamas",
  "Bolivia",
  "Cote D'Ivoire",
  "Fiji",
  "Jamaica",
  "Qatar",
  "St Maarten",
  "United Arab Emirates",
  "Zimbabwe",
];

describe("shipping postcode", () => {
  it.each(NO_POSTCODE_COUNTRIES)(
    "does not require a postcode for %s",
    (country) => {
      expect(isShippingPostcodeRequired(country)).toBe(false);
      expect(hasValidShippingPostcode(country, "")).toBe(true);
    }
  );

  it.each([
    "United States of America",
    "Korea South",
    "Dominican Republic",
    "Ireland",
  ])("requires a postcode for %s", (country) => {
    expect(isShippingPostcodeRequired(country)).toBe(true);
    expect(hasValidShippingPostcode(country, "")).toBe(false);
    expect(hasValidShippingPostcode(country, "12345")).toBe(true);
  });

  it("only lists countries that the country picker offers", () => {
    const pickerCountries = new Set(
      locations.countries.map(({ country }) => country.toLowerCase())
    );
    for (const country of NO_POSTCODE_COUNTRIES) {
      expect(pickerCountries.has(country.toLowerCase())).toBe(true);
    }
  });
});

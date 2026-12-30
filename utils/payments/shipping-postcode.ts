// Destinations listed by the UPU as having no postcode requirement.
// https://www.upu.int/UPU/media/upu/documents/PostCode/General-Addressing-Issues.pdf#page=4
// Names as public/locationSelection.json spells them.
const OPTIONAL_POSTCODE_DESTINATIONS = new Set([
  "angola",
  "antigua & barbuda",
  "aruba",
  "bahamas",
  "belize",
  "benin",
  "bolivia",
  "bonaire",
  "botswana",
  "burkina faso",
  "burundi",
  "cameroon",
  "central african republic",
  "chad",
  "comoros",
  "congo",
  "cook islands",
  "cote d'ivoire",
  "curacao",
  "dominica",
  "equatorial guinea",
  "eritrea",
  "fiji",
  "gabon",
  "gambia",
  "grenada",
  "jamaica",
  "korea north",
  "libya",
  "mali",
  "mauritania",
  "qatar",
  "rwanda",
  "sao tome & principe",
  "seychelles",
  "sierra leone",
  "solomon islands",
  "somalia",
  "st maarten",
  "suriname",
  "syria",
  "togo",
  "tokelau",
  "tonga",
  "tuvalu",
  "united arab emirates",
  "vanuatu",
  "yemen",
  "zimbabwe",
]);

export function isShippingPostcodeRequired(country?: string): boolean {
  return !OPTIONAL_POSTCODE_DESTINATIONS.has(
    country?.trim().toLowerCase() ?? ""
  );
}

export function hasValidShippingPostcode(
  country?: string,
  postcode?: string
): boolean {
  return !isShippingPostcodeRequired(country) || Boolean(postcode?.trim());
}

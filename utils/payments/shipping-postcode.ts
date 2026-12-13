// Destinations listed by the UPU as having no postcode requirement.
// https://www.upu.int/UPU/media/upu/documents/PostCode/General-Addressing-Issues.pdf#page=4
const OPTIONAL_POSTCODE_DESTINATIONS = new Set([
  "qatar",
  "united arab emirates",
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

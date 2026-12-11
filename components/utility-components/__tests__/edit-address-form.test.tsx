import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import EditAddressForm from "@/components/utility-components/edit-address-form";
import type { SavedAddress } from "@/utils/types/types";

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getSavedAddresses: jest.fn(() => []),
}));

function savedAddress(overrides: Partial<SavedAddress>): SavedAddress {
  return {
    id: "address-1",
    label: "Home",
    name: "Ada Lovelace",
    address: "1 Main Rd",
    unit: "",
    city: "Dubai",
    state: "Dubai",
    zip: "",
    country: "United Arab Emirates",
    isDefault: false,
    ...overrides,
  } as SavedAddress;
}

function submit(address: SavedAddress) {
  const onSave = jest.fn();
  render(
    <EditAddressForm address={address} onSave={onSave} onClose={jest.fn()} />
  );
  fireEvent.submit(screen.getByLabelText(/Address Label/i).closest("form")!);
  return onSave;
}

describe("EditAddressForm postcode", () => {
  it("saves an address without a postcode where it is optional", async () => {
    const onSave = submit(savedAddress({}));

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({ zip: "", country: "United Arab Emirates" })
      )
    );
  });

  it("still requires a postcode for other destinations", async () => {
    const onSave = submit(
      savedAddress({ city: "New York", state: "NY", country: "USA" })
    );

    expect(await screen.findByText("Zip code is required")).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });
});

import type { ComponentProps, ReactNode } from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import ProductForm from "../product-form";
import {
  makeProductData,
  renderWithCheckoutContext,
} from "@/test-utils/checkout-test-helpers";
import { PostListing } from "@/utils/nostr/nostr-helper-functions";
import type { NostrEvent } from "@/utils/types/types";

jest.mock("next/router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

jest.mock("@heroui/react", () => {
  const content = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    Modal: content,
    ModalContent: content,
    ModalHeader: content,
    ModalBody: content,
    ModalFooter: content,
    Button: ({ children, onClick, type }: ComponentProps<"button">) => (
      <button type={type ?? "button"} onClick={onClick}>
        {children}
      </button>
    ),
    Input: ({
      label,
      value,
      onChange,
      endContent,
    }: ComponentProps<"input"> & {
      label: string;
      endContent?: ReactNode;
    }) => (
      <>
        <input aria-label={label} value={value ?? ""} onChange={onChange} />
        {endContent}
      </>
    ),
    Select: () => null,
    SelectSection: content,
    SelectItem: () => null,
    Textarea: () => null,
    Image: () => null,
    Switch: () => null,
  };
});

jest.mock("react-responsive-carousel", () => ({
  Carousel: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
jest.mock(
  "../utility-components/dropdowns/location-dropdown",
  () => () => null
);
jest.mock(
  "../utility-components/modals/confirm-action-modal",
  () => () => null
);
jest.mock("../utility-components/file-uploader", () => ({
  FileUploaderButton: () => null,
}));
jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getStoredRelays: () => ["wss://relay.example"],
  PostListing: jest.fn(),
}));

const previousEvent: NostrEvent = {
  id: "old-event",
  pubkey: "seller_pubkey",
  kind: 30402,
  created_at: 1700000000,
  tags: [["d", "my-listing"]],
  content: "",
  sig: "sig",
};

async function saveEdit(event: NostrEvent, d?: string) {
  const handleDelete = jest.fn();
  const addNewlyCreatedProductEvent = jest.fn();
  const removeDeletedProductEvent = jest.fn();
  const updatedEvent = { ...previousEvent, id: "edited-event" };
  jest.mocked(PostListing).mockResolvedValue(updatedEvent);

  renderWithCheckoutContext(
    <ProductForm
      showModal
      oldValues={makeProductData({
        id: event.id,
        createdAt: event.created_at,
        categories: ["Art"],
        d,
        rawEvent: event,
      })}
      handleModalToggle={jest.fn()}
      handleDelete={handleDelete}
    />,
    {
      signer: { pubkey: event.pubkey },
      product: {
        productEvents: [event],
        addNewlyCreatedProductEvent,
        removeDeletedProductEvent,
      },
    }
  );

  fireEvent.change(screen.getByRole("textbox", { name: "Price" }), {
    target: { value: "750" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Edit Product" }));

  await waitFor(() =>
    expect(addNewlyCreatedProductEvent).toHaveBeenCalledWith(updatedEvent)
  );
  return { handleDelete, removeDeletedProductEvent };
}

afterEach(() => jest.clearAllMocks());

it("publishes an edit at the same address and only removes the old card locally", async () => {
  const { handleDelete, removeDeletedProductEvent } = await saveEdit(
    previousEvent,
    "my-listing"
  );

  expect(handleDelete).not.toHaveBeenCalled();
  expect(removeDeletedProductEvent).toHaveBeenCalledWith(previousEvent.id);
  const [tags, , , , previousCreatedAt] =
    jest.mocked(PostListing).mock.calls[0]!;
  expect(tags).toEqual(
    expect.arrayContaining([
      ["d", "my-listing"],
      ["price", "750", "SATS"],
    ])
  );
  expect(previousCreatedAt).toBe(previousEvent.created_at);
});

it.each([
  [1, "zapsnag"],
  [30402, undefined],
])(
  "still retires a kind-%s event when the edit creates a different address",
  async (kind, d) => {
    const { handleDelete, removeDeletedProductEvent } = await saveEdit(
      { ...previousEvent, kind, tags: d ? [["d", d]] : [] },
      d
    );

    expect(handleDelete).toHaveBeenCalledWith(previousEvent.id);
    expect(removeDeletedProductEvent).not.toHaveBeenCalled();
    expect(jest.mocked(PostListing).mock.calls[0]?.[4]).toBeUndefined();
  }
);

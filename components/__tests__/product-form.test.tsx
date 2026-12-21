import type { ComponentProps, ReactNode } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import ProductForm from "../product-form";
import {
  makeProductData,
  renderWithCheckoutContext,
} from "@/test-utils/checkout-test-helpers";
import {
  finalizeAndSendNostrEvent,
  PostListing,
} from "@/utils/nostr/nostr-helper-functions";
import { parseTags } from "@/utils/parsers/product-parser-functions";
import { requireAvailableListing } from "@/utils/payments/listing-pricing";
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
    Button: ({
      children,
      onClick,
      type,
      disabled,
      isDisabled,
    }: ComponentProps<"button"> & { isDisabled?: boolean }) => (
      <button
        type={type ?? "button"}
        disabled={disabled || isDisabled}
        onClick={onClick}
      >
        {children}
      </button>
    ),
    Input: ({
      label,
      "aria-label": ariaLabel,
      type,
      value,
      onChange,
      endContent,
      errorMessage,
    }: ComponentProps<"input"> & {
      label?: string;
      endContent?: ReactNode;
      errorMessage?: string;
    }) => (
      <>
        <input
          aria-label={label ?? ariaLabel}
          type={type}
          value={value ?? ""}
          onChange={onChange}
        />
        {endContent}
        {errorMessage && <span role="alert">{errorMessage}</span>}
      </>
    ),
    Select: ({
      "aria-label": ariaLabel,
      onChange,
    }: {
      "aria-label"?: string;
      onChange?: ComponentProps<"input">["onChange"];
    }) =>
      ariaLabel ? <input aria-label={ariaLabel} onChange={onChange} /> : null,
    SelectSection: content,
    SelectItem: () => null,
    Textarea: ({
      label,
      value,
      onChange,
    }: ComponentProps<"textarea"> & { label: string }) => (
      <textarea aria-label={label} value={value ?? ""} onChange={onChange} />
    ),
    Image: () => null,
    Switch: ({
      "aria-label": label,
      isSelected,
      isDisabled,
      onValueChange,
    }: {
      "aria-label"?: string;
      isSelected: boolean;
      isDisabled?: boolean;
      onValueChange: (selected: boolean) => void;
    }) => (
      <input
        aria-label={label}
        type="checkbox"
        checked={isSelected}
        disabled={isDisabled}
        onChange={(event) => onValueChange(event.target.checked)}
      />
    ),
  };
});

jest.mock("react-responsive-carousel", () => ({
  Carousel: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
jest.mock(
  "../utility-components/dropdowns/location-dropdown",
  () =>
    function MockLocationDropdown({
      onChange,
    }: {
      onChange?: ComponentProps<"input">["onChange"];
    }) {
      return <input aria-label="Location" onChange={onChange} />;
    }
);
jest.mock(
  "../utility-components/modals/confirm-action-modal",
  () => () => null
);
jest.mock("../utility-components/file-uploader", () => ({
  FileUploaderButton: ({
    imgCallbackOnUpload,
  }: {
    imgCallbackOnUpload?: (url: string) => void;
  }) => (
    <button
      type="button"
      onClick={() => imgCallbackOnUpload?.("https://example.com/product.png")}
    >
      Mock Upload Image
    </button>
  ),
}));
jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getStoredRelays: () => ["wss://relay.example"],
  PostListing: jest.fn(),
  finalizeAndSendNostrEvent: jest.fn(),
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

function renderEdit(event: NostrEvent, d?: string) {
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
        quantity: parseTags(event)?.quantity,
        visibility: parseTags(event)?.visibility,
        volumes: parseTags(event)?.volumes,
        volumePrices: parseTags(event)?.volumePrices,
        weights: parseTags(event)?.weights,
        weightPrices: parseTags(event)?.weightPrices,
        bulkPrices: parseTags(event)?.bulkPrices,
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

  return {
    handleDelete,
    removeDeletedProductEvent,
    addNewlyCreatedProductEvent,
    updatedEvent,
  };
}

const submitEdit = () =>
  fireEvent.click(screen.getByRole("button", { name: "Edit Product" }));

const toggleAdditionalOptions = () =>
  fireEvent.click(screen.getByRole("button", { name: /Additional options/ }));

const quantityInput = () =>
  screen.getByRole("spinbutton", { name: "Quantity" });

async function saveEdit(event: NostrEvent, d?: string) {
  const {
    handleDelete,
    removeDeletedProductEvent,
    addNewlyCreatedProductEvent,
    updatedEvent,
  } = renderEdit(event, d);

  fireEvent.change(screen.getByRole("spinbutton", { name: "Price" }), {
    target: { value: "750" },
  });
  submitEdit();

  await waitFor(() =>
    expect(addNewlyCreatedProductEvent).toHaveBeenCalledWith(updatedEvent)
  );
  return { handleDelete, removeDeletedProductEvent };
}

afterEach(() => jest.clearAllMocks());

it("keeps a hidden listing hidden after editing its price", async () => {
  const hiddenEvent = {
    ...previousEvent,
    tags: [...previousEvent.tags, ["visibility", "hidden"]],
  };
  await saveEdit(hiddenEvent, "my-listing");

  expect(screen.getByRole("checkbox", { name: "Hide listing" })).toBeChecked();
  expect(jest.mocked(PostListing).mock.calls[0]?.[0]).toContainEqual([
    "visibility",
    "hidden",
  ]);
  expect(finalizeAndSendNostrEvent).not.toHaveBeenCalled();
});

it("publishes a public revision when the seller switches Hide listing off", async () => {
  renderEdit(
    {
      ...previousEvent,
      tags: [...previousEvent.tags, ["visibility", "hidden"]],
    },
    "my-listing"
  );

  fireEvent.click(screen.getByRole("checkbox", { name: "Hide listing" }));
  submitEdit();

  await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
  const [tags] = jest.mocked(PostListing).mock.calls[0]!;
  expect(tags.find(([type]) => type === "visibility")).toBeUndefined();
  expect(parseTags({ ...previousEvent, tags })?.visibility).toBe("on-sale");
});

it("turns off flash sale broadcasting when the seller hides a listing", async () => {
  renderEdit(previousEvent, "my-listing");
  const flashSale = screen.getByRole("checkbox", {
    name: "Post as Flash Sale",
  });
  fireEvent.click(flashSale);
  fireEvent.click(screen.getByRole("checkbox", { name: "Hide listing" }));
  expect(flashSale).toBeDisabled();
  expect(flashSale).not.toBeChecked();
  submitEdit();

  await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
  expect(finalizeAndSendNostrEvent).not.toHaveBeenCalled();
});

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

it.each(["0", "0.5"])(
  "does not save a listing priced at %s, below the marketplace minimum of 1",
  async (price) => {
    renderEdit(previousEvent, "my-listing");

    fireEvent.change(screen.getByRole("spinbutton", { name: "Price" }), {
      target: { value: price },
    });
    submitEdit();

    expect(
      await screen.findByText("Price must be at least 1")
    ).toBeInTheDocument();
    expect(PostListing).not.toHaveBeenCalled();
  }
);

it("keeps a listing sold out after a description edit", async () => {
  renderEdit(
    { ...previousEvent, tags: [...previousEvent.tags, ["quantity", "0"]] },
    "my-listing"
  );

  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
    target: { value: "Updated description" },
  });
  submitEdit();

  await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
  const [tags] = jest.mocked(PostListing).mock.calls[0]!;
  expect(tags).toEqual(
    expect.arrayContaining([
      ["d", "my-listing"],
      ["summary", "Updated description"],
      ["quantity", "0"],
    ])
  );
  expect(() =>
    requireAvailableListing(parseTags({ ...previousEvent, tags })!)
  ).toThrow("Listing is sold out");
});

it.each([
  { previous: undefined, entered: "0", expected: "0" },
  { previous: "0", entered: "5", expected: "5" },
  { previous: "5", entered: "", expected: undefined },
])(
  "saves the stock value $entered over $previous",
  async ({ previous, entered, expected }) => {
    renderEdit(
      {
        ...previousEvent,
        tags:
          previous === undefined
            ? previousEvent.tags
            : [...previousEvent.tags, ["quantity", previous]],
      },
      "my-listing"
    );
    toggleAdditionalOptions();

    expect(quantityInput()).toHaveDisplayValue(previous ?? "");
    fireEvent.change(quantityInput(), { target: { value: entered } });
    toggleAdditionalOptions();
    submitEdit();

    await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
    const [tags] = jest.mocked(PostListing).mock.calls[0]!;
    expect(tags.find(([name]) => name === "quantity")).toEqual(
      expected === undefined ? undefined : ["quantity", expected]
    );
  }
);

it.each(["-1", "1.5"])("rejects a quantity of %s", async (entered) => {
  renderEdit(previousEvent, "my-listing");
  toggleAdditionalOptions();
  fireEvent.change(quantityInput(), { target: { value: entered } });
  toggleAdditionalOptions();
  submitEdit();

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Enter a whole number of 0 or more."
  );
  expect(PostListing).not.toHaveBeenCalled();
});

it("blocks flash sale publication while stock is zero", async () => {
  renderEdit(
    { ...previousEvent, tags: [...previousEvent.tags, ["quantity", "0"]] },
    "my-listing"
  );
  const flashSale = screen.getByRole("checkbox", {
    name: "Post as Flash Sale",
  });
  fireEvent.click(flashSale);
  submitEdit();

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Turn off Flash Sale to save a listing with zero stock."
  );
  expect(PostListing).not.toHaveBeenCalled();
  expect(finalizeAndSendNostrEvent).not.toHaveBeenCalled();

  fireEvent.click(flashSale);
  submitEdit();
  await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
});

it("creates a new listing with untouched Size Quantities and priced Volumes and Weights without crashing", async () => {
  const newEvent = { ...previousEvent, id: "created-event" };
  const addNewlyCreatedProductEvent = jest.fn();
  jest.mocked(PostListing).mockResolvedValue(newEvent);

  renderWithCheckoutContext(
    <ProductForm showModal handleModalToggle={jest.fn()} />,
    {
      signer: { pubkey: "seller_pubkey" },
      product: {
        productEvents: [],
        addNewlyCreatedProductEvent,
        removeDeletedProductEvent: jest.fn(),
      },
    }
  );

  fireEvent.click(
    screen.getAllByRole("button", { name: "Mock Upload Image" })[0]!
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Product name" }), {
    target: { value: "Cotton T-Shirt" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
    target: { value: "Soft organic cotton tee" },
  });
  fireEvent.change(screen.getByRole("spinbutton", { name: "Price" }), {
    target: { value: "500" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Location" }), {
    target: { value: "Worldwide" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Category" }), {
    target: { value: "Clothing" },
  });

  toggleAdditionalOptions();
  fireEvent.change(screen.getByRole("textbox", { name: "Sizes" }), {
    target: { value: "SM,MD" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Volumes" }), {
    target: { value: "Pint" },
  });
  fireEvent.change(
    within(screen.getByText("Pint:").parentElement!).getByRole("spinbutton"),
    { target: { value: "1500" } }
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Weights" }), {
    target: { value: "1 lb" },
  });
  fireEvent.change(
    within(screen.getByText("1 lb:").parentElement!).getByRole("spinbutton"),
    { target: { value: "2000" } }
  );

  fireEvent.click(screen.getByRole("button", { name: "List Product" }));

  await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
  const [tags] = jest.mocked(PostListing).mock.calls[0]!;
  expect(tags).toEqual(
    expect.arrayContaining([
      ["size", "SM", "0"],
      ["size", "MD", "0"],
      ["volume", "Pint", "1500"],
      ["weight", "1 lb", "2000"],
    ])
  );
  expect(addNewlyCreatedProductEvent).toHaveBeenCalledWith(newEvent);
});

it("re-enables the submit button and shows an error message when PostListing fails", async () => {
  const consoleErrorSpy = jest
    .spyOn(console, "error")
    .mockImplementation(() => {});
  renderEdit(previousEvent, "my-listing");
  jest.mocked(PostListing).mockRejectedValueOnce(new Error("Signer rejected"));

  const editButton = screen.getByRole("button", { name: "Edit Product" });
  fireEvent.click(editButton);

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Failed to publish listing. Please try again."
  );
  expect(editButton).toBeEnabled();
  consoleErrorSpy.mockRestore();
});

it.each([
  { tag: "volume", option: "250g", other: "500g" },
  { tag: "weight", option: "1kg", other: "2kg" },
])(
  "asks for a price before saving a $tag that has none",
  async ({ tag, option, other }) => {
    renderEdit(
      {
        ...previousEvent,
        tags: [...previousEvent.tags, [tag, option, "0"], [tag, other, "1800"]],
      },
      "my-listing"
    );
    submitEdit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Set a price of at least 1 for each ${tag}.`
    );
    expect(PostListing).not.toHaveBeenCalled();

    fireEvent.change(
      screen.getByRole("spinbutton", { name: `${option} price` }),
      { target: { value: "900" } }
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    submitEdit();

    await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
    const [tags] = jest.mocked(PostListing).mock.calls[0]!;
    expect(tags.filter(([name]) => name === tag)).toEqual([
      [tag, option, "900"],
      [tag, other, "1800"],
    ]);
  }
);

it.each(["volume", "weight"])(
  "saves a %s whose name has a comma and a space",
  async (tag) => {
    renderEdit(
      {
        ...previousEvent,
        tags: [...previousEvent.tags, [tag, "Glass, 1L", "900"]],
      },
      "my-listing"
    );
    submitEdit();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Set a price of at least 1 for each ${tag}.`
    );

    for (const [option, price] of [
      ["Glass", "900"],
      ["1L", "950"],
    ]) {
      fireEvent.change(
        screen.getByRole("spinbutton", { name: `${option} price` }),
        { target: { value: price } }
      );
    }
    submitEdit();

    await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
    const [tags] = jest.mocked(PostListing).mock.calls[0]!;
    expect(tags.filter(([name]) => name === tag)).toEqual([
      [tag, "Glass", "900"],
      [tag, "1L", "950"],
    ]);
  }
);

describe("bulk tiers", () => {
  const bulkEvent = {
    ...previousEvent,
    tags: [...previousEvent.tags, ["bulk", "2", "18"], ["bulk", "20", "150"]],
  };
  const unitsInputs = () =>
    screen.getAllByRole("spinbutton", { name: "Units" });
  const priceInputs = () =>
    screen.getAllByRole("spinbutton", { name: "Total Price" });
  const savedBulkTags = () =>
    jest
      .mocked(PostListing)
      .mock.calls[0]![0].filter(([name]) => name === "bulk");

  it("keeps the other tier when the units pass through its value while typing", async () => {
    renderEdit(bulkEvent, "my-listing");

    // Typing 25 over 20 passes through 2, which the other tier already uses.
    fireEvent.change(unitsInputs()[1]!, { target: { value: "2" } });
    fireEvent.change(unitsInputs()[1]!, { target: { value: "25" } });

    expect(unitsInputs().map((input) => input.getAttribute("value"))).toEqual([
      "2",
      "25",
    ]);
    expect(priceInputs().map((input) => input.getAttribute("value"))).toEqual([
      "18",
      "150",
    ]);

    submitEdit();
    await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
    expect(savedBulkTags()).toEqual([
      ["bulk", "2", "18"],
      ["bulk", "25", "150"],
    ]);
  });

  it("keeps a new tier in place while its units are typed", async () => {
    renderEdit(bulkEvent, "my-listing");
    fireEvent.click(screen.getByRole("button", { name: "Add Bulk Tier" }));

    fireEvent.change(unitsInputs()[2]!, { target: { value: "1" } });
    fireEvent.change(unitsInputs()[2]!, { target: { value: "10" } });
    fireEvent.change(priceInputs()[2]!, { target: { value: "80" } });

    expect(unitsInputs().map((input) => input.getAttribute("value"))).toEqual([
      "2",
      "20",
      "10",
    ]);

    submitEdit();
    await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
    expect(savedBulkTags()).toEqual([
      ["bulk", "2", "18"],
      ["bulk", "20", "150"],
      ["bulk", "10", "80"],
    ]);
  });

  it("asks for different units instead of dropping a tier", async () => {
    renderEdit(bulkEvent, "my-listing");
    fireEvent.change(unitsInputs()[1]!, { target: { value: "2" } });
    submitEdit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Each bulk tier needs a different number of units."
    );
    expect(PostListing).not.toHaveBeenCalled();
  });
});

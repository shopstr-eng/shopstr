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
import {
  parseTags,
  type ProductData,
} from "@/utils/parsers/product-parser-functions";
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
    Button: ({ children, onClick, type }: ComponentProps<"button">) => (
      <button type={type ?? "button"} onClick={onClick}>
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
      "aria-label": label,
      selectedKeys,
      defaultSelectedKeys,
      onChange,
      disallowEmptySelection,
    }: ComponentProps<"input"> & {
      selectedKeys?: Iterable<string>;
      defaultSelectedKeys?: Iterable<string>;
      disallowEmptySelection?: boolean;
    }) => (
      <input
        aria-label={label}
        data-disallow-empty-selection={
          disallowEmptySelection ? "true" : undefined
        }
        value={[...(selectedKeys ?? defaultSelectedKeys ?? [])].join()}
        onChange={onChange}
      />
    ),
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
    ({ onChange, value }: ComponentProps<"input">) => (
      <input aria-label="Location" value={value ?? ""} onChange={onChange} />
    )
);
jest.mock(
  "../utility-components/modals/confirm-action-modal",
  () => () => null
);
jest.mock("../utility-components/file-uploader", () => ({
  FileUploaderButton: ({
    imgCallbackOnUpload,
  }: {
    imgCallbackOnUpload: (url: string) => void;
  }) => (
    <button type="button" onClick={() => imgCallbackOnUpload("new.jpg")}>
      Upload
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

function renderEdit(
  event: NostrEvent,
  d?: string,
  overrides?: Partial<ProductData>
) {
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
        contentWarning: parseTags(event)?.contentWarning,
        ageRestriction: parseTags(event)?.ageRestriction,
        rawEvent: event,
        ...overrides,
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

it("gives separate listings with the same name different addresses", async () => {
  jest.mocked(PostListing).mockResolvedValue(previousEvent);
  renderWithCheckoutContext(
    <ProductForm showModal handleModalToggle={jest.fn()} />,
    { signer: { pubkey: previousEvent.pubkey } }
  );
  for (const description of ["Blue ceramic mug", "Green ceramic mug"]) {
    fireEvent.click(screen.getAllByRole("button", { name: "Upload" })[0]!);
    for (const [field, value] of Object.entries({
      "Product name": "Mug",
      Description: description,
      Price: "500",
      Location: "USA",
      Category: "Art",
    })) {
      fireEvent.change(screen.getByLabelText(field), { target: { value } });
    }
    fireEvent.click(screen.getByRole("button", { name: "List Product" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Product name")).toHaveValue("")
    );
  }

  const addresses = jest.mocked(PostListing).mock.calls.map(([tags]) => {
    const d = tags.find(([key]) => key === "d")?.[1];
    expect(d).toBeTruthy();
    expect(tags.find(([key]) => key === "client")?.[2]).toBe(
      `31990:${previousEvent.pubkey}:${d}`
    );
    return d;
  });
  expect(new Set(addresses).size).toBe(2);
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

describe("listings without a valid price or currency", () => {
  function renderPriceEdit(priceTag?: string[]) {
    const event = {
      ...previousEvent,
      tags: [...previousEvent.tags, ...(priceTag ? [priceTag] : [])],
    };
    const parsed = parseTags(event)!;
    renderEdit(event, "my-listing", {
      price: parsed.price,
      currency: parsed.currency,
    });
  }
  const priceInput = () => screen.getByRole("spinbutton", { name: "Price" });

  it("edits a listing with no currency in the default currency", async () => {
    renderPriceEdit(["price", "25"]);
    expect(priceInput()).toHaveValue(25);
    expect(screen.getByRole("combobox")).toHaveValue("SAT");
    submitEdit();

    await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
    expect(jest.mocked(PostListing).mock.calls[0]![0]).toContainEqual([
      "price",
      "25",
      "SAT",
    ]);
  });

  it.each([
    ["no price tag", undefined, "SAT"],
    ["an invalid price", ["price", "ask me", "USD"], "USD"],
  ])(
    "asks for a price when the listing has %s",
    async (_case, priceTag, currency) => {
      renderPriceEdit(priceTag);
      expect(priceInput()).toHaveValue(null);
      submitEdit();
      expect(
        await screen.findByText("A price is required.")
      ).toBeInTheDocument();
      expect(PostListing).not.toHaveBeenCalled();

      fireEvent.change(priceInput(), { target: { value: "40" } });
      submitEdit();
      await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
      expect(
        jest
          .mocked(PostListing)
          .mock.calls[0]![0].filter(([name]) => name === "price")
      ).toEqual([["price", "40", currency]]);
    }
  );

  it.each([
    ["BTC", ["price", "0.5", "BTC"]],
    ["usd", ["price", "25", "usd"]],
  ])(
    "shows and publishes the unlisted currency %s",
    async (currency, priceTag) => {
      renderPriceEdit(priceTag);
      expect(screen.getByRole("combobox")).toHaveValue(currency);

      fireEvent.change(priceInput(), { target: { value: "50000" } });
      submitEdit();
      await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
      expect(jest.mocked(PostListing).mock.calls[0]![0]).toContainEqual([
        "price",
        "50000",
        currency,
      ]);
    }
  );

  it("lets the seller switch from an unlisted currency", async () => {
    renderPriceEdit(["price", "0.5", "BTC"]);
    fireEvent.change(priceInput(), { target: { value: "50000" } });
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "SAT" },
    });
    expect(screen.getByRole("combobox")).toHaveValue("SAT");
    submitEdit();

    await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
    expect(jest.mocked(PostListing).mock.calls[0]![0]).toContainEqual([
      "price",
      "50000",
      "SAT",
    ]);
  });
});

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

it("publishes the listing deadline on the flash sale note", async () => {
  renderEdit(previousEvent, "my-listing");
  toggleAdditionalOptions();
  const deadline = "2035-06-01T12:00";
  fireEvent.change(screen.getByLabelText("Valid Until (Optional)"), {
    target: { value: deadline },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Post as Flash Sale" }));
  submitEdit();

  await waitFor(() =>
    expect(finalizeAndSendNostrEvent).toHaveBeenCalledTimes(1)
  );
  const tag = ["valid_until", String(new Date(deadline).getTime() / 1000)];
  expect(jest.mocked(PostListing).mock.calls[0]![0]).toContainEqual(tag);
  expect(
    jest.mocked(finalizeAndSendNostrEvent).mock.calls[0]![2].tags
  ).toContainEqual(tag);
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

describe("saved tags", () => {
  // In the order the form writes them.
  const formTags = [
    ["d", "my-listing"],
    ["alt", "Product listing: Knife"],
    [
      "client",
      "Shopstr",
      "31990:seller_pubkey:my-listing",
      "wss://relay.example",
    ],
    ["title", "Knife"],
    ["summary", "A knife"],
    ["price", "50", "USD"],
    ["location", "Online"],
    ["shipping", "Pickup", "0", "USD"],
    ["visibility", "hidden"],
    ["image", "https://example.com/a.jpg"],
    ["t", "Art"],
    ["t", "shopstr"],
    ["quantity", "5"],
    ["size", "SM", "3"],
    ["size", "MD", "0"],
    ["volume", "Pint", "10"],
    ["weight", "1kg", "20"],
    ["bulk", "2", "18"],
    ["condition", "New"],
    ["status", "active"],
    ["required", "Name"],
    ["restrictions", "US only"],
    ["valid_until", "1899999960"],
    ["pickup_location", "Market"],
  ];
  const otherTags = [
    ["content-warning", "weapons"],
    ["L", "content-warning"],
    ["l", "weapons", "content-warning"],
    ["shipping_option", "30406:seller_pubkey:eu", "5"],
    ["shipping_option", "30406:seller_pubkey:us"],
    ["subscription_frequency", "weekly", "monthly"],
    ["a", "30405:seller_pubkey:knives"],
    ["stock", "5"],
    ["g", "u33"],
    ["expiration", "1899999960"],
  ];
  const replacedTags = [
    ["alt", "Product listing: Old title"],
    ["client", "Other client"],
    ["required_customer_info", "Name"],
    ["published_at", "1700000000"],
  ];

  function renderFullEdit() {
    const event = {
      ...previousEvent,
      tags: [...otherTags, ...replacedTags, ...formTags],
    };
    renderEdit(event, "my-listing", parseTags(event));
    toggleAdditionalOptions();
  }

  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  async function savedTags() {
    await waitFor(() => expect(PostListing).toHaveBeenCalledTimes(1));
    return jest.mocked(PostListing).mock.calls[0]![0];
  }

  it("keeps the tags the form does not know and writes its own once", async () => {
    renderFullEdit();
    submitEdit();

    const tags = await savedTags();
    expect(tags).toEqual([...formTags, ...otherTags]);
    expect(parseTags({ ...previousEvent, tags })?.contentWarning).toBe(true);
  });

  it("removes every field the seller clears and the tags that repeat it", async () => {
    renderFullEdit();
    change("Location", "Berlin");
    change("Shipping Option", "Free");
    for (const label of [
      "Quantity",
      "Sizes",
      "Volumes",
      "Weights",
      "Condition",
      "Status",
      "Required Customer Information",
      "Restrictions",
      "Valid Until (Optional)",
    ]) {
      change(label, "");
    }
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide listing" }));
    // The bulk pricing switch has no label.
    fireEvent.click(screen.getByRole("checkbox", { name: "" }));
    submitEdit();

    expect((await savedTags()).map(([name]) => name).join(" ")).toBe(
      "d alt client title summary price location shipping image t t " +
        "content-warning L l shipping_option shipping_option " +
        "subscription_frequency a"
    );
  });

  it("starts Quantity from Gamma stock and drops stale stock when restocking to the old quantity value", async () => {
    const event = {
      ...previousEvent,
      tags: [...formTags, ["stock", "0"]],
    };
    renderEdit(event, "my-listing", parseTags(event));
    toggleAdditionalOptions();

    expect(screen.getByLabelText("Quantity")).toHaveValue(0);

    change("Quantity", "5");
    submitEdit();

    const tags = await savedTags();
    expect(tags.some(([name]) => name === "stock")).toBe(false);
    expect(tags).toEqual(expect.arrayContaining([["quantity", "5"]]));
    expect(parseTags({ ...previousEvent, tags })?.stock).toBe(5);
  });

  it("writes age-restriction tags when the seller marks a listing 21+", async () => {
    jest.mocked(PostListing).mockResolvedValue(previousEvent);
    renderWithCheckoutContext(
      <ProductForm showModal handleModalToggle={jest.fn()} />,
      { product: { addNewlyCreatedProductEvent: jest.fn() } }
    );
    toggleAdditionalOptions();
    fireEvent.click(screen.getAllByRole("button", { name: "Upload" })[0]!);
    change("Product name", "Reserve");
    change("Description", "Age restricted");
    change("Price", "50");
    change("Location", "Online");
    change("Category", "Art");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Age-restricted listing" })
    );
    fireEvent.change(screen.getByLabelText("Age restriction threshold"), {
      target: { value: "21" },
    });
    fireEvent.click(screen.getByRole("button", { name: "List Product" }));

    const tags = await savedTags();
    expect(tags).toEqual(
      expect.arrayContaining([
        ["content-warning", "age-restricted"],
        ["age-restriction", "21"],
      ])
    );
    expect(parseTags({ ...previousEvent, tags })?.ageRestriction).toBe(21);
  });

  it("preserves an existing age restriction on edit", async () => {
    const event = {
      ...previousEvent,
      tags: [
        ["d", "my-listing"],
        ["title", "Reserve"],
        ["summary", "Age restricted"],
        ["price", "50", "USD"],
        ["location", "Online"],
        ["shipping", "N/A", "0", "USD"],
        ["image", "https://example.com/a.jpg"],
        ["t", "Art"],
        ["t", "shopstr"],
        ["content-warning", "age-restricted"],
        ["age-restriction", "18"],
      ],
    };
    renderEdit(event, "my-listing");
    expect(
      screen.getByRole("checkbox", { name: "Age-restricted listing" })
    ).toBeChecked();
    submitEdit();
    expect(await savedTags()).toEqual(
      expect.arrayContaining([
        ["content-warning", "age-restricted"],
        ["age-restriction", "18"],
      ])
    );
  });

  it("keeps other content warnings when saving an age-restricted listing", async () => {
    const event = {
      ...previousEvent,
      tags: [
        ["d", "my-listing"],
        ["title", "Reserve"],
        ["summary", "Age restricted"],
        ["price", "50", "USD"],
        ["location", "Online"],
        ["shipping", "N/A", "0", "USD"],
        ["image", "https://example.com/a.jpg"],
        ["t", "Art"],
        ["t", "shopstr"],
        ["content-warning", "age-restricted"],
        ["content-warning", "weapons"],
        ["L", "content-warning"],
        ["l", "weapons", "content-warning"],
        ["age-restriction", "21"],
      ],
    };
    renderEdit(event, "my-listing");
    submitEdit();
    const tags = await savedTags();
    expect(tags).toEqual(
      expect.arrayContaining([
        ["content-warning", "age-restricted"],
        ["content-warning", "weapons"],
        ["L", "content-warning"],
        ["l", "weapons", "content-warning"],
        ["age-restriction", "21"],
      ])
    );
    expect(parseTags({ ...previousEvent, tags })?.ageRestriction).toBe(21);
  });

  it("keeps 21+ selected when the current age option is chosen again", async () => {
    const event = {
      ...previousEvent,
      tags: [
        ["d", "my-listing"],
        ["title", "Reserve"],
        ["summary", "Age restricted"],
        ["price", "50", "USD"],
        ["location", "Online"],
        ["shipping", "N/A", "0", "USD"],
        ["image", "https://example.com/a.jpg"],
        ["t", "Art"],
        ["t", "shopstr"],
        ["content-warning", "age-restricted"],
        ["age-restriction", "21"],
      ],
    };
    renderEdit(event, "my-listing");
    const threshold = screen.getByLabelText("Age restriction threshold");
    expect(threshold).toHaveAttribute("data-disallow-empty-selection", "true");
    expect(threshold).toHaveValue("21");
    fireEvent.change(threshold, { target: { value: "" } });
    expect(screen.getByLabelText("Age restriction threshold")).toHaveValue(
      "21"
    );
    submitEdit();
    expect(await savedTags()).toEqual(
      expect.arrayContaining([["age-restriction", "21"]])
    );
  });

  it("clears a 21+ label that came from an l content-warning tag", async () => {
    const event = {
      ...previousEvent,
      tags: [
        ["d", "my-listing"],
        ["title", "Reserve"],
        ["summary", "Age restricted"],
        ["price", "50", "USD"],
        ["location", "Online"],
        ["shipping", "N/A", "0", "USD"],
        ["image", "https://example.com/a.jpg"],
        ["t", "Art"],
        ["t", "shopstr"],
        ["L", "content-warning"],
        ["l", "21", "content-warning"],
      ],
    };
    renderEdit(event, "my-listing");
    expect(
      screen.getByRole("checkbox", { name: "Age-restricted listing" })
    ).toBeChecked();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Age-restricted listing" })
    );
    submitEdit();
    const cleared = await savedTags();
    expect(cleared).not.toEqual(
      expect.arrayContaining([["l", "21", "content-warning"]])
    );
    expect(parseTags({ ...previousEvent, tags: cleared })?.ageRestriction).toBe(
      undefined
    );
  });

  it("replaces an l-tag 21+ label when the seller switches to 18+", async () => {
    const event = {
      ...previousEvent,
      tags: [
        ["d", "my-listing"],
        ["title", "Reserve"],
        ["summary", "Age restricted"],
        ["price", "50", "USD"],
        ["location", "Online"],
        ["shipping", "N/A", "0", "USD"],
        ["image", "https://example.com/a.jpg"],
        ["t", "Art"],
        ["t", "shopstr"],
        ["l", "21", "content-warning"],
      ],
    };
    renderEdit(event, "my-listing");
    fireEvent.change(screen.getByLabelText("Age restriction threshold"), {
      target: { value: "18" },
    });
    submitEdit();
    const tags = await savedTags();
    expect(tags).not.toEqual(
      expect.arrayContaining([["l", "21", "content-warning"]])
    );
    expect(tags).toEqual(
      expect.arrayContaining([
        ["content-warning", "age-restricted"],
        ["age-restriction", "18"],
      ])
    );
    expect(parseTags({ ...previousEvent, tags })?.ageRestriction).toBe(18);
  });

  it("clears an existing age restriction on edit", async () => {
    const event = {
      ...previousEvent,
      tags: [
        ["d", "my-listing"],
        ["title", "Reserve"],
        ["summary", "Age restricted"],
        ["price", "50", "USD"],
        ["location", "Online"],
        ["shipping", "N/A", "0", "USD"],
        ["image", "https://example.com/a.jpg"],
        ["t", "Art"],
        ["t", "shopstr"],
        ["content-warning", "age-restricted"],
        ["age-restriction", "18"],
      ],
    };
    renderEdit(event, "my-listing");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Age-restricted listing" })
    );
    submitEdit();
    const cleared = await savedTags();
    expect(cleared.some(([name]) => name === "age-restriction")).toBe(false);
    expect(
      cleared.some(
        ([name, reason]) =>
          name === "content-warning" && reason === "age-restricted"
      )
    ).toBe(false);
  });

  it("writes the same tags as before for a new listing", async () => {
    jest.mocked(PostListing).mockResolvedValue(previousEvent);
    renderWithCheckoutContext(
      <ProductForm showModal handleModalToggle={jest.fn()} />,
      { product: { addNewlyCreatedProductEvent: jest.fn() } }
    );
    toggleAdditionalOptions();
    fireEvent.click(screen.getAllByRole("button", { name: "Upload" })[0]!);
    change("Product name", "Shirt");
    change("Description", "A shirt");
    change("Price", "50");
    change("Location", "Online");
    change("Category", "Art");
    change("Sizes", "SM,MD");
    fireEvent.change(
      within(screen.getByText("SM:").parentElement!).getByRole("spinbutton"),
      { target: { value: "3" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "List Product" }));

    expect(await savedTags()).toEqual([
      ["d", expect.any(String)],
      ["alt", "Product listing: Shirt"],
      ["client", "Shopstr", expect.any(String), "wss://relay.example"],
      ["title", "Shirt"],
      ["summary", "A shirt"],
      ["price", "50", "SAT"],
      ["location", "Online"],
      ["shipping", "N/A", "0", "SAT"],
      ["image", "new.jpg"],
      ["t", "Art"],
      ["t", "shopstr"],
      ["size", "SM", "3"],
      ["size", "MD", "0"],
      ["status", "active"],
    ]);
  });
});

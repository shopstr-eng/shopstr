import { useEffect, useState, useContext, useRef } from "react";
import { v4 as uuidv4 } from "uuid";
import { useRouter } from "next/router";
import { useForm, Controller } from "react-hook-form";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Textarea,
  Input,
  Select,
  SelectItem,
  SelectSection,
  Chip,
  Image,
  Switch,
} from "@heroui/react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  InformationCircleIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { Carousel } from "react-responsive-carousel";
import "react-responsive-carousel/lib/styles/carousel.min.css";
import {
  PREVNEXTBUTTONSTYLES,
  SHOPSTRBUTTONCLASSNAMES,
  CATEGORIES,
  SHIPPING_OPTIONS,
} from "@/utils/STATIC-VARIABLES";
import {
  getStoredRelays,
  PostListing,
  finalizeAndSendNostrEvent,
} from "@/utils/nostr/nostr-helper-functions";
import LocationDropdown from "./utility-components/dropdowns/location-dropdown";
import ConfirmActionModal from "./utility-components/modals/confirm-action-modal";
import { ProductContext, ProfileMapContext } from "../utils/context/context";
import { PRODUCT_KIND } from "@/utils/db/product-deletions";
import { ProductData } from "@/utils/parsers/product-parser-functions";
import { getListingStock } from "@/utils/payments/listing-pricing";
import {
  formatCurrentDateTimeLocalValue,
  formatUnixTimestampAsDateTimeLocalValue,
} from "@/utils/datetime-local";
import { buildSrcSet } from "@/utils/images";
import { FileUploaderButton } from "./utility-components/file-uploader";
import currencySelection from "../public/currencySelection.json";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { ProductFormValues } from "../utils/types/types";
import { useTheme } from "next-themes";
import {
  ageRestrictionTags,
  isAgeRelatedContentWarningTag,
  isContentWarningNamespaceTag,
} from "@/utils/parsers/canonical-product-parser";

// Option names as the form shows them, so prices are looked up and saved under
// the same name.
function getOptionNames(options: unknown): string[] {
  const names = Array.isArray(options)
    ? options
    : typeof options === "string"
      ? options.split(",")
      : [];
  return names.map((name) => name.trim()).filter(Boolean);
}

// Tags the form may leave out. An edit must not bring the old ones back.
const OPTIONAL_FORM_TAGS = [
  "visibility",
  "quantity",
  "size",
  "volume",
  "weight",
  "bulk",
  "condition",
  "status",
  "required",
  // Also fills the form's "Required" field, and is saved as "required".
  "required_customer_info",
  "restrictions",
  "valid_until",
  "pickup_location",
  "age-restriction",
  // Added by PostListing.
  "published_at",
];

// One bulk tier: [units in the bundle, total price for the bundle].
type BulkTier = [number, number];

interface ProductFormProps {
  handleModalToggle: () => void;
  showModal: boolean;
  oldValues?: ProductData;
  handleDelete?: (productId: string) => void;
  onSubmitCallback?: () => void;
}

export default function ProductForm({
  showModal,
  handleModalToggle,
  oldValues,
  handleDelete,
  onSubmitCallback,
}: ProductFormProps) {
  const router = useRouter();
  const { theme } = useTheme();
  const [images, setImages] = useState<string[]>([]);
  const draftId = useRef<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [currentSlide, setCurrentSlide] = useState(0);
  const [pubkey, setPubkey] = useState("");
  const [relayHint, setRelayHint] = useState("");
  const [isEdit, setIsEdit] = useState(false);
  const [isPostingOrUpdatingProduct, setIsPostingOrUpdatingProduct] =
    useState(false);
  const [showOptionalTags, setShowOptionalTags] = useState(false);
  const [isFlashSale, setIsFlashSale] = useState(false);
  const [isHidden, setIsHidden] = useState(oldValues?.visibility === "hidden");
  const [isAgeRestricted, setIsAgeRestricted] = useState(
    Boolean(oldValues?.ageRestriction)
  );
  const [ageThreshold, setAgeThreshold] = useState<"18" | "21">(
    oldValues?.ageRestriction === 21 ? "21" : "18"
  );
  const publishFlashSale = isFlashSale && !isHidden;
  const productEventContext = useContext(ProductContext);
  const profileContext = useContext(ProfileMapContext);
  const {
    signer,
    isLoggedIn,
    pubkey: signerPubKey,
  } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);

  const form = useForm({
    defaultValues: oldValues
      ? {
          "Product Name": oldValues.title,
          Description: oldValues.summary,
          // Listings from other clients may have no valid price or currency.
          Price: String(oldValues.price ?? ""),
          Currency: oldValues.currency || "SAT",
          Location: oldValues.location,
          "Shipping Option": oldValues.shippingType,
          "Shipping Cost": oldValues.shippingCost,
          "Pickup Locations": oldValues.pickupLocations || [""],
          Category: oldValues.categories ? oldValues.categories.join(",") : "",
          Quantity: String(getListingStock(oldValues) ?? ""),
          Sizes: oldValues.sizes ? oldValues.sizes.join(",") : "",
          "Size Quantities": oldValues.sizeQuantities
            ? oldValues.sizeQuantities
            : new Map<string, number>(),
          Volumes: oldValues.volumes ? oldValues.volumes.join(",") : "",
          "Volume Prices": oldValues.volumePrices
            ? oldValues.volumePrices
            : new Map<string, number>(),
          Weights: oldValues.weights ? oldValues.weights.join(",") : "",
          "Weight Prices": oldValues.weightPrices
            ? oldValues.weightPrices
            : new Map<string, number>(),
          "Bulk Pricing Enabled": oldValues.bulkPrices
            ? oldValues.bulkPrices.size > 0
            : false,
          "Bulk Prices": oldValues.bulkPrices
            ? Array.from(oldValues.bulkPrices).sort((a, b) => a[0] - b[0])
            : [],
          Condition: oldValues.condition ? oldValues.condition : "",
          Status: oldValues.status ? oldValues.status : "",
          Required: oldValues.required ? oldValues.required : "",
          Restrictions: oldValues.restrictions ? oldValues.restrictions : "",
          Expiration: oldValues.expiration
            ? formatUnixTimestampAsDateTimeLocalValue(oldValues.expiration)
            : "",
        }
      : {
          Currency: "SAT",
          Quantity: "",
          "Shipping Option": "N/A",
          Status: "active",
          "Pickup Locations": [""],
        },
  });

  const { handleSubmit, control, reset, watch, setError, clearErrors } = form;
  const quantityInput = watch("Quantity").trim();

  useEffect(() => {
    if (typeof window !== "undefined") {
      const relays = getStoredRelays();
      setPubkey(signerPubKey as string);
      setRelayHint(relays[0] as string);
    }
  }, [signerPubKey]);

  useEffect(() => {
    setImages(oldValues?.images || []);
    setIsEdit(oldValues ? true : false);
    if (showModal && !oldValues && signerPubKey) {
      const profile = profileContext.profileData.get(signerPubKey);
      const hasLightning = !!(
        profile?.content?.lud16 || profile?.content?.lnurl
      );
      setIsFlashSale(hasLightning);
    } else {
      setIsFlashSale(false);
    }
  }, [showModal, signerPubKey, profileContext]);

  useEffect(() => {
    if (showModal) setIsHidden(oldValues?.visibility === "hidden");
  }, [showModal, oldValues?.id, oldValues?.visibility]);

  useEffect(() => {
    if (!showModal) return;
    setIsAgeRestricted(Boolean(oldValues?.ageRestriction));
    setAgeThreshold(oldValues?.ageRestriction === 21 ? "21" : "18");
  }, [showModal, oldValues?.id, oldValues?.ageRestriction]);

  const onSubmit = async (data: {
    [x: string]: string | Map<string, number> | string[];
  }) => {
    const enteredQuantity = String(data["Quantity"] ?? "").trim();
    const quantity =
      enteredQuantity === "" ? undefined : Number(enteredQuantity);
    if (
      quantity !== undefined &&
      (!Number.isSafeInteger(quantity) || quantity < 0)
    ) {
      setShowOptionalTags(true);
      setError("Quantity", { message: "Enter a whole number of 0 or more." });
      return;
    }
    if (publishFlashSale && quantity === 0) return;

    // A volume or weight price replaces the main price, so a missing one
    // would sell that option for nothing.
    for (const [optionsField, pricesField, label] of [
      ["Volumes", "Volume Prices", "volume"],
      ["Weights", "Weight Prices", "weight"],
    ] as const) {
      const optionList = getOptionNames(data[optionsField]);
      const prices = data[pricesField] as Map<string, number> | undefined;
      if (optionList.some((option) => !((prices?.get(option) ?? 0) >= 1))) {
        setShowOptionalTags(true);
        setError(pricesField, {
          message: `Set a price of at least 1 for each ${label}.`,
        });
        return;
      }
    }

    if (images.length === 0) {
      setImageError("At least one image is required.");
      return;
    } else {
      setImageError(null);
    }

    setIsPostingOrUpdatingProduct(true);
    // Keep one address across retries, even if the seller changes the title.
    const listingId = oldValues?.d || (draftId.current ??= uuidv4());

    const tags: ProductFormValues = [
      ["d", listingId],
      ["alt", ("Product listing: " + data["Product Name"]) as string],
      ["client", "Shopstr", "31990:" + pubkey + ":" + listingId, relayHint],
      ["title", data["Product Name"] as string],
      ["summary", data["Description"] as string],
      ["price", data["Price"] as string, data["Currency"] as string],
      ["location", data["Location"] as string],
      [
        "shipping",
        data["Shipping Option"] as string,
        data["Shipping Cost"] ? (data["Shipping Cost"] as string) : "0",
        data["Currency"] as string,
      ],
    ];

    if (isHidden) {
      tags.push(["visibility", "hidden"]);
    } else if (oldValues?.visibility === "pre-order") {
      tags.push(["visibility", "pre-order"]);
    }

    if (isAgeRestricted) {
      tags.push(
        ...(ageRestrictionTags(
          ageThreshold === "21" ? 21 : 18
        ) as ProductFormValues)
      );
    }

    images.forEach((image) => {
      tags.push(["image", image]);
    });

    // An edited listing already has "shopstr" among its categories.
    new Set([...(data["Category"] as string).split(","), "shopstr"]).forEach(
      (category) => tags.push(["t", category])
    );

    if (quantity !== undefined) {
      tags.push(["quantity", String(quantity)]);
    }

    if (data["Sizes"]) {
      const sizesArray = Array.isArray(data["Sizes"])
        ? data["Sizes"]
        : (data["Sizes"] as string).split(",").filter(Boolean);
      sizesArray.forEach((size) => {
        const quantity =
          (data["Size Quantities"] as Map<string, number>).get(size) || 0;
        tags.push(["size", size, quantity.toString()]);
      });
    }

    if (data["Volumes"]) {
      getOptionNames(data["Volumes"]).forEach((volume) => {
        const price =
          (data["Volume Prices"] as Map<string, number>).get(volume) || 0;
        tags.push(["volume", volume, price.toString()]);
      });
    }

    if (data["Weights"]) {
      getOptionNames(data["Weights"]).forEach((weight) => {
        const price =
          (data["Weight Prices"] as Map<string, number>).get(weight) || 0;
        tags.push(["weight", weight, price.toString()]);
      });
    }

    if (data["Bulk Pricing Enabled"] && data["Bulk Prices"]) {
      const bulkPrices = data["Bulk Prices"] as unknown as BulkTier[];
      bulkPrices.forEach(([units, price]) => {
        if (units > 0 && price > 0) {
          tags.push(["bulk", units.toString(), price.toString()]);
        }
      });
    }

    if (data["Condition"]) {
      tags.push(["condition", data["Condition"] as string]);
    }

    if (data["Status"]) {
      tags.push(["status", data["Status"] as string]);
    }

    if (data["Required"]) {
      tags.push(["required", data["Required"] as string]);
    }

    if (data["Restrictions"]) {
      tags.push(["restrictions", data["Restrictions"] as string]);
    }

    if (data["Expiration"]) {
      const dateObj = new Date(data["Expiration"] as string);
      if (!isNaN(dateObj.getTime())) {
        const unixTime = Math.floor(dateObj.getTime() / 1000);
        tags.push(["valid_until", unixTime.toString()]);
      }
    }

    // Add pickup locations if they exist and shipping involves pickup
    if (
      data["Pickup Locations"] &&
      Array.isArray(data["Pickup Locations"]) &&
      (data["Shipping Option"] === "Pickup" ||
        data["Shipping Option"] === "Free/Pickup")
    ) {
      (data["Pickup Locations"] as string[])
        .filter((location) => location.trim() !== "")
        .forEach((location) => {
          tags.push(["pickup_location", location.trim()]);
        });
    }

    const isListingRevision =
      oldValues?.rawEvent?.kind === PRODUCT_KIND && !!oldValues.d;
    // Other clients and the MCP server write tags the form does not know, such
    // as a content warning. The new event replaces the old one, so keep them.
    if (isListingRevision && oldValues.rawEvent) {
      const replaced = new Set([
        ...tags.map(([name]) => name),
        ...OPTIONAL_FORM_TAGS,
      ]);
      // These repeat a form field, so they are out of date once it changes.
      const oldExpiration = oldValues.expiration
        ? formatUnixTimestampAsDateTimeLocalValue(oldValues.expiration)
        : "";
      if (quantity !== getListingStock(oldValues)) replaced.add("stock");
      if (data["Location"] !== oldValues.location) replaced.add("g");
      if (data["Expiration"] !== oldExpiration) replaced.add("expiration");
      tags.push(
        ...(oldValues.rawEvent.tags as ProductFormValues).filter((tag) => {
          const [name] = tag;
          // Age-restriction tags are rewritten from the form toggle.
          if (isAgeRelatedContentWarningTag(tag)) return false;
          // Keep unrelated warnings such as weapons even when this save
          // writes a new age-restricted content-warning tag.
          if (isContentWarningNamespaceTag(tag)) return true;
          if (replaced.has(name)) return false;
          return true;
        })
      );
    }

    const newListing = await PostListing(
      tags,
      signer!,
      isLoggedIn!,
      nostr!,
      isListingRevision ? oldValues.createdAt : undefined
    );

    //Handle Flash Sale (Zapsnag) Publication
    if (publishFlashSale) {
      try {
        const finalContent = `${data["Description"]}\n\nPrice: ${
          data["Price"]
        } ${data["Currency"]}\n\n#zapsnag\n${images[0] || ""}`;
        const flashSaleEvent = {
          kind: 1,
          created_at: Math.floor(Date.now() / 1000),
          tags: [
            ["t", "zapsnag"],
            ["t", "shopstr-zapsnag"],
            ["d", "zapsnag"],
          ],
          content: finalContent,
        };

        if (quantity !== undefined) {
          flashSaleEvent.tags.push(["quantity", String(quantity)]);
        }
        const deadline = tags.find(([name]) => name === "valid_until");
        if (deadline) flashSaleEvent.tags.push(deadline);
        if (images[0]) flashSaleEvent.tags.push(["image", images[0]]);
        if (isAgeRestricted) {
          flashSaleEvent.tags.push(
            ...ageRestrictionTags(ageThreshold === "21" ? 21 : 18)
          );
        }
        await finalizeAndSendNostrEvent(signer!, nostr!, flashSaleEvent);
      } catch (e) {
        console.error("Failed to publish flash sale note", e);
      }
    }

    if (oldValues?.id) {
      if (isListingRevision) {
        // The new event replaces the old version at the same address.
        productEventContext.removeDeletedProductEvent(oldValues.id);
      } else {
        handleDelete?.(oldValues.id);
      }
    }

    clear();
    productEventContext.addNewlyCreatedProductEvent(newListing);
    setIsPostingOrUpdatingProduct(false);
    if (onSubmitCallback) {
      onSubmitCallback();
    }
  };

  const clear = () => {
    draftId.current = null;
    handleModalToggle();
    setImages([]);
    reset();
    setCurrentSlide(0);
  };

  const watchShippingOption = watch("Shipping Option");
  const watchCurrency = watch("Currency");

  const deleteImage = (index: number) => () => {
    setImages((prevValues) => {
      const updatedImages = [...prevValues];
      if (index > -1) {
        updatedImages.splice(index, 1);
      }
      const newCurrentSlide = Math.min(currentSlide, updatedImages.length - 1);
      setCurrentSlide(newCurrentSlide >= 0 ? newCurrentSlide : 0);
      return updatedImages;
    });
  };

  const currencyCodes = Object.keys(currencySelection);
  // Listings from other clients may use a currency we don't list. Offer it, so
  // the select shows the currency that gets published.
  if (oldValues?.currency && !currencyCodes.includes(oldValues.currency)) {
    currencyCodes.push(oldValues.currency);
  }
  const currencyOptions = currencyCodes.map((code) => ({ value: code }));

  return (
    <Modal
      backdrop="blur"
      isOpen={showModal}
      onClose={handleModalToggle}
      classNames={{
        body: "py-6",
        backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
        // base: "border-[#292f46] bg-[#19172c] dark:bg-[#19172c] text-[#a8b0d3]",
        header: "border-b-[1px] border-[#292f46]",
        footer: "border-t-[1px] border-[#292f46]",
        closeButton: "hover:bg-black/5 active:bg-white/10",
      }}
      scrollBehavior={"outside"}
      size="2xl"
    >
      <ModalContent>
        <ModalHeader className="text-light-text dark:text-dark-text flex flex-col gap-1">
          Add New Product Listing
        </ModalHeader>
        <form
          onSubmit={(e) => {
            if (e.target !== e.currentTarget) {
              e.preventDefault();
            }
            return handleSubmit(onSubmit as any)(e);
          }}
        >
          <ModalBody>
            <Controller
              name="Product Name"
              control={control}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => {
                const isErrored = error !== undefined;
                const errorMessage: string = error?.message
                  ? error.message
                  : "";
                return (
                  <Input
                    className="text-light-text dark:text-dark-text"
                    variant="bordered"
                    autoFocus
                    fullWidth={true}
                    label="Product name"
                    labelPlacement="inside"
                    isInvalid={isErrored}
                    errorMessage={errorMessage}
                    // controller props
                    onChange={onChange} // send value to hook form
                    onBlur={onBlur} // notify when input is touched/blur
                    value={value}
                  />
                );
              }}
            />
            <Carousel
              showArrows={images.length > 1}
              showStatus={false}
              showIndicators={images.length > 1}
              showThumbs={images.length > 1}
              infiniteLoop
              preventMovementUntilSwipeScrollTolerance
              swipeScrollTolerance={50}
              selectedItem={currentSlide}
              onChange={(index) => setCurrentSlide(index)}
              onClickItem={(index) => {
                setCurrentSlide(index);
                return false;
              }}
              renderArrowPrev={(onClickHandler, hasPrev, label) =>
                hasPrev && (
                  <button
                    type="button"
                    className={`left-4 ${PREVNEXTBUTTONSTYLES}`}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onClickHandler();
                    }}
                    title={label}
                  >
                    <ChevronLeftIcon className="h-6 w-6 text-black dark:text-white" />
                  </button>
                )
              }
              renderArrowNext={(onClickHandler, hasNext, label) =>
                hasNext && (
                  <button
                    type="button"
                    className={`right-4 ${PREVNEXTBUTTONSTYLES}`}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onClickHandler();
                    }}
                    title={label}
                  >
                    <ChevronRightIcon className="h-6 w-6 text-black dark:text-white" />
                  </button>
                )
              }
              renderIndicator={(onClickHandler, isSelected, index, label) => {
                const base =
                  "inline-block w-3 h-3 rounded-full mx-1 cursor-pointer";
                return (
                  <li
                    key={index}
                    className={
                      isSelected
                        ? `${base} bg-blue-500`
                        : `${base} bg-gray-300 hover:bg-gray-500`
                    }
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onClickHandler(e);
                    }}
                    title={`${label} ${index + 1}`}
                    role="button"
                    tabIndex={0}
                    style={{ marginBottom: "10px" }}
                  />
                );
              }}
            >
              {images.length > 0
                ? images.map((image, index) => (
                    <div
                      key={index}
                      className="relative flex h-full w-full items-center justify-center p-4"
                      onClick={(e) => e.preventDefault()}
                    >
                      <div className="absolute top-4 right-4 z-20">
                        {" "}
                        {/* Increased spacing */}
                        <ConfirmActionModal
                          helpText="Are you sure you want to delete this image?"
                          buttonLabel="Delete Image"
                          onConfirm={deleteImage(index)}
                        >
                          <Button
                            type="button"
                            isIconOnly
                            color="danger"
                            aria-label="Trash"
                            radius="full"
                            className="bg-gradient-to-tr from-blue-950 to-red-950 text-white"
                            variant="bordered"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <TrashIcon style={{ padding: 4 }} />
                          </Button>
                        </ConfirmActionModal>
                      </div>
                      <Image
                        alt="Product Image"
                        className="object-cover"
                        width={350}
                        src={image}
                        srcSet={buildSrcSet(image)}
                        onClick={(e) => e.preventDefault()} // Prevent form submission
                      />
                    </div>
                  ))
                : [
                    <div
                      key="placeholder"
                      className="flex h-full w-full items-center justify-center p-4"
                    >
                      <FileUploaderButton
                        isPlaceholder={true}
                        isProductUpload={true}
                        imgCallbackOnUpload={(imgUrl) => {
                          if (imgUrl && imgUrl.length > 0) {
                            setImageError(null);
                            setImages((prevValues) => [...prevValues, imgUrl]);
                          }
                        }}
                      >
                        Upload Images
                      </FileUploaderButton>
                    </div>,
                  ]}
            </Carousel>
            {imageError && <div className="text-red-600">{imageError}</div>}
            <FileUploaderButton
              isProductUpload={true}
              className={SHOPSTRBUTTONCLASSNAMES}
              imgCallbackOnUpload={(imgUrl) => {
                if (imgUrl && imgUrl.length > 0) {
                  setImageError(null);
                  setImages((prevValues) => [...prevValues, imgUrl]);
                }
              }}
            >
              Upload Images
            </FileUploaderButton>
            <Controller
              name="Description"
              control={control}
              rules={{
                required: "A description is required.",
              }}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => {
                const isErrored = error !== undefined;
                const errorMessage: string = error?.message
                  ? error.message
                  : "";
                return (
                  <Textarea
                    className="text-light-text dark:text-dark-text"
                    variant="bordered"
                    fullWidth={true}
                    label="Description"
                    labelPlacement="inside"
                    isInvalid={isErrored}
                    errorMessage={errorMessage}
                    // controller props
                    onChange={onChange} // send value to hook form
                    onBlur={onBlur} // notify when input is touched/blur
                    value={value}
                  />
                );
              }}
            />

            <Controller
              name="Price"
              control={control}
              rules={{
                required: "A price is required.",
                min: { value: 1, message: "Price must be at least 1" },
              }}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => {
                const isErrored = error !== undefined;
                const errorMessage: string = error?.message
                  ? error.message
                  : "";
                return (
                  <Input
                    className="text-light-text dark:text-dark-text"
                    type="number"
                    variant="flat"
                    label="Price"
                    labelPlacement="inside"
                    isInvalid={isErrored}
                    errorMessage={errorMessage}
                    // controller props
                    onChange={onChange} // send value to hook form
                    onBlur={onBlur} // notify when input is touched/blur
                    value={value}
                    endContent={
                      <Controller
                        control={control}
                        name="Currency"
                        rules={{
                          required: "Please specify a currency.",
                        }}
                        render={({ field: { onChange, onBlur, value } }) => {
                          return (
                            <div className="flex items-center">
                              <select
                                className="text-small text-default-400 border-0 bg-transparent outline-none"
                                key={"currency"}
                                id="currency"
                                name="currency"
                                onChange={onChange} // send value to hook form
                                onBlur={onBlur} // notify when input is touched/blur
                                value={value}
                              >
                                {currencyOptions.map((currency) => (
                                  <option
                                    key={currency.value}
                                    value={currency.value}
                                  >
                                    {currency.value}
                                  </option>
                                ))}
                              </select>
                            </div>
                          );
                        }}
                      />
                    }
                  />
                );
              }}
            />

            <div className="mx-4 my-2 flex items-center justify-center text-center">
              <InformationCircleIcon className="text-light-text dark:text-dark-text h-6 w-6" />
              <p className="text-light-text dark:text-dark-text ml-2 text-xs">
                Your donation rate on sales is set to{" "}
                {profileContext.profileData.get(pubkey)?.content
                  ?.shopstr_donation ?? 2.1}
                %. You can modify this in your{" "}
                <span
                  className="cursor-pointer underline hover:text-purple-500 dark:hover:text-yellow-500"
                  onClick={() => router.push("/settings/user-profile")}
                >
                  profile settings
                </span>
                .
              </p>
            </div>

            <Controller
              name="Location"
              control={control}
              rules={{
                required: "Please specify a location.",
              }}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => {
                const isErrored = error !== undefined;
                const errorMessage: string = error?.message
                  ? error.message
                  : "";
                return (
                  <LocationDropdown
                    variant="bordered"
                    aria-label="Select Location"
                    label="Location"
                    labelPlacement="inside"
                    isInvalid={isErrored}
                    errorMessage={errorMessage}
                    // controller props
                    onChange={onChange} // send value to hook form
                    onBlur={onBlur} // notify when input is touched/blur
                    value={value}
                  />
                );
              }}
            />

            <Controller
              name="Shipping Option"
              control={control}
              rules={{
                required: "Please specify a shipping option.",
              }}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => {
                const isErrored = error !== undefined;
                const errorMessage: string = error?.message
                  ? error.message
                  : "";
                return (
                  <Select
                    className="text-light-text dark:text-dark-text"
                    variant="bordered"
                    aria-label="Shipping Option"
                    label="Shipping option"
                    labelPlacement="inside"
                    isInvalid={isErrored}
                    errorMessage={errorMessage}
                    disallowEmptySelection={true}
                    // controller props
                    onChange={onChange} // send value to hook form
                    onBlur={onBlur} // notify when input is touched/blur
                    selectedKeys={[value as string]}
                  >
                    <SelectSection className="text-light-text dark:text-dark-text">
                      {SHIPPING_OPTIONS.map((option) => (
                        <SelectItem key={option}>{option}</SelectItem>
                      ))}
                    </SelectSection>
                  </Select>
                );
              }}
            />

            {watchShippingOption === "Added Cost" && (
              <Controller
                name="Shipping Cost"
                control={control}
                rules={{
                  required: "A Shipping Cost is required.",
                  min: {
                    value: 0,
                    message: "Shipping Cost must be greater than 0",
                  },
                }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => {
                  const isErrored = error !== undefined;
                  const errorMessage: string = error?.message
                    ? error.message
                    : "";
                  return (
                    <Input
                      type="number"
                      autoFocus
                      variant="flat"
                      placeholder="Shipping Cost"
                      isInvalid={isErrored}
                      errorMessage={errorMessage}
                      // controller props
                      onChange={onChange} // send value to hook form
                      onBlur={onBlur} // notify when input is touched/blur
                      value={value?.toString()}
                      endContent={
                        <div className="flex items-center">
                          <select
                            className="text-small text-default-400 border-0 bg-transparent outline-none"
                            key={"currency"}
                            id="currency"
                            name="currency"
                            value={watchCurrency}
                            disabled={true}
                          >
                            {currencyOptions.map((currency) => (
                              <option
                                key={currency.value}
                                value={currency.value}
                              >
                                {currency.value}
                              </option>
                            ))}
                          </select>
                        </div>
                      }
                    />
                  );
                }}
              />
            )}

            {(watchShippingOption === "Pickup" ||
              watchShippingOption === "Free/Pickup") && (
              <div className="space-y-4">
                <h3 className="text-light-text dark:text-dark-text text-lg font-semibold">
                  Pickup Locations
                </h3>
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  Add one or more pickup locations where customers can collect
                  their orders (if applicable).
                </p>

                <Controller
                  name="Pickup Locations"
                  control={control}
                  defaultValue={[""]}
                  render={({ field: { onChange, value = [""] } }) => (
                    <div className="space-y-3">
                      {value.map((location: string, index: number) => (
                        <div key={index} className="flex items-center gap-2">
                          <Input
                            className="text-light-text dark:text-dark-text flex-1"
                            variant="bordered"
                            placeholder={`Pickup location ${
                              index + 1
                            } (e.g., 123 Main St, City, State)`}
                            value={location}
                            onChange={(e) => {
                              const newLocations = [...value];
                              newLocations[index] = e.target.value;
                              onChange(newLocations);
                            }}
                            label={`Pickup Location ${index + 1}`}
                            labelPlacement="inside"
                          />
                          {value.length > 1 && (
                            <Button
                              isIconOnly
                              color="danger"
                              variant="light"
                              onClick={() => {
                                const newLocations = value.filter(
                                  (_: string, i: number) => i !== index
                                );
                                onChange(newLocations);
                              }}
                            >
                              <TrashIcon className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      ))}

                      {theme === "dark" ? (
                        <Button
                          variant="bordered"
                          color="warning"
                          className="w-full"
                          onClick={() => {
                            const newLocations = [...value, ""];
                            onChange(newLocations);
                          }}
                        >
                          Add Another Pickup Location
                        </Button>
                      ) : (
                        <Button
                          variant="bordered"
                          color="secondary"
                          className="w-full"
                          onClick={() => {
                            const newLocations = [...value, ""];
                            onChange(newLocations);
                          }}
                        >
                          Add Another Pickup Location
                        </Button>
                      )}
                    </div>
                  )}
                />
              </div>
            )}
            <Controller
              name="Category"
              control={control}
              rules={{
                required: "A category is required.",
              }}
              render={({
                field: { onChange, onBlur, value },
                fieldState: { error },
              }) => {
                const isErrored = error !== undefined;
                const errorMessage: string = error?.message
                  ? error.message
                  : "";
                return (
                  <Select
                    variant="bordered"
                    isMultiline={true}
                    aria-label="Category"
                    label="Categories"
                    labelPlacement="inside"
                    selectionMode="multiple"
                    isInvalid={isErrored}
                    errorMessage={errorMessage}
                    // controller props
                    onChange={onChange} // send value to hook form
                    onBlur={onBlur} // notify when input is touched/blur
                    value={value}
                    defaultSelectedKeys={value ? value.split(",") : ""}
                    classNames={{
                      base: "mt-4",
                      trigger: "min-h-unit-12 py-2",
                    }}
                    renderValue={(items) => {
                      return (
                        <div className="flex flex-wrap gap-2">
                          {items.map((item) => (
                            <Chip key={item.key}>
                              {item.key
                                ? (item.key as string)
                                : "unknown category"}
                            </Chip>
                          ))}
                        </div>
                      );
                    }}
                  >
                    <SelectSection className="text-light-text dark:text-dark-text">
                      {CATEGORIES.map((category) => (
                        <SelectItem key={category}>{category}</SelectItem>
                      ))}
                    </SelectSection>
                  </Select>
                );
              }}
            />

            <Controller
              name="Bulk Pricing Enabled"
              control={control}
              render={({ field: { onChange, value } }) => (
                <div className="mt-4 flex items-center justify-between rounded-lg border border-gray-200 p-3 dark:border-gray-700">
                  <div className="flex flex-col">
                    <span className="text-light-text dark:text-dark-text text-sm font-semibold">
                      Bulk/Bundle Pricing
                    </span>
                    <span className="text-tiny text-gray-500">
                      Offer discounted pricing for multiple units
                    </span>
                  </div>
                  <Switch
                    isSelected={!!value}
                    onValueChange={onChange}
                    classNames={{
                      wrapper:
                        "group-data-[selected=true]:bg-shopstr-purple dark:group-data-[selected=true]:bg-shopstr-yellow",
                    }}
                  />
                </div>
              )}
            />

            <Controller
              name="Bulk Prices"
              control={control}
              rules={{
                validate: (tiers: BulkTier[] = []) => {
                  if (!watch("Bulk Pricing Enabled")) return true;
                  const units = tiers
                    .filter(([tierUnits, price]) => tierUnits > 0 && price > 0)
                    .map(([tierUnits]) => tierUnits);
                  return (
                    new Set(units).size === units.length ||
                    "Each bulk tier needs a different number of units."
                  );
                },
              }}
              render={({
                field: { onChange, value = [] },
                fieldState: { error },
              }) => {
                const bulkEnabled = watch("Bulk Pricing Enabled");
                if (!bulkEnabled) return <></>;

                // Tiers stay a list in the order they were added, so editing
                // the units never merges two tiers or moves a row while the
                // seller is typing in it.
                const tiers = value as BulkTier[];

                const handleAddTier = () => onChange([...tiers, [0, 0]]);

                const handleRemoveTier = (index: number) =>
                  onChange(tiers.filter((_, i) => i !== index));

                const updateTier = (index: number, tier: BulkTier) =>
                  onChange(tiers.map((t, i) => (i === index ? tier : t)));

                return (
                  <div className="mt-2 space-y-3">
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      Set prices for different unit quantities. These prices
                      override the single-unit price.
                    </p>
                    {tiers.map(([units, price]: BulkTier, index: number) => (
                      <div key={index} className="flex items-center gap-2">
                        <Input
                          type="number"
                          min="1"
                          label="Units"
                          labelPlacement="inside"
                          value={units > 0 ? units.toString() : ""}
                          onChange={(e) =>
                            updateTier(index, [
                              parseInt(e.target.value) || 0,
                              price,
                            ])
                          }
                          className="w-24"
                        />
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          label="Total Price"
                          labelPlacement="inside"
                          value={price > 0 ? price.toString() : ""}
                          onChange={(e) =>
                            updateTier(index, [
                              units,
                              parseFloat(e.target.value) || 0,
                            ])
                          }
                          className="flex-1"
                          endContent={
                            <span className="text-small text-default-400">
                              {watchCurrency}
                            </span>
                          }
                        />
                        <Button
                          isIconOnly
                          color="danger"
                          variant="light"
                          onClick={() => handleRemoveTier(index)}
                        >
                          <TrashIcon className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                    {theme === "dark" ? (
                      <Button
                        variant="bordered"
                        color="warning"
                        className="w-full"
                        onClick={handleAddTier}
                      >
                        Add Bulk Tier
                      </Button>
                    ) : (
                      <Button
                        variant="bordered"
                        color="secondary"
                        className="w-full"
                        onClick={handleAddTier}
                      >
                        Add Bulk Tier
                      </Button>
                    )}
                    {error?.message && (
                      <p role="alert" className="text-danger text-sm">
                        {error.message}
                      </p>
                    )}
                    {tiers.length > 0 && (
                      <div className="text-light-text dark:text-dark-text w-full text-xs opacity-75">
                        Note: Bulk prices override the single-unit price when a
                        buyer selects a bundle option.
                      </div>
                    )}
                  </div>
                );
              }}
            />

            <div className="mt-4 flex flex-col gap-3 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-light-text dark:text-dark-text text-sm font-semibold">
                    Age-restricted listing
                  </span>
                  <span className="text-tiny text-gray-500">
                    Blur images and ask buyers to confirm they are 18+ or 21+.
                  </span>
                </div>
                <Switch
                  aria-label="Age-restricted listing"
                  isSelected={isAgeRestricted}
                  onValueChange={setIsAgeRestricted}
                />
              </div>
              {isAgeRestricted && (
                <Select
                  aria-label="Age restriction threshold"
                  label="Minimum age"
                  selectedKeys={[ageThreshold]}
                  disallowEmptySelection={true}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "18" || value === "21") {
                      setAgeThreshold(value);
                    }
                  }}
                >
                  <SelectItem key="18">18+</SelectItem>
                  <SelectItem key="21">21+</SelectItem>
                </Select>
              )}
            </div>

            <div className="mt-4 flex items-center justify-between rounded-lg border border-gray-200 p-3 dark:border-gray-700">
              <div className="flex flex-col">
                <span className="text-light-text dark:text-dark-text text-sm font-semibold">
                  Hide listing
                </span>
                <span className="text-tiny text-gray-500">
                  People with a direct link can still open it.
                </span>
              </div>
              <Switch
                aria-label="Hide listing"
                isSelected={isHidden}
                onValueChange={(hidden) => {
                  setIsHidden(hidden);
                  if (hidden) setIsFlashSale(false);
                }}
              />
            </div>

            {/* --- Flash Sale Toggle --- */}
            <div className="mt-4 flex items-center justify-between rounded-lg border border-gray-200 p-3 dark:border-gray-700">
              <div className="flex flex-col">
                <span className="text-light-text dark:text-dark-text text-sm font-semibold">
                  Post as Flash Sale
                </span>
                <span className="text-tiny text-gray-500">
                  Also broadcast to Global Feed (Nostr)
                </span>
              </div>
              <Switch
                aria-label="Post as Flash Sale"
                isSelected={publishFlashSale}
                isDisabled={isHidden}
                onValueChange={setIsFlashSale}
                classNames={{
                  wrapper:
                    "group-data-[selected=true]:bg-shopstr-purple dark:group-data-[selected=true]:bg-shopstr-yellow",
                }}
              />
            </div>
            {publishFlashSale &&
              quantityInput !== "" &&
              Number(quantityInput) === 0 && (
                <p role="alert" className="text-danger mt-2 text-sm">
                  Turn off Flash Sale to save a listing with zero stock.
                </p>
              )}

            <div className="w-full max-w-xs">
              <Button
                className="text-shopstr-purple-light dark:text-shopstr-yellow-light mt-4 mb-2 w-full justify-start rounded-md pl-2"
                variant="light"
                onClick={() => setShowOptionalTags(!showOptionalTags)}
              >
                <div className="flex items-center py-2">
                  <span>Additional options</span>
                  <span className="ml-2">{showOptionalTags ? "↑" : "↓"}</span>
                </div>
              </Button>
            </div>

            {showOptionalTags && (
              <>
                <Controller
                  name="Quantity"
                  control={control}
                  render={({
                    field: { onChange, value },
                    fieldState: { error },
                  }) => {
                    const isErrored = error !== undefined;
                    const errorMessage = error?.message || "";
                    return (
                      <div className="flex flex-col">
                        <Input
                          variant="flat"
                          autoFocus
                          type="number"
                          min="0"
                          step="1"
                          aria-label="Quantity"
                          label="Quantity"
                          labelPlacement="inside"
                          value={value}
                          onChange={(e) => {
                            onChange(e.target.value);
                            clearErrors("Quantity");
                          }}
                          className="w-20"
                          isInvalid={isErrored}
                          errorMessage={errorMessage}
                        />
                      </div>
                    );
                  }}
                />

                <Controller
                  name="Sizes"
                  control={control}
                  render={({
                    field: { onChange, onBlur, value },
                    fieldState: { error },
                  }) => {
                    const isErrored = error !== undefined;
                    const errorMessage = error?.message || "";

                    const selectedSizes = Array.isArray(value)
                      ? value
                      : typeof value === "string"
                        ? value.split(",").filter(Boolean)
                        : [];

                    const handleSizeChange = (newValue: string | string[]) => {
                      const newSizes = Array.isArray(newValue)
                        ? newValue
                        : newValue.split(",").filter(Boolean);
                      onChange(newSizes);
                    };

                    return (
                      <Select
                        variant="bordered"
                        isMultiline={true}
                        autoFocus
                        aria-label="Sizes"
                        label="Sizes"
                        labelPlacement="inside"
                        selectionMode="multiple"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        onChange={(e) => handleSizeChange(e.target.value)}
                        onBlur={onBlur}
                        value={selectedSizes}
                        defaultSelectedKeys={new Set(selectedSizes)}
                        classNames={{
                          base: "mt-4",
                          trigger: "min-h-unit-12 py-2",
                        }}
                      >
                        <SelectSection className="text-light-text dark:text-dark-text">
                          <SelectItem key="XS">XS</SelectItem>
                          <SelectItem key="SM">SM</SelectItem>
                          <SelectItem key="MD">MD</SelectItem>
                          <SelectItem key="LG">LG</SelectItem>
                          <SelectItem key="XL">XL</SelectItem>
                          <SelectItem key="XXL">XXL</SelectItem>
                        </SelectSection>
                      </Select>
                    );
                  }}
                />

                <Controller
                  name="Volumes"
                  control={control}
                  render={({
                    field: { onChange, onBlur, value },
                    fieldState: { error },
                  }) => {
                    const isErrored = error !== undefined;
                    const errorMessage = error?.message || "";

                    const selectedVolumes = Array.isArray(value)
                      ? value
                      : typeof value === "string"
                        ? value.split(",").filter(Boolean)
                        : [];

                    const handleVolumeChange = (
                      newValue: string | string[]
                    ) => {
                      const newVolumes = Array.isArray(newValue)
                        ? newValue
                        : newValue.split(",").filter(Boolean);
                      onChange(newVolumes);
                      clearErrors("Volume Prices");
                    };

                    return (
                      <Select
                        variant="bordered"
                        isMultiline={true}
                        autoFocus
                        aria-label="Volumes"
                        label="Volumes"
                        labelPlacement="inside"
                        selectionMode="multiple"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        onChange={(e) => handleVolumeChange(e.target.value)}
                        onBlur={onBlur}
                        value={selectedVolumes}
                        defaultSelectedKeys={new Set(selectedVolumes)}
                        classNames={{
                          base: "mt-4",
                          trigger: "min-h-unit-12 py-2",
                        }}
                      >
                        <SelectSection className="text-light-text dark:text-dark-text">
                          <SelectItem key="Half-pint">Half-pint</SelectItem>
                          <SelectItem key="Pint">Pint</SelectItem>
                          <SelectItem key="Quart">Quart</SelectItem>
                          <SelectItem key="Half-gallon">Half-gallon</SelectItem>
                          <SelectItem key="Gallon">Gallon</SelectItem>
                        </SelectSection>
                      </Select>
                    );
                  }}
                />

                <Controller
                  name="Volume Prices"
                  control={control}
                  render={({
                    field: { onChange, value = new Map<string, number>() },
                    fieldState: { error },
                  }) => {
                    const handlePriceChange = (
                      volume: string,
                      price: number
                    ) => {
                      const newPrices = new Map(value);
                      newPrices.set(volume, price);
                      onChange(newPrices);
                      clearErrors("Volume Prices");
                    };

                    const volumeArray = getOptionNames(watch("Volumes"));

                    return (
                      <div className="mt-4 flex flex-wrap gap-4">
                        {volumeArray.map((volume: string) => (
                          <div key={volume} className="flex items-center">
                            <span className="text-light-text dark:text-dark-text mr-2">
                              {volume}:
                            </span>
                            <Input
                              type="number"
                              step="0.01"
                              min="0"
                              aria-label={`${volume} price`}
                              value={(value.get(volume) || 0).toString()}
                              onChange={(e) =>
                                handlePriceChange(
                                  volume,
                                  parseFloat(e.target.value) || 0
                                )
                              }
                              className="w-32"
                              endContent={
                                <div className="flex items-center">
                                  <span className="text-small text-default-400">
                                    {watchCurrency}
                                  </span>
                                </div>
                              }
                            />
                          </div>
                        ))}
                        {error?.message && (
                          <p
                            role="alert"
                            className="text-danger w-full text-sm"
                          >
                            {error.message}
                          </p>
                        )}
                        {volumeArray.length > 0 && (
                          <div className="text-light-text dark:text-dark-text w-full text-xs opacity-75">
                            Note: Volume prices will override the main product
                            price when selected.
                          </div>
                        )}
                      </div>
                    );
                  }}
                />

                <Controller
                  name="Weights"
                  control={control}
                  render={({
                    field: { onChange, onBlur, value },
                    fieldState: { error },
                  }) => {
                    const isErrored = error !== undefined;
                    const errorMessage = error?.message || "";

                    const selectedWeights = Array.isArray(value)
                      ? value
                      : typeof value === "string"
                        ? value.split(",").filter(Boolean)
                        : [];

                    const handleWeightChange = (
                      newValue: string | string[]
                    ) => {
                      const newWeights = Array.isArray(newValue)
                        ? newValue
                        : newValue.split(",").filter(Boolean);
                      onChange(newWeights);
                      clearErrors("Weight Prices");
                    };

                    return (
                      <Select
                        variant="bordered"
                        isMultiline={true}
                        autoFocus
                        aria-label="Weights"
                        label="Weights"
                        labelPlacement="inside"
                        selectionMode="multiple"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        onChange={(e) => handleWeightChange(e.target.value)}
                        onBlur={onBlur}
                        value={selectedWeights}
                        defaultSelectedKeys={new Set(selectedWeights)}
                        classNames={{
                          base: "mt-4",
                          trigger: "min-h-unit-12 py-2",
                        }}
                      >
                        <SelectSection className="text-light-text dark:text-dark-text">
                          <SelectItem key="1 oz">1 oz</SelectItem>
                          <SelectItem key="2 oz">2 oz</SelectItem>
                          <SelectItem key="4 oz">4 oz</SelectItem>
                          <SelectItem key="8 oz">8 oz</SelectItem>
                          <SelectItem key="12 oz">12 oz</SelectItem>
                          <SelectItem key="1 lb">1 lb</SelectItem>
                          <SelectItem key="2 lb">2 lb</SelectItem>
                          <SelectItem key="5 lb">5 lb</SelectItem>
                          <SelectItem key="10 lb">10 lb</SelectItem>
                          <SelectItem key="25 lb">25 lb</SelectItem>
                        </SelectSection>
                      </Select>
                    );
                  }}
                />

                <Controller
                  name="Weight Prices"
                  control={control}
                  render={({
                    field: { onChange, value = new Map<string, number>() },
                    fieldState: { error },
                  }) => {
                    const handlePriceChange = (
                      weight: string,
                      price: number
                    ) => {
                      const newPrices = new Map(value);
                      newPrices.set(weight, price);
                      onChange(newPrices);
                      clearErrors("Weight Prices");
                    };

                    const weightArray = getOptionNames(watch("Weights"));

                    return (
                      <div className="mt-4 flex flex-wrap gap-4">
                        {weightArray.map((weight: string) => (
                          <div key={weight} className="flex items-center">
                            <span className="text-light-text dark:text-dark-text mr-2">
                              {weight}:
                            </span>
                            <Input
                              type="number"
                              step="0.01"
                              min="0"
                              aria-label={`${weight} price`}
                              value={(value.get(weight) || 0).toString()}
                              onChange={(e) =>
                                handlePriceChange(
                                  weight,
                                  parseFloat(e.target.value) || 0
                                )
                              }
                              className="w-32"
                              endContent={
                                <div className="flex items-center">
                                  <span className="text-small text-default-400">
                                    {watchCurrency}
                                  </span>
                                </div>
                              }
                            />
                          </div>
                        ))}
                        {error?.message && (
                          <p
                            role="alert"
                            className="text-danger w-full text-sm"
                          >
                            {error.message}
                          </p>
                        )}
                        {weightArray.length > 0 && (
                          <div className="text-light-text dark:text-dark-text w-full text-xs opacity-75">
                            Note: Weight prices will override the main product
                            price when selected.
                          </div>
                        )}
                      </div>
                    );
                  }}
                />

                <Controller
                  name="Size Quantities"
                  control={control}
                  render={({
                    field: { onChange, value = new Map<string, number>() },
                  }) => {
                    const handleQuantityChange = (
                      size: string,
                      quantity: number
                    ) => {
                      const newQuantities = new Map(value);
                      newQuantities.set(size, quantity);
                      onChange(newQuantities);
                    };

                    const sizes = watch("Sizes");
                    const sizeArray = Array.isArray(sizes)
                      ? sizes
                      : sizes?.split(",").filter(Boolean) || [];

                    return (
                      <div className="mt-4 flex flex-wrap gap-4">
                        {sizeArray.map((size: string) => (
                          <div key={size} className="flex items-center">
                            <span className="text-light-text dark:text-dark-text mr-2">
                              {size}:
                            </span>
                            <Input
                              type="number"
                              min="0"
                              value={(value.get(size) || 0).toString()}
                              onChange={(e) =>
                                handleQuantityChange(
                                  size,
                                  parseInt(e.target.value) || 0
                                )
                              }
                              className="w-20"
                            />
                          </div>
                        ))}
                      </div>
                    );
                  }}
                />

                <Controller
                  name="Condition"
                  control={control}
                  render={({
                    field: { onChange, onBlur, value },
                    fieldState: { error },
                  }) => {
                    const isErrored = error !== undefined;
                    const errorMessage: string = error?.message
                      ? error.message
                      : "";
                    return (
                      <Select
                        className="text-light-text dark:text-dark-text"
                        autoFocus
                        variant="bordered"
                        aria-label="Condition"
                        label="Condition"
                        labelPlacement="inside"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        disallowEmptySelection={true}
                        // controller props
                        onChange={onChange} // send value to hook form
                        onBlur={onBlur} // notify when input is touched/blur
                        selectedKeys={[value as string]}
                      >
                        <SelectSection className="text-light-text dark:text-dark-text">
                          <SelectItem key="New">New</SelectItem>
                          <SelectItem key="Renewed">Renewed</SelectItem>
                          <SelectItem key="Used - Like New">
                            Used - Like New
                          </SelectItem>
                          <SelectItem key="Used - Very Good">
                            Used - Very Good
                          </SelectItem>
                          <SelectItem key="Used - Good">Used - Good</SelectItem>
                          <SelectItem key="Used - Acceptable">
                            Used - Acceptable
                          </SelectItem>
                        </SelectSection>
                      </Select>
                    );
                  }}
                />

                <Controller
                  name="Status"
                  control={control}
                  render={({
                    field: { onChange, onBlur, value },
                    fieldState: { error },
                  }) => {
                    const isErrored = error !== undefined;
                    const errorMessage: string = error?.message
                      ? error.message
                      : "";
                    return (
                      <Select
                        className="text-light-text dark:text-dark-text"
                        autoFocus
                        variant="bordered"
                        aria-label="Status"
                        label="Status"
                        labelPlacement="inside"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        disallowEmptySelection={true}
                        // controller props
                        onChange={onChange} // send value to hook form
                        onBlur={onBlur} // notify when input is touched/blur
                        selectedKeys={[value as string]}
                      >
                        <SelectSection className="text-light-text dark:text-dark-text">
                          <SelectItem key="active">Active</SelectItem>
                          <SelectItem key="sold">Sold</SelectItem>
                        </SelectSection>
                      </Select>
                    );
                  }}
                />

                <Controller
                  name="Required"
                  control={control}
                  render={({
                    field: { onChange, onBlur, value },
                    fieldState: { error },
                  }) => {
                    const isErrored = error !== undefined;
                    const errorMessage: string = error?.message
                      ? error.message
                      : "";
                    return (
                      <Input
                        className="text-light-text dark:text-dark-text"
                        autoFocus
                        variant="bordered"
                        placeholder="Email, phone number, etc."
                        fullWidth={true}
                        label="Required Customer Information"
                        labelPlacement="inside"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        // controller props
                        onChange={onChange} // send value to hook form
                        onBlur={onBlur} // notify when input is touched/blur
                        value={value}
                      />
                    );
                  }}
                />

                <Controller
                  name="Restrictions"
                  control={control}
                  render={({
                    field: { onChange, onBlur, value },
                    fieldState: { error },
                  }) => {
                    const isErrored = error !== undefined;
                    const errorMessage: string = error?.message
                      ? error.message
                      : "";
                    return (
                      <Input
                        className="text-light-text dark:text-dark-text"
                        autoFocus
                        variant="bordered"
                        placeholder="US shipping only, signature required, no P.O. box delivery, etc."
                        fullWidth={true}
                        label="Restrictions"
                        labelPlacement="inside"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        // controller props
                        onChange={onChange} // send value to hook form
                        onBlur={onBlur} // notify when input is touched/blur
                        value={value}
                      />
                    );
                  }}
                />
              </>
            )}

            {showOptionalTags && (
              <Controller
                name="Expiration"
                control={control}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => {
                  const isErrored = error !== undefined;
                  const errorMessage = error?.message || "";
                  return (
                    <div className="mt-4">
                      <Input
                        type="datetime-local"
                        min={formatCurrentDateTimeLocalValue()}
                        variant="bordered"
                        label="Valid Until (Optional)"
                        labelPlacement="inside"
                        placeholder="Select a date to mark listing as stale"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        onChange={onChange}
                        onBlur={onBlur}
                        value={value as string}
                        className="text-light-text dark:text-dark-text"
                      />
                      <p className="text-tiny mt-1 text-gray-500">
                        Listing will remain visible but marked as
                        &quot;Outdated&quot; after this date. Leave empty if
                        product has no expiration. Buyers won&apos;t be able to
                        purchase after expiration.
                      </p>
                    </div>
                  );
                }}
              />
            )}

            <div className="mx-4 my-2 flex items-center justify-center text-center">
              <InformationCircleIcon className="text-light-text dark:text-dark-text h-6 w-6" />
              <p className="text-light-text dark:text-dark-text ml-2 text-xs">
                Your payment preference is set to{" "}
                {profileContext.profileData.get(pubkey)?.content
                  ?.payment_preference === "lightning"
                  ? "Lightning"
                  : "Cashu"}
                . You can modify this in your{" "}
                <span
                  className="cursor-pointer underline hover:text-purple-500 dark:hover:text-yellow-500"
                  onClick={() => router.push("/settings/user-profile")}
                >
                  profile settings
                </span>
                .
              </p>
            </div>
          </ModalBody>

          <ModalFooter>
            <ConfirmActionModal
              helpText={
                "Are you sure you want to clear this form? You will lose all current progress."
              }
              buttonLabel={"Clear Form"}
              onConfirm={clear}
            >
              <Button color="danger" variant="light">
                Clear
              </Button>
            </ConfirmActionModal>

            <Button
              className={SHOPSTRBUTTONCLASSNAMES}
              type="submit"
              onClick={(e) => {
                if (signer && isLoggedIn) {
                  e.preventDefault();
                  handleSubmit(onSubmit as any)();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault(); // Prevent default to avoid submitting the form again
                  handleSubmit(onSubmit as any)(); // Programmatic submit
                }
              }}
              isDisabled={isPostingOrUpdatingProduct}
              isLoading={isPostingOrUpdatingProduct}
            >
              {isEdit ? "Edit Product" : "List Product"}
            </Button>
          </ModalFooter>
        </form>
      </ModalContent>
    </Modal>
  );
}

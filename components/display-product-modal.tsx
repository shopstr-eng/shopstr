import { useContext, useState } from "react";
import {
  PencilSquareIcon,
  ShareIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Chip,
  Divider,
} from "@heroui/react";
import ProductForm from "./product-form";
import ImageCarousel from "./utility-components/image-carousel";
import CompactCategories from "./utility-components/compact-categories";
import { locationAvatar } from "./utility-components/dropdowns/location-dropdown";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import ConfirmActionModal from "./utility-components/modals/confirm-action-modal";
import { ProfileWithDropdown } from "./utility-components/profile/profile-dropdown";
import SuccessModal from "./utility-components/success-modal";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import parseTags, {
  ProductData,
} from "@/utils/parsers/product-parser-functions";
import { ProductContext } from "@/utils/context/context";
import { getListingSlug } from "@/utils/url-slugs";
import { useCopyToClipboard } from "@/utils/hooks/useCopyToClipboard";
import { NostrEvent } from "@/utils/types/types";
import { formatTimestampParts } from "@/utils/date-display";
import { getListingStock } from "@/utils/payments/listing-pricing";

interface ProductModalProps {
  productData: ProductData;
  handleModalToggle: () => void;
  showModal: boolean;
  handleDelete: (productId: string) => void;
}

export default function DisplayProductModal({
  productData,
  showModal,
  handleModalToggle,
  handleDelete,
}: ProductModalProps) {
  const { pubkey: userPubkey, isLoggedIn } = useContext(SignerContext);
  const productEventContext = useContext(ProductContext);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [showProductForm, setShowProductForm] = useState(false);

  const [showSuccessModal, setShowSuccessModal] = useState(false);

  const { copy } = useCopyToClipboard();

  const [createdDate, createdTime] = formatTimestampParts(
    productData.createdAt
  );

  const isExpired = productData.expiration
    ? Date.now() / 1000 > productData.expiration
    : false;

  const handleShare = async () => {
    const allParsed = productEventContext.productEvents
      .filter((e: NostrEvent) => e.kind !== 1)
      .map((e: NostrEvent) => parseTags(e))
      .filter((p: ProductData | undefined): p is ProductData => !!p);

    const slug = getListingSlug(productData, allParsed);
    const listingPath = slug || productData.id;
    const shareData = {
      title: productData.title,
      url: `${window.location.origin}/listing/${listingPath}`,
    };
    if (navigator.share) {
      await navigator.share(shareData);
    } else {
      const didCopy = await copy(shareData.url);
      if (didCopy) {
        setShowSuccessModal(true);
      }
    }
  };

  const handleEditToggle = () => {
    setShowProductForm(!showProductForm);
  };

  const beginDeleteListingProcess = () => {
    if (!isLoggedIn) return;
    finalizeDeleteListingProcess();
  };
  const finalizeDeleteListingProcess = () => {
    // only used for when signInMethod === "nsec"
    setDeleteLoading(true);
    handleModalToggle(); // closes product detail modal
    handleDelete(productData.id); // delete listing
    setDeleteLoading(false);
  };

  const listingStock = getListingStock(productData);

  if (!showModal) return null; // needed to prevent TreeWalker error upon redirect while modal open

  return (
    <>
      <Modal
        backdrop="blur"
        isOpen={showModal}
        onClose={handleModalToggle}
        // className="bg-light-fg dark:bg-dark-fg text-black dark:text-white"
        classNames={{
          body: "py-6",
          backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
          header: "border-b-[1px] border-[#292f46]",
          footer: "border-t-[1px] border-[#292f46]",
          closeButton: "hover:bg-black/5 active:bg-white/10",
        }}
        isDismissable={false}
        scrollBehavior={"outside"}
        size="2xl"
      >
        <ModalContent>
          <ModalHeader className="text-light-text dark:text-dark-text flex flex-col">
            <div className="flex items-center justify-between">
              <h2 className="text-light-text dark:text-dark-text text-2xl font-bold">
                {productData.title}
                {isExpired && (
                  <Chip color="warning" variant="flat" className="ml-2">
                    Outdated
                  </Chip>
                )}
              </h2>
              {productData.expiration && (
                <p className="text-sm text-gray-500">
                  Valid until:{" "}
                  {new Date(productData.expiration * 1000).toLocaleDateString()}
                </p>
              )}
              <div>
                {productData.status === "active" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700 dark:bg-green-900 dark:text-green-300">
                    Active
                  </span>
                )}
                {productData.status === "sold" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900 dark:text-red-300">
                    Sold
                  </span>
                )}
              </div>
            </div>
          </ModalHeader>
          <ModalBody className="text-light-text dark:text-dark-text">
            {productData.images ? (
              <ImageCarousel
                images={productData.images}
                productTitle={productData.title}
                showThumbs={productData.images.length > 1}
                classname="max-h-[80vh]"
                priority
                restrictionProduct={productData}
              />
            ) : null}
            <Divider />
            <div className="flex h-fit w-full flex-row flex-wrap items-center justify-between gap-2">
              <ProfileWithDropdown
                pubkey={productData.pubkey}
                hydrateMissingProfileFromRelays
                dropDownKeys={
                  productData.pubkey === userPubkey
                    ? ["shop_profile"]
                    : [
                        "shop",
                        "inquiry",
                        "copy_npub",
                        "report_profile",
                        "follow",
                      ]
                }
              />
              <Chip
                key={productData.location}
                startContent={locationAvatar(productData.location)}
              >
                {productData.location}
              </Chip>
              <CompactCategories categories={productData.categories} />
              <div>
                <p className="text-md">{createdDate}</p>
                <p className="text-md">{createdTime}</p>
              </div>
            </div>
            <Divider />
            <span className="text-xl font-semibold">Summary: </span>
            <span className="break-words whitespace-pre-wrap">
              {productData.summary}
            </span>
            {productData.sizes && productData.sizes.length > 0 ? (
              <>
                <span className="text-xl font-semibold">Sizes: </span>
                <div className="flex flex-wrap items-center">
                  {productData.sizes && productData.sizes.length > 0
                    ? productData.sizes.map((size: string) => (
                        <span
                          key={size}
                          className="text-light-text dark:text-dark-text mr-4 mb-2"
                        >
                          {productData.sizeQuantities?.has(size)
                            ? `${size}: ${productData.sizeQuantities.get(size)}`
                            : size}
                        </span>
                      ))
                    : null}
                </div>
              </>
            ) : null}
            {productData.volumes && productData.volumes.length > 0 ? (
              <>
                <span className="text-xl font-semibold">Volumes: </span>
                <div className="flex flex-wrap items-center">
                  {productData.volumes && productData.volumes.length > 0
                    ? productData.volumes.map((volume: string) => (
                        <span
                          key={volume}
                          className="text-light-text dark:text-dark-text mr-4 mb-2"
                        >
                          {volume}: {productData.volumePrices?.get(volume) || 0}{" "}
                          {productData.currency}
                        </span>
                      ))
                    : null}
                </div>
              </>
            ) : null}
            {productData.weights && productData.weights.length > 0 ? (
              <>
                <span className="text-xl font-semibold">Weights: </span>
                <div className="flex flex-wrap items-center">
                  {productData.weights && productData.weights.length > 0
                    ? productData.weights.map((weight: string) => (
                        <span
                          key={weight}
                          className="text-light-text dark:text-dark-text mr-4 mb-2"
                        >
                          {weight}: {productData.weightPrices?.get(weight) || 0}{" "}
                          {productData.currency}
                        </span>
                      ))
                    : null}
                </div>
              </>
            ) : null}
            {productData.bulkPrices && productData.bulkPrices.size > 0 ? (
              <>
                <span className="text-xl font-semibold">Bulk Pricing: </span>
                <div className="flex flex-wrap items-center">
                  {Array.from(productData.bulkPrices.entries())
                    .sort((a, b) => a[0] - b[0])
                    .map(([units, price]) => (
                      <span
                        key={units}
                        className="text-light-text dark:text-dark-text mr-4 mb-2"
                      >
                        {units} units: {price} {productData.currency}
                      </span>
                    ))}
                </div>
              </>
            ) : null}
            {productData.condition && (
              <>
                <div className="text-light-text dark:text-dark-text text-left text-xs">
                  <span className="text-xl font-semibold">Condition: </span>
                  <span className="text-xl">{productData.condition}</span>
                </div>
              </>
            )}
            {/* stock/quantity can be 0 (out of stock), so check for undefined
                rather than truthiness, which would render a stray "0" */}
            {listingStock !== undefined && (
              <>
                <div className="text-light-text dark:text-dark-text text-left text-xs">
                  <span className="text-xl font-semibold">Quantity: </span>
                  <span className="text-xl">{listingStock}</span>
                </div>
              </>
            )}
            {productData.restrictions && (
              <>
                <div className="text-light-text dark:text-dark-text text-left text-xs">
                  <span className="text-xl font-semibold">Restrictions: </span>
                  <span className="text-xl text-red-500">
                    {productData.restrictions}
                  </span>
                </div>
              </>
            )}
            {productData.required && (
              <>
                <div className="text-light-text dark:text-dark-text text-left text-xs">
                  <span className="text-xl font-semibold">
                    Required Customer Information:{" "}
                  </span>
                  <span className="text-xl">{productData.required}</span>
                </div>
              </>
            )}
          </ModalBody>

          <ModalFooter>
            <div className="flex w-full flex-wrap justify-evenly gap-2">
              <Button
                type="submit"
                className={SHOPSTRBUTTONCLASSNAMES}
                startContent={
                  <ShareIcon className="h-6 w-6 hover:text-yellow-500" />
                }
                onClick={() => {
                  handleShare().catch((e) => console.error(e));
                }}
              >
                Share
              </Button>
              {userPubkey === productData.pubkey && (
                <>
                  <Button
                    type="submit"
                    className={SHOPSTRBUTTONCLASSNAMES}
                    startContent={
                      <PencilSquareIcon className="h-6 w-6 hover:text-yellow-500" />
                    }
                    onClick={handleEditToggle}
                    isDisabled={deleteLoading}
                  >
                    Edit Listing
                  </Button>
                  <ConfirmActionModal
                    helpText="Are you sure you want to delete this listing?"
                    buttonLabel="Delete Listing"
                    onConfirm={beginDeleteListingProcess}
                  >
                    <Button
                      className="min-w-fit bg-gradient-to-tr from-red-600 via-red-500 to-red-600 text-white shadow-lg"
                      startContent={
                        <TrashIcon className="h-6 w-6 hover:text-yellow-500" />
                      }
                      isDisabled={deleteLoading}
                      isLoading={deleteLoading}
                    >
                      Delete Listing
                    </Button>
                  </ConfirmActionModal>
                </>
              )}
            </div>
          </ModalFooter>
        </ModalContent>
      </Modal>
      {userPubkey === productData.pubkey && (
        <ProductForm
          showModal={showProductForm}
          handleModalToggle={handleEditToggle}
          oldValues={productData}
          handleDelete={handleDelete}
          onSubmitCallback={handleModalToggle}
        />
      )}
      <SuccessModal
        bodyText="Listing URL copied to clipboard!"
        isOpen={showSuccessModal}
        onClose={() => setShowSuccessModal(false)}
      />
    </>
  );
}

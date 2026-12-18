import { useContext, useEffect, useState } from "react";
import { Button, Input, Card, CardBody, CardHeader, Chip } from "@heroui/react";
import { TrashIcon } from "@heroicons/react/24/outline";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import { formatCurrentDateTimeLocalValue } from "@/utils/datetime-local";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import {
  buildDiscountCodeCreateProof,
  buildDiscountCodeDeleteProof,
  buildDiscountCodesListProof,
  buildSignedHttpRequestProofTemplate,
  SIGNED_EVENT_HEADER,
} from "@/utils/nostr/request-auth";
import ConfirmActionModal from "../utility-components/modals/confirm-action-modal";
import FailureModal from "../utility-components/failure-modal";
import {
  DISCOUNT_PERCENTAGE_ERROR,
  isValidDiscountPercentage,
} from "@/utils/cart-discounts";

interface DiscountCode {
  code: string;
  discount_percentage: number;
  expiration: number | null;
}

export default function DiscountCodes() {
  const { pubkey, signer } = useContext(SignerContext);
  const [codes, setCodes] = useState<DiscountCode[]>([]);
  const [newCode, setNewCode] = useState("");
  const [newDiscount, setNewDiscount] = useState("");
  const [newExpiration, setNewExpiration] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [discountError, setDiscountError] = useState("");
  const [failureMessage, setFailureMessage] = useState("");

  useEffect(() => {
    if (pubkey && signer) {
      fetchCodes();
    }
  }, [pubkey, signer]);

  const fetchCodes = async () => {
    if (!pubkey || !signer) return;

    setIsLoading(true);
    try {
      const signedEvent = await signer.sign(
        buildSignedHttpRequestProofTemplate(buildDiscountCodesListProof(pubkey))
      );
      const response = await fetch(`/api/db/discount-codes?pubkey=${pubkey}`, {
        headers: {
          [SIGNED_EVENT_HEADER]: JSON.stringify(signedEvent),
        },
      });
      if (response.ok) {
        const data = await response.json();
        setCodes(data);
      }
    } catch (error) {
      console.error("Failed to fetch discount codes:", error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddCode = async () => {
    const normalizedCode = newCode.trim().toUpperCase();
    const trimmedDiscount = newDiscount.trim();
    if (!pubkey || !signer || !normalizedCode || !trimmedDiscount) return;

    const discount = Number(trimmedDiscount);
    if (!isValidDiscountPercentage(discount)) {
      setDiscountError(DISCOUNT_PERCENTAGE_ERROR);
      return;
    }

    setDiscountError("");
    setIsSaving(true);
    try {
      const expiration = newExpiration
        ? Math.floor(new Date(newExpiration).getTime() / 1000)
        : undefined;
      const signedEvent = await signer.sign(
        buildSignedHttpRequestProofTemplate(
          buildDiscountCodeCreateProof({
            code: normalizedCode,
            pubkey,
            discountPercentage: discount,
            expiration,
          })
        )
      );

      const response = await fetch("/api/db/discount-codes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [SIGNED_EVENT_HEADER]: JSON.stringify(signedEvent),
        },
        body: JSON.stringify({
          code: normalizedCode,
          pubkey,
          discountPercentage: discount,
          expiration,
        }),
      });

      if (response.ok) {
        setNewCode("");
        setNewDiscount("");
        setNewExpiration("");
        await fetchCodes();
      } else {
        setFailureMessage("Failed to add discount code");
      }
    } catch (error) {
      console.error("Failed to add discount code:", error);
      setFailureMessage("Failed to add discount code");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteCode = async (code: string) => {
    if (!pubkey || !signer) return;

    try {
      const signedEvent = await signer.sign(
        buildSignedHttpRequestProofTemplate(
          buildDiscountCodeDeleteProof({ code, pubkey })
        )
      );
      const response = await fetch("/api/db/discount-codes", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          [SIGNED_EVENT_HEADER]: JSON.stringify(signedEvent),
        },
        body: JSON.stringify({ code, pubkey }),
      });

      if (response.ok) {
        await fetchCodes();
      } else {
        setFailureMessage("Failed to delete discount code");
      }
    } catch (error) {
      console.error("Failed to delete discount code:", error);
      setFailureMessage("Failed to delete discount code");
    }
  };

  const isExpired = (expiration: number | null) => {
    if (!expiration) return false;
    return Date.now() / 1000 > expiration;
  };

  return (
    <div className="w-full space-y-6 p-4">
      <div className="mb-6">
        <h2 className="text-light-text dark:text-dark-text mb-2 text-2xl font-bold">
          Discount Codes
        </h2>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          Create discount codes that customers can use at checkout to reduce the
          price of all products in their order.
        </p>
      </div>

      <Card className="bg-light-fg dark:bg-dark-fg">
        <CardHeader>
          <h3 className="text-light-text dark:text-dark-text text-lg font-semibold">
            Add New Discount Code
          </h3>
        </CardHeader>
        <CardBody className="space-y-4">
          <Input
            label="Code"
            placeholder="SUMMER2024"
            value={newCode}
            onChange={(e) => setNewCode(e.target.value.toUpperCase())}
            className="text-light-text dark:text-dark-text"
          />
          <Input
            type="number"
            label="Discount Percentage"
            placeholder="10"
            min="0.01"
            max="100"
            step="0.01"
            value={newDiscount}
            onChange={(e) => {
              setNewDiscount(e.target.value);
              if (discountError) setDiscountError("");
            }}
            isInvalid={Boolean(discountError)}
            errorMessage={discountError}
            endContent={<span className="text-default-400">%</span>}
            className="text-light-text dark:text-dark-text"
          />
          <Input
            type="datetime-local"
            label="Expiration (Optional)"
            placeholder="Select expiration date"
            value={newExpiration}
            onChange={(e) => setNewExpiration(e.target.value)}
            min={formatCurrentDateTimeLocalValue()}
            className="text-light-text dark:text-dark-text"
          />
          <Button
            className={SHOPSTRBUTTONCLASSNAMES}
            onClick={handleAddCode}
            isDisabled={!newCode.trim() || !newDiscount.trim() || isSaving}
            isLoading={isSaving}
          >
            Add Code
          </Button>
        </CardBody>
      </Card>

      <div className="space-y-3">
        <h3 className="text-light-text dark:text-dark-text text-lg font-semibold">
          Active Codes
        </h3>
        {isLoading ? (
          <p className="text-light-text dark:text-dark-text">Loading...</p>
        ) : codes.length === 0 ? (
          <Card className="bg-light-fg dark:bg-dark-fg">
            <CardBody>
              <p className="text-center text-gray-500">
                No discount codes yet. Create one above!
              </p>
            </CardBody>
          </Card>
        ) : (
          codes.map((code) => (
            <Card key={code.code} className="bg-light-fg dark:bg-dark-fg">
              <CardBody>
                <div className="flex items-center justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-light-text dark:text-dark-text font-mono text-lg font-bold">
                        {code.code}
                      </span>
                      {isExpired(code.expiration) && (
                        <Chip color="warning" size="sm">
                          Expired
                        </Chip>
                      )}
                    </div>
                    <p className="text-light-text dark:text-dark-text text-sm">
                      {code.discount_percentage}% off
                    </p>
                    {code.expiration && (
                      <p className="text-xs text-gray-500">
                        {isExpired(code.expiration)
                          ? "Expired on: "
                          : "Expires: "}
                        {new Date(code.expiration * 1000).toLocaleString()}
                      </p>
                    )}
                  </div>
                  <ConfirmActionModal
                    helpText="Are you sure you want to delete this discount code?"
                    buttonLabel="Delete Code"
                    onConfirm={() => handleDeleteCode(code.code)}
                  >
                    <Button
                      isIconOnly
                      color="danger"
                      variant="light"
                      size="sm"
                      aria-label={`Delete discount code ${code.code}`}
                    >
                      <TrashIcon className="h-5 w-5" />
                    </Button>
                  </ConfirmActionModal>
                </div>
              </CardBody>
            </Card>
          ))
        )}
      </div>
      <FailureModal
        bodyText={failureMessage}
        isOpen={Boolean(failureMessage)}
        onClose={() => setFailureMessage("")}
      />
    </div>
  );
}

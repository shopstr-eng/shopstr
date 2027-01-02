import { useContext, useEffect, useMemo, useState } from "react";
import { Button, Input, Card, CardBody, CardHeader, Chip } from "@heroui/react";
import {
  CheckIcon,
  ClipboardIcon,
  PencilIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import {
  formatCurrentDateTimeLocalValue,
  formatUnixTimestampAsDateTimeLocalValue,
} from "@/utils/datetime-local";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { useCopyToClipboard } from "@/utils/hooks/useCopyToClipboard";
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

type CodeStatusFilter = "all" | "active" | "expired";

function CopyCodeButton({ code }: { code: string }) {
  const { copied, copy } = useCopyToClipboard();

  return (
    <Button
      isIconOnly
      variant="light"
      size="sm"
      aria-label={copied ? `Copied ${code}` : `Copy ${code}`}
      onClick={() => copy(code)}
    >
      {copied ? (
        <CheckIcon className="h-4 w-4 text-green-500" />
      ) : (
        <ClipboardIcon className="h-4 w-4" />
      )}
    </Button>
  );
}

export default function DiscountCodes() {
  const { pubkey, signer } = useContext(SignerContext);
  const [codes, setCodes] = useState<DiscountCode[]>([]);
  const [newCode, setNewCode] = useState("");
  const [newDiscount, setNewDiscount] = useState("");
  const [newExpiration, setNewExpiration] = useState("");
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<CodeStatusFilter>("all");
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

  const resetForm = () => {
    setNewCode("");
    setNewDiscount("");
    setNewExpiration("");
    setEditingCode(null);
  };

  const handleEditCode = (code: DiscountCode) => {
    setEditingCode(code.code);
    setNewCode(code.code);
    setNewDiscount(String(code.discount_percentage));
    setNewExpiration(
      code.expiration
        ? formatUnixTimestampAsDateTimeLocalValue(code.expiration)
        : ""
    );
  };

  const handleAddCode = async () => {
    const normalizedCode = newCode.trim().toUpperCase();
    const trimmedDiscount = newDiscount.trim();
    if (!pubkey || !signer || !normalizedCode || !trimmedDiscount) return;

    const discount = parseFloat(newDiscount);
    if (!Number.isFinite(discount) || discount <= 0 || discount > 100) {
      alert("Discount must be between 0 and 100");
      return;
    }

    let expiration: number | undefined;
    if (newExpiration) {
      const parsedMs = new Date(newExpiration).getTime();
      if (!Number.isFinite(parsedMs)) {
        alert("Please enter a valid expiration date");
        return;
      }
      expiration = Math.floor(parsedMs / 1000);
      if (expiration <= Math.floor(Date.now() / 1000)) {
        alert("Expiration date must be in the future");
        return;
      }
    }

    setIsSaving(true);
    try {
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
        resetForm();
        await fetchCodes();
      } else {
        const errorBody = await response.json().catch(() => null);
        alert(errorBody?.error || "Failed to add discount code");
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
        if (editingCode === code) {
          resetForm();
        }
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

  const normalizedInputCode = newCode.trim().toUpperCase();
  const willOverwriteExisting =
    !editingCode &&
    normalizedInputCode.length > 0 &&
    codes.some((c) => c.code === normalizedInputCode);

  const { activeCount, expiredCount, filteredCodes } = useMemo(() => {
    let active = 0;
    let expired = 0;
    const filtered: DiscountCode[] = [];

    for (const item of codes) {
      const itemExpired = isExpired(item.expiration);
      if (itemExpired) {
        expired += 1;
      } else {
        active += 1;
      }

      if (
        statusFilter === "all" ||
        (statusFilter === "active" && !itemExpired) ||
        (statusFilter === "expired" && itemExpired)
      ) {
        filtered.push(item);
      }
    }

    return {
      activeCount: active,
      expiredCount: expired,
      filteredCodes: filtered,
    };
  }, [codes, statusFilter]);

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
            {editingCode
              ? `Edit Discount Code: ${editingCode}`
              : "Add New Discount Code"}
          </h3>
        </CardHeader>
        <CardBody className="space-y-4">
          <Input
            label="Code"
            placeholder="SUMMER2024"
            value={newCode}
            isReadOnly={editingCode !== null}
            onChange={(e) => setNewCode(e.target.value.toUpperCase())}
            className="text-light-text dark:text-dark-text"
          />
          {willOverwriteExisting && (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              Code {normalizedInputCode} already exists — saving will overwrite
              it.
            </p>
          )}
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
          <div className="flex flex-wrap items-center gap-2">
            <Button
              className={SHOPSTRBUTTONCLASSNAMES}
              onClick={handleAddCode}
              isDisabled={!normalizedInputCode || !newDiscount || isSaving}
              isLoading={isSaving}
            >
              {editingCode ? "Update Code" : "Add Code"}
            </Button>
            {editingCode && (
              <Button variant="light" onClick={resetForm} isDisabled={isSaving}>
                Cancel
              </Button>
            )}
          </div>
        </CardBody>
      </Card>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-light-text dark:text-dark-text text-lg font-semibold">
            Saved Codes
          </h3>
          {codes.length > 0 && (
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Filter discount codes by status"
            >
              <Button
                size="sm"
                variant={statusFilter === "all" ? "solid" : "flat"}
                aria-pressed={statusFilter === "all"}
                onClick={() => setStatusFilter("all")}
              >
                All ({codes.length})
              </Button>
              <Button
                size="sm"
                variant={statusFilter === "active" ? "solid" : "flat"}
                aria-pressed={statusFilter === "active"}
                onClick={() => setStatusFilter("active")}
              >
                Active ({activeCount})
              </Button>
              <Button
                size="sm"
                variant={statusFilter === "expired" ? "solid" : "flat"}
                aria-pressed={statusFilter === "expired"}
                onClick={() => setStatusFilter("expired")}
              >
                Expired ({expiredCount})
              </Button>
            </div>
          )}
        </div>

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
        ) : filteredCodes.length === 0 ? (
          <Card className="bg-light-fg dark:bg-dark-fg">
            <CardBody>
              <p className="text-center text-gray-500">
                No {statusFilter} discount codes.
              </p>
            </CardBody>
          </Card>
        ) : (
          filteredCodes.map((code) => (
            <Card key={code.code} className="bg-light-fg dark:bg-dark-fg">
              <CardBody>
                <div className="flex items-center justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-light-text dark:text-dark-text font-mono text-lg font-bold">
                        {code.code}
                      </span>
                      {isExpired(code.expiration) ? (
                        <Chip color="warning" size="sm">
                          Expired
                        </Chip>
                      ) : (
                        <Chip color="success" size="sm">
                          Active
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
                  <div className="flex items-center gap-1">
                    <CopyCodeButton code={code.code} />
                    <Button
                      isIconOnly
                      variant="light"
                      size="sm"
                      aria-label={`Edit ${code.code}`}
                      onClick={() => handleEditCode(code)}
                    >
                      <PencilIcon className="h-5 w-5" />
                    </Button>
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
                        aria-label={`Delete ${code.code}`}
                      >
                        <TrashIcon className="h-5 w-5" />
                      </Button>
                    </ConfirmActionModal>
                  </div>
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

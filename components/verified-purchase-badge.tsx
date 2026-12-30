import { Chip, Tooltip } from "@heroui/react";
import { CheckBadgeIcon } from "@heroicons/react/24/outline";

export const VERIFIED_PURCHASE_LABEL = "Verified purchase";
export const VERIFIED_PURCHASE_TOOLTIP =
  "This reviewer ordered this item on Shopstr, and the seller marked the order as shipped.";

export default function VerifiedPurchaseBadge() {
  return (
    <Tooltip
      content={VERIFIED_PURCHASE_TOOLTIP}
      placement="bottom"
      delay={300}
      closeDelay={0}
    >
      <span
        tabIndex={0}
        aria-label={`${VERIFIED_PURCHASE_LABEL}. ${VERIFIED_PURCHASE_TOOLTIP}`}
        className="focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow inline-flex rounded-full transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-2 focus-visible:outline-offset-2 starting:opacity-0"
      >
        <Chip
          size="sm"
          variant="flat"
          startContent={
            <CheckBadgeIcon
              aria-hidden="true"
              className="text-shopstr-purple dark:text-shopstr-yellow h-4 w-4"
            />
          }
          classNames={{ base: "gap-0.5 px-2" }}
        >
          {VERIFIED_PURCHASE_LABEL}
        </Chip>
      </span>
    </Tooltip>
  );
}

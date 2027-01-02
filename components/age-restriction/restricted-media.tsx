import { useContext, type ReactNode } from "react";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import {
  getListingAgeThreshold,
  type AgeRestrictionYears,
} from "@/utils/age-restriction";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import { useAgeRestriction } from "./age-restriction-context";

export function AgeRestrictionBadge({
  threshold,
}: {
  threshold: AgeRestrictionYears;
}) {
  return (
    <span
      className="absolute top-2 left-2 z-10 rounded-md bg-black/75 px-2 py-0.5 text-xs font-bold text-white"
      data-testid="age-restriction-badge"
    >
      {threshold}+
    </span>
  );
}

export default function RestrictedMedia({
  product,
  children,
  className = "",
}: {
  product: Pick<ProductData, "ageRestriction" | "contentWarning" | "pubkey">;
  children: ReactNode;
  className?: string;
}) {
  const threshold = getListingAgeThreshold(product);
  const { pubkey } = useContext(SignerContext);
  const { isConfirmedFor } = useAgeRestriction();
  if (!threshold) {
    return <>{children}</>;
  }

  const isOwner = Boolean(pubkey && pubkey === product.pubkey);
  const blurred = !isOwner && !isConfirmedFor(threshold);

  return (
    <div
      className={`age-restricted-media relative overflow-hidden ${className}`}
      data-age-threshold={threshold}
      data-age-owner={isOwner ? "true" : "false"}
      data-blurred={blurred ? "true" : "false"}
      data-testid="restricted-media"
    >
      <div
        className={
          blurred ? "age-restricted-blur h-full w-full" : "h-full w-full"
        }
      >
        {children}
      </div>
      <AgeRestrictionBadge threshold={threshold} />
    </div>
  );
}

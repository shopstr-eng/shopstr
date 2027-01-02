import { isSellerP2pkEscrowActive } from "@/utils/cashu/p2pk-checkout";
import type { P2pkProfileSettings } from "@/utils/cashu/p2pk-checkout";
import type { ProductData } from "@/utils/parsers/product-parser-functions";

/**
 * The cart flow pluralizes for quantity > 1 via the `quantity` parameter;
 * product-invoice-card always passes quantity 1 (singular phrasing) since it
 * only ever checks out one unit at a time.
 */

export interface ProductDetailsSuffixInput {
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: string | number;
  pickupLocation?: string | null;
}

export function buildProductDetailsSuffix({
  selectedSize,
  selectedVolume,
  selectedWeight,
  selectedBulkOption,
  pickupLocation,
}: ProductDetailsSuffixInput): string {
  let productDetails = "";
  if (selectedSize) {
    productDetails += " in size " + selectedSize;
  }
  if (selectedVolume) {
    productDetails += productDetails
      ? " and a " + selectedVolume
      : " in a " + selectedVolume;
  }
  if (selectedWeight) {
    productDetails += productDetails
      ? " and " + selectedWeight
      : " in " + selectedWeight;
  }
  if (selectedBulkOption) {
    productDetails += " (bulk: " + selectedBulkOption + " units)";
  }
  if (pickupLocation) {
    productDetails += " (pickup at: " + pickupLocation + ")";
  }
  return productDetails;
}

/** Splits a seller's total payout into the marketplace donation and the
 * seller's remaining share, rounding the donation up to the nearest sat.
 *
 * The percentage comes from the seller's public profile, so it can be any
 * value: one outside 0-100 is ignored. Below 100% the rounding never takes the
 * seller's last sat. */
export function splitDonationAndSellerAmount(
  totalAmount: number,
  donationPercentage: number
): { donationAmount: number; sellerAmount: number } {
  const percentage = Number(donationPercentage);
  if (totalAmount <= 0 || !(percentage > 0 && percentage <= 100)) {
    return { donationAmount: 0, sellerAmount: totalAmount };
  }

  const roundedUp = Math.ceil((totalAmount * percentage) / 100);
  const donationAmount =
    percentage < 100 ? Math.min(roundedUp, totalAmount - 1) : roundedUp;
  return { donationAmount, sellerAmount: totalAmount - donationAmount };
}

/** Whether the seller's stated preferences make them eligible for an
 * automatic Lightning payout (vs. an ecash token message). Does not check
 * whether the buyer-side ecash swap that funds the payout actually
 * succeeded — callers combine this with their own `sellerProofs` check. */
export function isEligibleForLightningPayout({
  sellerP2pk,
  paymentPreference,
  lnurl,
}: {
  sellerP2pk: P2pkProfileSettings | undefined;
  paymentPreference?: string;
  lnurl?: string;
}): boolean {
  return (
    !isSellerP2pkEscrowActive(sellerP2pk) &&
    paymentPreference === "lightning" &&
    !!lnurl &&
    lnurl !== "" &&
    !lnurl.includes("@zeuspay.com")
  );
}

interface PaymentMessageInput {
  buyerNpub?: string;
  title: string;
  productDetails: string;
  quantity?: number;
}

export interface PaymentEventOptionsInput {
  orderId?: string;
  orderAmount: number;
  productData?: ProductData;
  /** NIP-33 address (`30402:<pubkey>:<d>`); used for the item tag when no
   * full ProductData is available (e.g. delayed payout confirmations). */
  productAddress?: string;
  quantity: number;
  paymentType?: string;
  paymentReference?: string;
  paymentProof?: string;
  contact?: string;
  address?: string;
  pickup?: string;
  buyerPubkey?: string;
  donationAmount?: number;
  donationPercentage?: number;
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number;
}

export function buildPaymentEventOptions(input: PaymentEventOptionsInput) {
  return {
    isOrder: true,
    type: 2,
    ...input,
  };
}

const forClause = (quantity: number | undefined) =>
  quantity && quantity > 1 ? `for ${quantity} of your` : "for your";

/** Notifies the seller a Lightning payout was sent to their Lightning
 * address (the `sendTokens` "seller prefers lightning" branch). */
export function buildLightningPaymentMessage({
  buyerNpub,
  title,
  productDetails,
  quantity,
  lnurl,
}: PaymentMessageInput & { lnurl: string }): string {
  const buyer = buyerNpub || "a guest buyer";
  return (
    `You have received a payment from ${buyer} ${forClause(quantity)} ${title} listing${productDetails}` +
    ` on Shopstr! Check your Lightning address (${lnurl}) for your sats.`
  );
}

/** Fallback confirmation for a delayed Lightning payout whose pending record
 * predates captured order context — the seller still learns which order was
 * paid and where the sats landed. */
export function buildDelayedLightningPaymentMessage({
  buyerNpub,
  orderId,
  lnurl,
}: {
  buyerNpub?: string;
  orderId: string;
  lnurl: string;
}): string {
  const buyer = buyerNpub || "a guest buyer";
  return (
    `You have received a payment from ${buyer} for order ${orderId}` +
    ` on Shopstr! Check your Lightning address (${lnurl}) for your sats.`
  );
}

/**
 * Notifies the seller that funds are locked in a Lightning hold invoice.
 *
 * Unlike the ecash and Lightning-payout messages, this one carries no money:
 * the sats are held by the escrow's Lightning backend and are released only
 * once the buyer confirms. So the message says "locked", not "received", and
 * names the payment hash — that hash is how both parties, and the arbiter,
 * identify the order from here on.
 */
export function buildHodlEscrowPaymentMessage({
  buyerNpub,
  title,
  productDetails,
  quantity,
  paymentHash,
}: PaymentMessageInput & { paymentHash: string }): string {
  const buyer = buyerNpub || "a guest buyer";
  return (
    `${buyer} has locked payment in Lightning escrow ${forClause(quantity)} ${title} listing${productDetails}` +
    ` on Shopstr. The sats are held until the buyer confirms receipt, then released to you.` +
    ` Escrow order: ${paymentHash}`
  );
}

/** Notifies the seller (or hands the buyer their change) via an embedded
 * Cashu token — used for the ecash payout branch, overpaid-fee change, and
 * unused-proofs fallback when a Lightning melt doesn't fully complete. */
export function buildEcashPaymentMessage({
  buyerNpub,
  title,
  productDetails,
  quantity,
  token,
}: PaymentMessageInput & { token: string }): string {
  const buyer = buyerNpub || "a guest buyer";
  return `This is a Cashu token payment from ${buyer} ${forClause(quantity)} ${title} listing${productDetails} on Shopstr: ${token}`;
}

export interface ShippingAddressInput {
  name: string;
  address: string;
  unitNo?: string;
  city: string;
  postalCode?: string;
  state: string;
  country: string;
}

/** Instructs the seller where to ship the product. Field order
 * (city, state, postalCode, country) matches `buildShippingAddressTag`
 * below — the two builders previously used different orders (a harmless,
 * pre-existing inconsistency: the `address` tag is never parsed
 * positionally by any reader in this repo, only displayed as an opaque
 * string), unified here for readability. */
export function buildShipProductMessage(
  productDetails: string,
  addr: ShippingAddressInput
): string {
  const unitSuffix = addr.unitNo ? ` ${addr.unitNo}` : "";
  return (
    `Please ship the product${productDetails} to ${addr.name} at ${addr.address}${unitSuffix}, ` +
    `${[addr.city, addr.state, addr.postalCode?.trim(), addr.country]
      .filter(Boolean)
      .join(", ")}.`
  );
}

/** Builds the `address` Nostr tag attached to order messages. Same field
 * order as `buildShipProductMessage` above. */
export function buildShippingAddressTag(addr: ShippingAddressInput): string {
  return [
    addr.name,
    addr.address,
    addr.unitNo,
    addr.city,
    addr.state,
    addr.postalCode?.trim(),
    addr.country,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Buyer-facing receipt for a delayed Lightning payout whose pending record
 * predates captured order context — the buyer still learns which order
 * confirmed and who will follow up about fulfillment. */
export function buildDelayedOrderReceiptMessage({
  orderId,
  sellerNpub,
}: {
  orderId: string;
  sellerNpub: string;
}): string {
  return (
    `Your payment for order ${orderId} on Shopstr was completed! If applicable, ` +
    `you should be receiving delivery information from ${sellerNpub} as soon as they review your order.`
  );
}

/** Buyer-facing receipt sent after a shipping or pickup order — tells them
 * to expect delivery/pickup details from the seller. */
export function buildOrderProcessedReceiptMessage(
  title: string,
  productDetails: string,
  sellerNpub: string
): string {
  return (
    `Your order for ${title}${productDetails} was processed successfully! If applicable, ` +
    `you should be receiving delivery information from ${sellerNpub} as soon as they review your order.`
  );
}

/** Buyer-facing receipt for digital/no-fulfillment-followup purchases. */
export function buildThankYouReceiptMessage(
  title: string,
  productDetails: string,
  sellerNpub: string
): string {
  return `Thank you for your purchase of ${title}${productDetails} from ${sellerNpub}.`;
}

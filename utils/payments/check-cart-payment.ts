import { getTokenMetadata, hashToCurve } from "@cashu/cashu-ts";
import type { NostrSigner } from "@/utils/nostr/signers/nostr-signer";
import {
  getDefaultMint,
  getStoredMints,
} from "@/utils/nostr/nostr-helper-functions";
import { cashuAmountToNumber } from "@/utils/cashu/proof-amount";
import type { QuarantinedCartPayment } from "./quarantined-cart-payments";

export type CartPaymentState =
  | "SPENT"
  | "UNSPENT"
  | "PENDING"
  | "unclear"
  | "unavailable"
  | "untrusted"
  | "locked";

function mintUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return url.href.replace(/\/+$/, "");
}

// NUT-07 identifies proofs, not recipients. Require one matching answer per
// proof. Neither a spent nor an unspent token establishes message delivery.
function interpretStates(ys: string[], states: unknown): CartPaymentState {
  if (!Array.isArray(states) || states.length !== ys.length) return "unclear";
  const remaining = new Set(ys);
  const state = states[0]?.state;
  if (state !== "SPENT" && state !== "UNSPENT" && state !== "PENDING") {
    return "unclear";
  }
  for (const entry of states) {
    if (entry?.state !== state || !remaining.delete(entry.Y)) return "unclear";
  }
  return state;
}

export async function checkCartPayment(
  payment: QuarantinedCartPayment,
  signer: Pick<NostrSigner, "getPubKey" | "decrypt">,
  signal: AbortSignal
): Promise<CartPaymentState> {
  const mint = mintUrl(payment.mintUrl);
  if (!mint) return "untrusted";
  let ys: string[];
  try {
    const knownMints = [getDefaultMint(), ...getStoredMints()];
    if (!knownMints.some((url) => mintUrl(url) === mint)) {
      return "untrusted";
    }
    const buyer = await signer.getPubKey();
    if (buyer !== payment.buyerPubkey || signal.aborted) return "locked";
    const token = await signer.decrypt(buyer, payment.encryptedToken);
    signal.throwIfAborted();
    const {
      mint: issuer,
      unit,
      amount,
      incompleteProofs,
    } = getTokenMetadata(token);
    if (mintUrl(issuer) !== mint || unit !== "sat") return "untrusted";
    // Checkout can include fees in the token in addition to the seller amount.
    if (
      cashuAmountToNumber(amount) < payment.amountSats ||
      !incompleteProofs.length
    ) {
      return "unclear";
    }

    // Only proof identifiers go to the mint. Metadata also works with the
    // short keyset IDs in Cashu v4 tokens, without downloading mint keys.
    const encoder = new TextEncoder();
    ys = incompleteProofs.map(({ secret }) => {
      if (typeof secret !== "string" || !secret) {
        throw new Error("Invalid proof");
      }
      return hashToCurve(encoder.encode(secret)).toHex(true);
    });
    if (new Set(ys).size !== ys.length) return "unclear";
  } catch {
    // Signers and decoders can include secret data in their errors.
    return "locked";
  }

  try {
    signal.throwIfAborted();
    const response = await fetch(`${mint}/v1/checkstate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ Ys: ys }),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      cache: "no-store",
      signal,
    });
    if (!response.ok) return "unavailable";
    return interpretStates(ys, (await response.json())?.states);
  } catch {
    return "unavailable";
  }
}

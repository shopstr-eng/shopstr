import { useContext, useEffect, useRef, useState } from "react";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { withDeadline } from "@/utils/cashu/wallet-recovery";
import {
  checkCartPayment,
  type CartPaymentState,
} from "@/utils/payments/check-cart-payment";
import type { QuarantinedCartPayment } from "@/utils/payments/quarantined-cart-payments";

const messages: Record<CartPaymentState, string> = {
  SPENT:
    "Token spent. The mint can’t tell us who redeemed it. Ask the seller to confirm the order.",
  UNSPENT:
    "Token unspent. The seller could still redeem it. Check with them before paying again.",
  PENDING: "The mint is processing this token. Wait and check again later.",
  unclear:
    "The mint could not confirm a single status for this payment. Contact the seller before paying again.",
  unavailable:
    "Check unavailable. Your payment record is unchanged. Try checking again later.",
  untrusted:
    "Check unavailable. The token must match a known HTTPS mint for this wallet.",
  locked: "Couldn’t open this payment. Check your signer and try again.",
};

export default function CartPaymentCheck({
  payment,
}: {
  payment: QuarantinedCartPayment;
}) {
  const { signer, pubkey } = useContext(SignerContext);
  const request = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{
    state: CartPaymentState;
    time: string;
  } | null>(null);

  // A signer prompt can outlive the page, account, or record being checked.
  useEffect(() => {
    setChecking(false);
    setResult(null);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [
    pubkey,
    signer,
    payment.encryptedToken,
    payment.mintUrl,
    payment.amountSats,
  ]);

  async function check() {
    if (!signer || pubkey !== payment.buyerPubkey || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setResult(null);
    const state = await withDeadline(
      () => checkCartPayment(payment, signer, controller.signal),
      30000,
      "Cart payment check"
    ).catch(() => "unavailable" as const);
    if (request.current !== controller) return;
    controller.abort();
    request.current = null;
    setChecking(false);
    setResult({ state, time: new Date().toLocaleString() });
  }

  return (
    <div className="mt-3 border-t border-gray-200 pt-3 dark:border-gray-700">
      <p className="text-xs text-gray-600 dark:text-gray-300">
        Checking sends proof identifiers to this mint. It may be able to link
        the check to the seller’s redemption. No funds move.
      </p>
      <p role="status" className="mt-2">
        {result && (
          <>
            {messages[result.state]}{" "}
            <span className="block text-xs text-gray-600 dark:text-gray-300">
              Last check {result.time}
            </span>
          </>
        )}
      </p>
      <button
        type="button"
        onClick={check}
        disabled={checking || !signer}
        className="bg-shopstr-purple dark:bg-shopstr-yellow mt-2 rounded-md px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:text-black"
      >
        {checking ? "Checking…" : result ? "Check again" : "Check with mint"}
      </button>
    </div>
  );
}

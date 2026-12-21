import { useContext, useEffect, useState } from "react";
import Link from "next/link";
import { nip19 } from "nostr-tools";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import {
  getQuarantinedCartPayments,
  type QuarantinedCartPayment,
} from "@/utils/payments/quarantined-cart-payments";
import { STORAGE_KEY_PREFIXES } from "@/utils/storage";
import CartPaymentCheck from "./cart-payment-check";

export default function UnconfirmedCartPayments() {
  const { pubkey, isLoggedIn } = useContext(SignerContext);
  const [payments, setPayments] = useState<QuarantinedCartPayment[]>([]);

  useEffect(() => {
    if (!pubkey || !isLoggedIn) return;
    const refresh = () => setPayments(getQuarantinedCartPayments(pubkey));
    const onStorage = (event: StorageEvent) => {
      if (
        !event.key ||
        event.key.startsWith(STORAGE_KEY_PREFIXES.QUARANTINED_CART_PAYMENT)
      ) {
        refresh();
      }
    };
    refresh();
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
    };
  }, [pubkey, isLoggedIn]);

  // Never render a previous account's rows while the effect catches up.
  const visible = payments.filter((payment) => payment.buyerPubkey === pubkey);
  if (!isLoggedIn || !visible.length) return null;

  return (
    <section className="text-light-text dark:text-dark-text mb-8 rounded-lg bg-white p-4 shadow-md sm:p-6 dark:bg-gray-800">
      <h2 className="mb-1 text-lg font-semibold">Unconfirmed cart payments</h2>
      <p className="mb-4 text-sm text-gray-600 dark:text-gray-300">
        This browser has a saved Cashu payment for each order below. The seller
        may already have the token. Check with them before paying again.
      </p>
      <ul className="space-y-4">
        {visible.map((payment) => {
          const seller = nip19.npubEncode(payment.sellerPubkey);
          return (
            <li
              key={`${payment.buyerPubkey}:${payment.orderId}`}
              className="rounded-md border border-gray-200 p-4 text-sm dark:border-gray-700"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-base">
                  {payment.amountSats.toLocaleString()} sats
                </strong>
                <span>{new Date(payment.createdAt).toLocaleString()}</span>
              </div>
              <p className="mt-2 break-all">Order {payment.orderId}</p>
              <p className="break-all">Mint {payment.mintUrl}</p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span title={seller}>
                  Seller {seller.slice(0, 12)}…{seller.slice(-8)}
                </span>
                <Link
                  prefetch={false}
                  href={`/orders?pk=${seller}&isInquiry=true`}
                  className="text-shopstr-purple dark:text-shopstr-yellow font-medium underline"
                >
                  Contact seller
                </Link>
              </div>
              <CartPaymentCheck payment={payment} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

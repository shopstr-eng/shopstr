import { useState, useContext, useEffect } from "react";
import {
  Button,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  Input,
  useDisclosure,
} from "@heroui/react";
import { BoltIcon } from "@heroicons/react/24/outline";
import { LightningAddress } from "@getalby/lightning-tools";
import { NostrWebLNProvider } from "@getalby/sdk";
import {
  NostrContext,
  NWCContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { getStoredRelays } from "@/utils/nostr/nostr-helper-functions";
import {
  constructGiftWrappedEvent,
  constructMessageSeal,
  constructMessageGiftWrap,
  sendGiftWrappedMessageEvent,
} from "@/utils/nostr/gift-wrap";
import { generateSecretKey, getPublicKey } from "nostr-tools";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import { ProductData } from "@/utils/parsers/product-parser-functions";
import { registerOrderParticipantsOnServer } from "@/utils/db/order-participants-client";
import {
  validateZapReceipt,
  validateSingleReceipt,
} from "@/utils/nostr/zap-validator";
import type { NostrManager } from "@/utils/nostr/nostr-manager";

type SellerZapContext = {
  lightningAddress: LightningAddress;
  zapRecipientPubkey: string;
};

const SELLER_ZAP_CONTEXT_TTL_MS = 5 * 60 * 1000;

const sellerZapContextCache = new Map<
  string,
  { promise: Promise<SellerZapContext>; expiresAt: number }
>();

export function clearSellerZapContextCache(): void {
  sellerZapContextCache.clear();
}

function getSellerZapContext(
  nostrManager: NostrManager,
  sellerPubkey: string
): Promise<SellerZapContext> {
  const now = Date.now();
  const cached = sellerZapContextCache.get(sellerPubkey);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }

  const promise = resolveSellerZapContext(nostrManager, sellerPubkey);
  const entry = {
    promise,
    expiresAt: now + SELLER_ZAP_CONTEXT_TTL_MS,
  };
  sellerZapContextCache.set(sellerPubkey, entry);

  promise.catch(() => {
    if (sellerZapContextCache.get(sellerPubkey) === entry) {
      sellerZapContextCache.delete(sellerPubkey);
    }
  });

  return promise;
}

async function resolveSellerZapContext(
  nostrManager: NostrManager,
  sellerPubkey: string
): Promise<SellerZapContext> {
  const profileFilter = { kinds: [0], authors: [sellerPubkey] };
  const events = await nostrManager.fetch([profileFilter]);
  let lud16 = "";

  if (events.length > 0) {
    const kind0 = [...events].sort((a, b) => b.created_at - a.created_at)[0];
    if (kind0) {
      try {
        const content = JSON.parse(kind0.content || "{}");
        lud16 = content.lud16 || content.lnurl || "";
      } catch (e) {
        console.warn("Failed to parse seller profile", e);
      }
    }
  }

  if (!lud16) {
    throw new Error("Seller has not set up a Lightning Address (LUD16).");
  }

  const lightningAddress = new LightningAddress(lud16);
  await lightningAddress.fetch();

  if (!lightningAddress.nostrPubkey) {
    throw new Error("Seller Lightning Address does not support NIP-57 zaps.");
  }

  return {
    lightningAddress,
    zapRecipientPubkey: lightningAddress.nostrPubkey,
  };
}

import { storage, STORAGE_KEYS } from "@/utils/storage";

export default function ZapsnagButton({ product }: { product: ProductData }) {
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("");
  const [soldCount, setSoldCount] = useState(0);
  const [isCheckingInventory, setIsCheckingInventory] = useState(true);
  const expiresAt = product.expiration ? product.expiration * 1000 : undefined;
  const [expired, setExpired] = useState(
    () => expiresAt !== undefined && Date.now() > expiresAt
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const checkDeadline = () => {
      const remaining =
        expiresAt === undefined ? undefined : expiresAt - Date.now();
      setExpired(remaining !== undefined && remaining < 0);
      if (remaining !== undefined && remaining >= 0) {
        // Long sales can exceed the browser's maximum timer delay.
        timer = setTimeout(
          checkDeadline,
          Math.min(remaining + 1, 2_147_483_647)
        );
      }
    };
    checkDeadline();
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const [shippingInfo, setShippingInfo] = useState({
    name: "",
    address: "",
    unit: "",
    city: "",
    state: "",
    zip: "",
    country: "",
  });

  const { nostr: nostrManager } = useContext(NostrContext);
  const {
    nwcString: unlockedNWCString,
    hasStoredConnection,
    ensureUnlocked,
  } = useContext(NWCContext);
  const { signer, isLoggedIn, pubkey: userPubkey } = useContext(SignerContext);

  useEffect(() => {
    const savedInfo = storage.getJson<Partial<typeof shippingInfo> | null>(
      STORAGE_KEYS.SHIPPING_INFO,
      null
    );
    if (savedInfo) {
      setShippingInfo((prev) => ({ ...prev, ...savedInfo }));
    }
  }, []);

  useEffect(() => {
    const checkInventory = async () => {
      if (!nostrManager || !product.id) {
        setIsCheckingInventory(false);
        return;
      }

      if (
        !product.quantity ||
        product.quantity <= 0 ||
        product.price === undefined
      ) {
        setIsCheckingInventory(false);
        return;
      }
      const productPrice = product.price;

      try {
        const { zapRecipientPubkey } = await getSellerZapContext(
          nostrManager,
          product.pubkey
        );
        const filter = { kinds: [9735], "#e": [product.id] };
        const events = await nostrManager.fetch([filter]);
        let count = 0;
        for (const event of events) {
          const result = validateSingleReceipt(event, {
            productId: product.id,
            expectedRecipientPubkey: zapRecipientPubkey,
            expectedReceiptSignerPubkey: zapRecipientPubkey,
            // Most NIP-57 clients put the seller's own pubkey in 'p', not
            // the LNURL provider's signing key — accept both so zaps made
            // outside Shopstr still count toward inventory.
            alternateRecipientPubkeys: [product.pubkey],
            expectedAmountSats: productPrice,
            // Buyers may tip above the listed price; require at least the
            // product price so a forged "sale" still costs a real full-price
            // zap (prevents cheap sold-out griefing). Note: sales made
            // before a price increase will no longer count.
            allowOverpayment: true,
            minTimestamp: 0,
            skipFreshnessCheck: true,
          });
          if (result.valid) count++;
        }
        setSoldCount(count);
      } catch (e) {
        console.error("Failed to check inventory", e);
      } finally {
        setIsCheckingInventory(false);
      }
    };
    checkInventory();
  }, [
    nostrManager,
    product.id,
    product.price,
    product.pubkey,
    product.quantity,
  ]);

  const saleHasExpired = () => {
    if (expiresAt === undefined || Date.now() <= expiresAt) return false;
    setExpired(true);
    return true;
  };

  const handleBuy = async () => {
    if (saleHasExpired()) return;
    let originalWebLN: any;
    if (!signer || !isLoggedIn || !userPubkey) {
      alert("Please sign in to purchase.");
      return;
    }

    if (!nostrManager) {
      alert("Connection error: unable to verify payment.");
      setLoading(false);
      return;
    }

    if (product.price === undefined || product.price <= 0) {
      alert("Could not determine a valid price. Cannot Zap.");
      return;
    }
    const productPrice = product.price;

    setLoading(true);
    setStatus("Finding seller address...");
    try {
      const { lightningAddress: ln, zapRecipientPubkey } =
        await getSellerZapContext(nostrManager, product.pubkey);

      originalWebLN = (window as any).webln;
      const nwcString = unlockedNWCString
        ? unlockedNWCString
        : hasStoredConnection
          ? await ensureUnlocked?.()
          : null;
      if (nwcString) {
        const nwcProvider = new NostrWebLNProvider({
          nostrWalletConnectUrl: nwcString,
        });
        await nwcProvider.enable();
        (window as any).webln = nwcProvider;
      } else if (typeof (window as any).webln !== "undefined") {
        await (window as any).webln.enable();
      } else {
        throw new Error(
          "No wallet connected. Please connect a wallet in Settings."
        );
      }

      setStatus("Encrypting shipping info...");
      const ephemeralPrivBytes = generateSecretKey();
      const ephemeralPubHex = getPublicKey(ephemeralPrivBytes);

      const orderId = crypto.randomUUID();
      // Build and sign the order event before payment so signer/encryption
      // failures happen before any sats leave the buyer's wallet.
      await registerOrderParticipantsOnServer(signer, orderId, product);
      const shippingMessage = JSON.stringify({
        type: "zapsnag_order",
        orderId: orderId,
        item: product.id,
        shipping: shippingInfo,
      });

      const giftWrap = await constructGiftWrappedEvent(
        userPubkey,
        product.pubkey,
        shippingMessage,
        "zapsnag-order",
        {
          isOrder: true,
          orderId: orderId,
          buyerPubkey: userPubkey,
        }
      );

      const seal = await constructMessageSeal(
        signer,
        giftWrap,
        userPubkey,
        product.pubkey
      );
      const finalEvent = await constructMessageGiftWrap(
        seal,
        ephemeralPubHex,
        ephemeralPrivBytes,
        product.pubkey
      );

      setStatus("Paying via Lightning...");

      const userRelays = getStoredRelays();
      const targetRelays =
        userRelays.length > 0
          ? userRelays
          : ["wss://relay.damus.io", "wss://nos.lol"];

      const zapArgs = {
        satoshi: productPrice,
        comment: `Order #${orderId}`,
        e: product.id,
        relays: targetRelays,
      };

      // Wallet approval and signing can outlast the sale.
      if (saleHasExpired()) return;
      const startTime = Math.floor(Date.now() / 1000);
      const response = await ln.zap(zapArgs);

      if (!response?.preimage) {
        throw new Error(
          "Payment was not confirmed (missing preimage). Please try again."
        );
      }

      storage.setJson(STORAGE_KEYS.SHIPPING_INFO, shippingInfo);

      setStatus("Sending order details...");
      try {
        await sendGiftWrappedMessageEvent(nostrManager!, finalEvent, signer);
      } catch (dmError: any) {
        console.error("Failed to send order DM after payment:", dmError);
        alert(
          `Payment went through (Order #${orderId}), but sending your order details failed: ${dmError?.message || "relay error"}. Please contact the seller with this Order ID instead of paying again.`
        );
        return;
      }

      setStatus("Verifying receipt...");
      const receiptResult = await validateZapReceipt(nostrManager, {
        productId: product.id,
        expectedRecipientPubkey: zapRecipientPubkey,
        expectedReceiptSignerPubkey: zapRecipientPubkey,
        expectedAmountSats: productPrice,
        minTimestamp: startTime,
        expectedPreimage: response.preimage,
      });

      if (receiptResult.valid) {
        alert(
          "Order Placed & Verified! Preimage: " +
            response.preimage.substring(0, 8) +
            "..."
        );
      } else {
        alert(
          "Payment sent (Preimage received), but receipt not found on relay yet. Order is likely successful."
        );
      }
      onClose();
    } catch (e: any) {
      console.error(e);
      alert("Order failed: " + e.message);
    } finally {
      if ((window as any).webln !== originalWebLN) {
        (window as any).webln = originalWebLN;
      }
      setLoading(false);
      setStatus("");
    }
  };

  const isValid =
    shippingInfo.name &&
    shippingInfo.address &&
    shippingInfo.city &&
    shippingInfo.zip &&
    shippingInfo.country;

  // Inventory Logic
  const hasQuantityLimit = product.quantity && product.quantity > 0;
  const isSoldOut = hasQuantityLimit ? soldCount >= product.quantity! : false;
  const remaining = hasQuantityLimit ? product.quantity! - soldCount : null;

  return (
    <>
      <Button
        className={`${SHOPSTRBUTTONCLASSNAMES} w-full text-lg font-bold disabled:opacity-50`}
        onClick={onOpen}
        startContent={
          !expired && !isSoldOut ? <BoltIcon className="h-6 w-6" /> : null
        }
        isDisabled={expired || isSoldOut || isCheckingInventory}
      >
        {expired
          ? "Sale expired"
          : isCheckingInventory
            ? "Checking Stock..."
            : isSoldOut
              ? "Sold Out"
              : remaining !== null
                ? `Zap to Buy (${remaining} left)`
                : `Zap to Buy (${product.price} sats)`}
      </Button>

      <Modal isOpen={isOpen} onClose={onClose} size="2xl">
        <ModalContent>
          <ModalHeader>⚡ Zapsnag: {product.title}</ModalHeader>
          <ModalBody>
            <p className="mb-4 text-sm text-gray-500">
              Flash Sale! Enter your shipping details once, and we&apos;ll
              remember them for next time. Data is encrypted (NIP-17) and sent
              only to the seller.
            </p>

            <div className="flex flex-col gap-4">
              <Input
                label="Full Name"
                placeholder="Satoshi Nakamoto"
                value={shippingInfo.name}
                onValueChange={(v) =>
                  setShippingInfo({ ...shippingInfo, name: v })
                }
                isRequired
              />
              <Input
                label="Street Address"
                placeholder="123 Bitcoin Blvd"
                value={shippingInfo.address}
                onValueChange={(v) =>
                  setShippingInfo({ ...shippingInfo, address: v })
                }
                isRequired
              />
              <Input
                label="Apartment, Suite, Unit (Optional)"
                placeholder="Apt 4B"
                value={shippingInfo.unit}
                onValueChange={(v) =>
                  setShippingInfo({ ...shippingInfo, unit: v })
                }
              />

              <div className="flex gap-2">
                <Input
                  label="City"
                  placeholder="New York"
                  className="flex-1"
                  value={shippingInfo.city}
                  onValueChange={(v) =>
                    setShippingInfo({ ...shippingInfo, city: v })
                  }
                  isRequired
                />
                <Input
                  label="State / Province"
                  placeholder="NY"
                  className="w-1/3"
                  value={shippingInfo.state}
                  onValueChange={(v) =>
                    setShippingInfo({ ...shippingInfo, state: v })
                  }
                />
              </div>

              <div className="flex gap-2">
                <Input
                  label="Postal / Zip Code"
                  placeholder="10001"
                  className="w-1/2"
                  value={shippingInfo.zip}
                  onValueChange={(v) =>
                    setShippingInfo({ ...shippingInfo, zip: v })
                  }
                  isRequired
                />
                <Input
                  label="Country"
                  placeholder="USA"
                  className="w-1/2"
                  value={shippingInfo.country}
                  onValueChange={(v) =>
                    setShippingInfo({ ...shippingInfo, country: v })
                  }
                  isRequired
                />
              </div>
            </div>

            <div className="py-6 text-center text-xl font-bold">
              Total: {product.price} sats
            </div>

            <Button
              isLoading={loading}
              className={SHOPSTRBUTTONCLASSNAMES}
              onClick={handleBuy}
              isDisabled={expired || !isValid || loading}
            >
              {loading ? status : expired ? "Sale expired" : "Confirm & Zap"}
            </Button>
          </ModalBody>
        </ModalContent>
      </Modal>
    </>
  );
}

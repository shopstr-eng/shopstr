import { useState, type FormEvent } from "react";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { formatCurrentDateTimeLocalValue } from "@/utils/datetime-local";
import {
  parseSellerWalletMatch,
  type SellerWalletMatch,
} from "@/utils/orders/seller-wallet-matches";

export default function SellerWalletMatchModal({
  productTitle,
  initialMatch,
  reportedAmountSats,
  onSave,
  onClose,
}: {
  productTitle: string;
  initialMatch?: SellerWalletMatch;
  reportedAmountSats?: number;
  onSave: (match: SellerWalletMatch | null) => void;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(
    String(initialMatch?.amountSats ?? reportedAmountSats ?? "")
  );
  const [paymentDate, setPaymentDate] = useState(
    initialMatch?.paymentDate ?? ""
  );
  const [error, setError] = useState("");
  const today = formatCurrentDateTimeLocalValue().slice(0, 10);

  function save(match: SellerWalletMatch | null) {
    try {
      onSave(match);
    } catch {
      setError("Could not save the wallet match in this browser.");
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const match = parseSellerWalletMatch({
      amountSats: /^[0-9]+$/.test(amount) ? Number(amount) : NaN,
      paymentDate,
    });
    if (!match || paymentDate > today) {
      setError(
        "Enter a positive whole number of sats and a payment date up to today."
      );
      return;
    }
    save(match);
  }

  return (
    <Modal isOpen onClose={onClose} placement="center">
      <ModalContent>
        <form onSubmit={submit}>
          <ModalHeader>
            {initialMatch ? "Edit wallet match" : "Match wallet payment"}
          </ModalHeader>
          <ModalBody>
            <p>{productTitle}</p>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Use the amount and date you see in your wallet. Matches are saved
              in this browser for your account.
            </p>
            <label className="grid gap-1 text-sm font-medium">
              Amount received (sats)
              <input
                required
                inputMode="numeric"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                className="rounded-md border border-gray-300 bg-transparent p-2 dark:border-gray-600"
              />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              Date received
              <input
                required
                type="date"
                max={today}
                value={paymentDate}
                onChange={(event) => setPaymentDate(event.target.value)}
                className="rounded-md border border-gray-300 bg-transparent p-2 dark:border-gray-600"
              />
            </label>
            {error && (
              <p
                role="alert"
                className="text-sm text-red-600 dark:text-red-400"
              >
                {error}
              </p>
            )}
          </ModalBody>
          <ModalFooter>
            {initialMatch && (
              <Button color="danger" variant="light" onPress={() => save(null)}>
                Remove match
              </Button>
            )}
            <Button variant="flat" onPress={onClose}>
              Cancel
            </Button>
            <Button color="primary" type="submit">
              Save match
            </Button>
          </ModalFooter>
        </form>
      </ModalContent>
    </Modal>
  );
}

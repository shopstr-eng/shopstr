import { useContext, useRef, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { useTheme } from "next-themes";
import {
  BoltIcon,
  CheckCircleIcon,
  InformationCircleIcon,
  XCircleIcon,
} from "@heroicons/react/24/outline";
import {
  Button,
  Textarea,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Spinner,
} from "@heroui/react";
import {
  getLocalStorageData,
  publishProofEvent,
} from "@/utils/nostr/nostr-helper-functions";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  Keyset as MintKeyset,
  Proof,
} from "@cashu/cashu-ts";
import { safeMeltProofs } from "@/utils/cashu/melt-retry-service";
import { safeSwap } from "@/utils/cashu/swap-retry-service";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { TRANSACTION_TYPES } from "@/utils/types/types";
import { formatWithCommas } from "../utility-components/display-monetary-info";
import { CashuWalletContext } from "../../utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { NostrNIP46Signer } from "@/utils/nostr/signers/nostr-nip46-signer";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import {
  recordPendingWalletMelt,
  removePendingWalletMelt,
} from "@/utils/payments/pending-wallet-melts";

// Invoices are case-insensitive and are often shown in uppercase or with a
// "lightning:" prefix, for example when copied from a QR code.
const normalizeInvoice = (invoice: string) =>
  invoice
    .trim()
    .replace(/^lightning:/i, "")
    .toLowerCase();

const PayButton = () => {
  const [showPayModal, setShowPayModal] = useState(false);
  const [isPaid, setIsPaid] = useState(false);
  const [paymentFailed, setPaymentFailed] = useState(false);
  const [isRedeeming, setIsRedeeming] = useState(false);

  // const [totalAmount, setTotalAmount] = useState(0);
  const [feeReserveAmount, setFeeReserveAmount] = useState("");
  // Each fee lookup takes a number; only the latest one may set the fee, so a
  // slow quote for an invoice that was since replaced or cleared is dropped.
  const latestFeeRequest = useRef(0);

  const { signer } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);

  const { mints, tokens, history } = getLocalStorageData();

  const { theme } = useTheme();

  const walletContext = useContext(CashuWalletContext);

  const {
    handleSubmit: handlePaySubmit,
    control: payControl,
    reset: payReset,
  } = useForm({
    defaultValues: { invoice: "" },
  });

  const handleTogglePayModal = () => {
    payReset();
    latestFeeRequest.current += 1;
    setFeeReserveAmount("");
    setShowPayModal(!showPayModal);
  };

  const onPaySubmit = async (data: { [x: string]: string }) => {
    const invoiceString = normalizeInvoice(data["invoice"]!);
    await handlePay(invoiceString);
  };

  const calculateFee = async (input: string) => {
    const request = ++latestFeeRequest.current;
    setFeeReserveAmount("");
    const invoice = normalizeInvoice(input);
    if (invoice && /^lnbc/.test(invoice)) {
      const mint = new CashuMint(mints[0]!);
      const wallet = new CashuWallet(mint);
      await wallet.loadMint();
      const meltQuote = await wallet?.createMeltQuoteBolt11(invoice);
      if (request !== latestFeeRequest.current) return;
      if (meltQuote) {
        setFeeReserveAmount(
          formatWithCommas(meltQuote.fee_reserve.toNumber(), "sats")
        );
      } else {
        setFeeReserveAmount("");
      }
    }
  };

  const handlePay = async (invoiceString: string) => {
    setIsPaid(false);
    setPaymentFailed(false);
    setIsRedeeming(true);
    try {
      const mint = new CashuMint(mints[0]!);
      const wallet = new CashuWallet(mint);
      await wallet.loadMint();
      const mintKeySetIds = await wallet.keyChain.getKeysets();
      const filteredProofs = tokens.filter((p: Proof) =>
        mintKeySetIds.some((keyset: MintKeyset) => keyset.id === p.id)
      ) as Proof[];
      const meltQuote = await wallet.createMeltQuoteBolt11(invoiceString);
      const meltQuoteTotal =
        meltQuote.amount.toNumber() + meltQuote.fee_reserve.toNumber();
      const ownerPubkey = await signer!.getPubKey();
      if (!ownerPubkey) throw new Error("Signer returned no pubkey");
      const swapOutcome = await safeSwap(
        wallet,
        meltQuoteTotal,
        filteredProofs,
        { sendConfig: { includeFees: true } }
      );
      if (swapOutcome.status !== "swapped") {
        throw new Error(
          swapOutcome.errorMessage ??
            `Pre-melt swap did not complete (${swapOutcome.status})`
        );
      }
      const { keep, send } = swapOutcome;
      // Inputs for this mint are spent at the mint after a successful swap.
      // Keep proofs for other mints/keysets; never leave the spent inputs in
      // local storage after this point.
      const proofsOutsideMint = tokens.filter(
        (p: Proof) =>
          !mintKeySetIds.some((keyset: MintKeyset) => keyset.id === p.id)
      ) as Proof[];
      const deletedEventIds = [
        ...new Set([
          ...walletContext.proofEvents
            .filter((event) =>
              event.proofs.some((proof: Proof) =>
                filteredProofs.some(
                  (filteredProof) => filteredProof.secret === proof.secret
                )
              )
            )
            .map((event) => event.id),
          ...walletContext.proofEvents
            .filter((event) =>
              event.proofs.some((proof: Proof) =>
                keep.some((keepProof) => keepProof.secret === proof.secret)
              )
            )
            .map((event) => event.id),
          ...walletContext.proofEvents
            .filter((event) =>
              event.proofs.some((proof: Proof) =>
                send.some((sendProof) => sendProof.secret === proof.secret)
              )
            )
            .map((event) => event.id),
        ]),
      ];
      // Persist swap outputs immediately before melting so a tab close or crash
      // mid-melt cannot lose keep (rest of wallet on this mint) or send (#923).
      storage.setJson(STORAGE_KEYS.TOKENS, [
        ...proofsOutsideMint,
        ...keep,
        ...send,
      ]);
      let preMeltRecorded = false;
      try {
        recordPendingWalletMelt({
          meltQuoteId: meltQuote.quote,
          mintUrl: mints[0]!,
          invoice: invoiceString,
          ownerPubkey,
          status: "pending",
          recoverableProofs: keep,
          quarantinedProofs: send,
          errorMessage: "Lightning payment in flight",
        });
        preMeltRecorded = true;
        storage.setJson(STORAGE_KEYS.TOKENS, [...proofsOutsideMint, ...keep]);
      } catch (recordErr) {
        console.warn(
          "[pay-button] failed to persist pre-melt record; keeping send proofs in wallet:",
          recordErr
        );
      }

      const meltOutcome = await safeMeltProofs(wallet, meltQuote, send);
      if (meltOutcome.status === "unpaid") {
        // Mint never accepted the melt; swap outputs are still unspent.
        // Persist keep+send over the spent inputs so a later prune cannot
        // wipe the wallet down to empty (#700).
        const restoredProofs = [...proofsOutsideMint, ...keep, ...send];
        storage.setJson(STORAGE_KEYS.TOKENS, restoredProofs);
        if (preMeltRecorded) {
          try {
            removePendingWalletMelt(meltQuote.quote);
          } catch (removeErr) {
            console.warn(
              "[pay-button] failed to clear unpaid melt record:",
              removeErr
            );
          }
        }
        await publishProofEvent(
          nostr!,
          signer!,
          mints[0]!,
          [...keep, ...send],
          "in",
          sumProofAmounts([...keep, ...send]).toString(),
          deletedEventIds
        );
        throw new Error(
          meltOutcome.errorMessage ?? "Melt failed; payment not sent"
        );
      }
      if (
        meltOutcome.status === "pending" ||
        meltOutcome.status === "unknown"
      ) {
        // Keep change is spendable; quarantine `send` until the quote
        // resolves. Retain send in TOKENS unless the pending record is durable.
        storage.setJson(STORAGE_KEYS.TOKENS, [
          ...proofsOutsideMint,
          ...keep,
          ...send,
        ]);
        recordPendingWalletMelt({
          meltQuoteId: meltOutcome.meltQuote.quote,
          mintUrl: mints[0]!,
          invoice: invoiceString,
          ownerPubkey,
          status: meltOutcome.status,
          recoverableProofs: keep,
          quarantinedProofs: send,
          errorMessage: meltOutcome.errorMessage ?? "Melt outcome ambiguous",
        });
        // Once the pending melt record is durable, remove quarantined proofs
        // from the spendable token set while retaining them in the record.
        storage.setJson(STORAGE_KEYS.TOKENS, [...proofsOutsideMint, ...keep]);
        if (keep.length > 0) {
          await publishProofEvent(
            nostr!,
            signer!,
            mints[0]!,
            keep,
            "in",
            sumProofAmounts(keep).toString(),
            deletedEventIds
          );
        }
        throw new Error(meltOutcome.errorMessage ?? "Melt outcome ambiguous");
      }
      const changeProofs = [...keep, ...meltOutcome.changeProofs];
      const changeAmount =
        Array.isArray(changeProofs) && changeProofs.length > 0
          ? sumProofAmounts(changeProofs)
          : 0;
      const remainingProofs = tokens.filter(
        (p: Proof) =>
          !mintKeySetIds?.some((keysetId: MintKeyset) => keysetId.id === p.id)
      ) as Proof[];
      let proofArray;
      if (changeAmount >= 1 && changeProofs) {
        proofArray = [...remainingProofs, ...changeProofs];
      } else {
        proofArray = [...remainingProofs];
      }
      storage.setJson(STORAGE_KEYS.TOKENS, proofArray);
      if (preMeltRecorded) {
        try {
          removePendingWalletMelt(meltQuote.quote);
        } catch (removeErr) {
          console.warn(
            "[pay-button] failed to clear completed melt record:",
            removeErr
          );
        }
      }
      const filteredTokenAmount = sumProofAmounts(filteredProofs);
      const transactionAmount = filteredTokenAmount - changeAmount;
      storage.setJson(STORAGE_KEYS.HISTORY, [
        {
          type: TRANSACTION_TYPES.LIGHTNING_PAY,
          amount: transactionAmount,
          date: Math.floor(Date.now() / 1000),
        },
        ...history,
      ]);
      await publishProofEvent(
        nostr!,
        signer!,
        mints[0]!,
        changeProofs && changeProofs.length >= 1 ? changeProofs : [],
        "out",
        transactionAmount.toString(),
        deletedEventIds
      );
      setIsPaid(true);
      setIsRedeeming(false);
      handleTogglePayModal();
    } catch {
      setPaymentFailed(true);
      setIsRedeeming(false);
    }
  };

  return (
    <div>
      <Button
        className={SHOPSTRBUTTONCLASSNAMES + " m-2"}
        onClick={() => setShowPayModal(!showPayModal)}
        startContent={
          <BoltIcon className="h-6 w-6 hover:text-yellow-500 dark:hover:text-purple-500" />
        }
      >
        Pay
      </Button>
      <Modal
        backdrop="blur"
        isOpen={showPayModal}
        onClose={handleTogglePayModal}
        classNames={{
          body: "py-6",
          backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
          // base: "border-[#292f46] bg-[#19172c] dark:bg-[#19172c] text-[#a8b0d3]",
          header: "border-b-[1px] border-[#292f46]",
          footer: "border-t-[1px] border-[#292f46]",
          closeButton: "hover:bg-black/5 active:bg-white/10",
        }}
        scrollBehavior={"outside"}
        size="2xl"
      >
        <ModalContent>
          <ModalHeader className="text-light-text dark:text-dark-text flex flex-col gap-1">
            Pay Lightning Invoice
          </ModalHeader>
          <form onSubmit={handlePaySubmit(onPaySubmit)}>
            <ModalBody>
              <Controller
                name="invoice"
                control={payControl}
                rules={{
                  required: "A Lightning invoice is required.",
                  validate: (value) => {
                    return (
                      /^lnbc/.test(normalizeInvoice(value)) ||
                      "The lightning invoice must start with 'lnbc'."
                    );
                  },
                }}
                render={({
                  field: { onChange, onBlur, value },
                  fieldState: { error },
                }) => {
                  const isErrored = error !== undefined;
                  const errorMessage: string = error?.message
                    ? error.message
                    : "";
                  return (
                    <>
                      <Textarea
                        className="text-light-text dark:text-dark-text"
                        autoFocus
                        variant="bordered"
                        fullWidth={true}
                        label="Lightning invoice"
                        labelPlacement="inside"
                        isInvalid={isErrored}
                        errorMessage={errorMessage}
                        onChange={async (e) => {
                          const newValue = e.target.value;
                          onChange(newValue);
                          await calculateFee(newValue).catch(() => {});
                        }}
                        onBlur={onBlur} // notify when input is touched/blur
                        value={value}
                      />
                      {feeReserveAmount && (
                        <div className="text-light-text dark:text-dark-text mt-2 text-left">
                          Fee Reserve: {feeReserveAmount}
                        </div>
                      )}
                      {/* {totalAmount && totalAmount >= 1 && (
                        <div className="mt-2 text-right text-light-text dark:text-dark-text">
                          Total Amount: {totalAmount} sats
                        </div>
                      )} */}
                    </>
                  );
                }}
              />
              {signer instanceof NostrNIP46Signer && (
                <div className="mx-4 my-2 flex items-center justify-center text-center">
                  <InformationCircleIcon className="text-light-text dark:text-dark-text h-6 w-6" />
                  <p className="text-light-text dark:text-dark-text ml-2 text-xs">
                    If the invoice payment is taking a while to be confirmed,
                    make sure to check your bunker application to approve the
                    transaction events.
                  </p>
                </div>
              )}
            </ModalBody>

            {paymentFailed ? (
              <>
                <Modal
                  backdrop="blur"
                  isOpen={paymentFailed}
                  onClose={() => setPaymentFailed(false)}
                  // className="bg-light-fg dark:bg-dark-fg text-black dark:text-white"
                  classNames={{
                    body: "py-6 ",
                    backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
                    header: "border-b-[1px] border-[#292f46]",
                    footer: "border-t-[1px] border-[#292f46]",
                    closeButton: "hover:bg-black/5 active:bg-white/10",
                  }}
                  isDismissable={true}
                  scrollBehavior={"normal"}
                  placement={"center"}
                  size="2xl"
                >
                  <ModalContent>
                    <ModalHeader className="text-light-text dark:text-dark-text flex items-center justify-center">
                      <XCircleIcon className="h-6 w-6 text-red-500" />
                      <div className="ml-2">Payment failed!</div>
                    </ModalHeader>
                    <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                      <div className="flex items-center justify-center">
                        No routes could be found, or you don&apos;t have enough
                        funds. Please try again with a new invoice, or change
                        your mint in settings.
                      </div>
                    </ModalBody>
                  </ModalContent>
                </Modal>
              </>
            ) : null}

            {isPaid ? (
              <>
                <Modal
                  backdrop="blur"
                  isOpen={isPaid}
                  onClose={() => setIsPaid(false)}
                  // className="bg-light-fg dark:bg-dark-fg text-black dark:text-white"
                  classNames={{
                    body: "py-6 ",
                    backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
                    header: "border-b-[1px] border-[#292f46]",
                    footer: "border-t-[1px] border-[#292f46]",
                    closeButton: "hover:bg-black/5 active:bg-white/10",
                  }}
                  isDismissable={true}
                  scrollBehavior={"normal"}
                  placement={"center"}
                  size="2xl"
                >
                  <ModalContent>
                    <ModalHeader className="text-light-text dark:text-dark-text flex items-center justify-center">
                      <CheckCircleIcon className="h-6 w-6 text-green-500" />
                      <div className="ml-2">Invoice successfully paid!</div>
                    </ModalHeader>
                    <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                      <div className="flex items-center justify-center">
                        Check your external Lightning wallet for your sats.
                      </div>
                    </ModalBody>
                  </ModalContent>
                </Modal>
              </>
            ) : null}

            <ModalFooter>
              <Button
                color="danger"
                variant="light"
                onClick={handleTogglePayModal}
              >
                Cancel
              </Button>

              <Button className={SHOPSTRBUTTONCLASSNAMES} type="submit">
                {isRedeeming ? (
                  <>
                    {theme === "dark" ? (
                      <Spinner size={"sm"} color="warning" />
                    ) : (
                      <Spinner size={"sm"} color="secondary" />
                    )}
                  </>
                ) : (
                  <>Pay</>
                )}
              </Button>
            </ModalFooter>
          </form>
        </ModalContent>
      </Modal>
    </div>
  );
};

export default PayButton;

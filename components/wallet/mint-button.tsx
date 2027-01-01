import { useContext, useState, useEffect, useRef } from "react";
import { useForm, Controller } from "react-hook-form";
import {
  BanknotesIcon,
  CheckIcon,
  ClipboardIcon,
  InformationCircleIcon,
} from "@heroicons/react/24/outline";
import {
  Card,
  CardBody,
  CardHeader,
  Divider,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Image,
  Input,
} from "@heroui/react";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import {
  getLocalStorageData,
  publishProofEvent,
} from "@/utils/nostr/nostr-helper-functions";
import type { Proof, Wallet as CashuWallet } from "@cashu/cashu-ts";
import QRCode from "qrcode";
import FailureModal from "@/components/utility-components/failure-modal";
import SuccessModal from "@/components/utility-components/success-modal";
import { TRANSACTION_TYPES } from "@/utils/types/types";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { NostrNIP46Signer } from "@/utils/nostr/signers/nostr-nip46-signer";
import {
  MintOperationError,
  withMintRetry,
} from "@/utils/cashu/mint-retry-service";
import { MintQuoteIssuedError } from "@/utils/cashu/claim-mint-quote";
import { createCashuWallet } from "@/utils/cashu/wallet-seed";
import { CashuWalletContext } from "@/utils/context/context";
import { toCashuMintAmountSats } from "@/utils/cashu/payment-amount";
import { getUniqueProofs } from "@/utils/nostr/fetch-service";
import {
  claimPendingMintQuote,
  markMintQuoteClaimed,
  markMintQuotePaid,
  recordPendingMintQuote,
  requestMintRecovery,
  updatePendingMintQuote,
} from "@/utils/cashu/pending-mint-operations";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { useCopyToClipboard } from "@/utils/hooks/useCopyToClipboard";

const MintButton = () => {
  const [showMintModal, setShowMintModal] = useState(false);
  const [showInvoiceCard, setShowInvoiceCard] = useState(false);

  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [qrCodeUrl, setQrCodeUrl] = useState<string | null>(null);
  const [invoice, setInvoice] = useState("");
  const { copied: copiedToClipboard, copy: copyToClipboard } =
    useCopyToClipboard();

  const [showFailureModal, setShowFailureModal] = useState(false);
  const [failureText, setFailureText] = useState("");
  const [showWalletLoadingModal, setShowWalletLoadingModal] = useState(false);

  const { signer } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);
  const walletContext = useContext(CashuWalletContext);
  // The invoice can be paid long after the click, so read the key when it is
  // needed and not when the button was pressed.
  const walletContextRef = useRef(walletContext);
  useEffect(() => {
    walletContextRef.current = walletContext;
  }, [walletContext]);

  const { mints } = getLocalStorageData();

  const {
    handleSubmit: handleMintSubmit,
    control: mintControl,
    reset: mintReset,
  } = useForm();

  const handleToggleMintModal = () => {
    mintReset();
    setPaymentConfirmed(false);
    setShowMintModal(!showMintModal);
    setShowInvoiceCard(false);
  };

  const onMintSubmit = async (data: { [x: string]: number }) => {
    const numSats = data["sats"];
    setShowInvoiceCard(true);
    await handleMint(numSats!);
  };

  const handleMint = async (numSats: number) => {
    const invoiceAmount = toCashuMintAmountSats(numSats);
    const mintUrl = mints[0]!;
    let wallet: CashuWallet;
    let pr: string;
    let hash: string;
    try {
      wallet = createCashuWallet(mintUrl);
      await wallet.loadMint();

      ({ request: pr, quote: hash } = await withMintRetry(
        () => wallet.createMintQuoteBolt11(invoiceAmount),
        { maxAttempts: 4, perAttemptTimeoutMs: 15000, totalTimeoutMs: 60000 }
      ));
    } catch (error) {
      // No quote means nothing to pay or recover, so just tell the user.
      console.warn("Mint quote request failed:", error);
      setShowInvoiceCard(false);
      setFailureText(
        "Failed to get a lightning invoice from your mint! Change your mint in settings and/or please try again."
      );
      setShowFailureModal(true);
      return;
    }

    // Record the pending quote durably so a tab close / network failure
    // between "invoice paid" and "proofs minted" can be recovered on next boot.
    recordPendingMintQuote({
      quoteId: hash,
      mintUrl,
      amount: invoiceAmount,
      invoice: pr,
    });

    setInvoice(pr);

    QRCode.toDataURL(pr)
      .then((url: string) => {
        setQrCodeUrl(url);
      })
      .catch((err: unknown) => {
        console.error("ERROR", err);
      });

    if (typeof window.webln !== "undefined") {
      try {
        await window.webln.enable();
        const isEnabled = await window.webln.isEnabled();
        if (!isEnabled) {
          throw new Error("WebLN is not enabled");
        }
        try {
          const res = await window.webln.sendPayment(pr);
          if (!res) {
            throw new Error("Payment failed");
          }
        } catch (e) {
          console.error(e);
        }
      } catch (e) {
        console.error(e);
      }
    }
    await invoiceHasBeenPaid(wallet, mintUrl, invoiceAmount, hash);
  };

  /**
   * Poll the mint until the invoice is paid, then claim proofs with bounded
   * retries. Network/timeout failures during the claim step leave a durable
   * pending record so the boot-time recovery hook can finish the claim later.
   */
  async function invoiceHasBeenPaid(
    wallet: CashuWallet,
    mintUrl: string,
    invoiceAmount: number,
    hash: string
  ) {
    const pollMaxRounds = 30; // ~1 minute of UNPAID polling
    let roundsConsumed = 0;
    let claimDone = false;

    while (roundsConsumed < pollMaxRounds && !claimDone) {
      let quoteState:
        Awaited<ReturnType<typeof wallet.checkMintQuoteBolt11>> | undefined;
      try {
        quoteState = await withMintRetry(
          () => wallet.checkMintQuoteBolt11(hash),
          { maxAttempts: 3, perAttemptTimeoutMs: 10000, totalTimeoutMs: 25000 }
        );
      } catch (error) {
        console.warn("Invoice check warning:", error);
        const checkCause =
          error instanceof MintOperationError ? error.cause : error;
        if (error instanceof TypeError || checkCause instanceof TypeError) {
          setShowInvoiceCard(false);
          setInvoice("");
          setQrCodeUrl(null);
          setFailureText(
            "Failed to validate invoice! Change your mint in settings and/or please try again."
          );
          setShowFailureModal(true);
          return;
        }
        roundsConsumed++;
        await new Promise((resolve) => setTimeout(resolve, 2100));
        continue;
      }

      if (quoteState.state === "UNPAID") {
        roundsConsumed++;
        await new Promise((resolve) => setTimeout(resolve, 2100));
        continue;
      }

      // Money is on the mint. Mark the durable record before claiming.
      markMintQuotePaid(hash);

      const { isLoading, cashuPrivkey } = walletContextRef.current;
      if (isLoading) {
        // MintRecoveryBoot claims it with the wallet key once that is loaded.
        // It may be loaded already if this page was left in the meantime.
        requestMintRecovery();
        setShowInvoiceCard(false);
        setInvoice("");
        setQrCodeUrl(null);
        setShowWalletLoadingModal(true);
        return;
      }

      try {
        const claimWallet = createCashuWallet(mintUrl, cashuPrivkey);
        await claimWallet.loadMint();
        await claimPendingMintQuote({
          wallet: claimWallet,
          quoteId: hash,
          amount: invoiceAmount,
          cashuPrivkey,
          retry: {
            maxAttempts: 5,
            perAttemptTimeoutMs: 15000,
            totalTimeoutMs: 60000,
          },
          persist: async (proofs) => {
            const { tokens: currentTokens, history: currentHistory } =
              getLocalStorageData();
            const proofArray = getUniqueProofs([
              ...(currentTokens as Proof[]),
              ...proofs,
            ]);
            storage.setJson(STORAGE_KEYS.TOKENS, proofArray);
            storage.setJson(STORAGE_KEYS.HISTORY, [
              {
                type: TRANSACTION_TYPES.MINT,
                amount: invoiceAmount,
                date: Math.floor(Date.now() / 1000),
              },
              ...currentHistory,
            ]);
            markMintQuoteClaimed(hash);
            try {
              await publishProofEvent(
                nostr!,
                signer!,
                mintUrl,
                proofs,
                "in",
                invoiceAmount.toString()
              );
            } catch (publishError) {
              console.warn(
                "Proof event publish failed; tokens are safe in localStorage:",
                publishError
              );
            }
          },
        });
        setPaymentConfirmed(true);
        setQrCodeUrl(null);
        setTimeout(() => {
          handleToggleMintModal();
        }, 1900);
        claimDone = true;
        break;
      } catch (mintError) {
        const cause =
          mintError instanceof MintOperationError ? mintError.cause : mintError;
        const message =
          cause instanceof Error
            ? cause.message
            : mintError instanceof Error
              ? mintError.message
              : String(mintError);

        if (mintError instanceof MintQuoteIssuedError) {
          // Mint already issued these proofs and we have no record of receiving
          // them — funds are unrecoverable client-side.
          updatePendingMintQuote(hash, {
            status: "failed_terminal",
            lastErrorMessage: message,
          });
          setPaymentConfirmed(true);
          setQrCodeUrl(null);
          setFailureText(
            "Payment was received but your connection dropped! Please check your wallet balance."
          );
          setShowFailureModal(true);
          setTimeout(() => {
            handleToggleMintModal();
          }, 1900);
          return;
        }

        // Transient claim failure. Pending record is preserved so the
        // boot-time recovery hook can finish the claim on next visit.
        console.warn("Mint claim failed; will retry on next session:", message);
        setShowInvoiceCard(false);
        setInvoice("");
        setQrCodeUrl(null);
        setFailureText(
          "Payment received but the mint is unreachable. We'll automatically retry the claim the next time you open the app."
        );
        setShowFailureModal(true);
        return;
      }
    }

    if (!claimDone) {
      setShowInvoiceCard(false);
      setInvoice("");
      setQrCodeUrl(null);
      setFailureText(
        "Payment timed out! Please check your wallet balance or try again."
      );
      setShowFailureModal(true);
    }
  }

  const handleCopyInvoice = () => {
    void copyToClipboard(invoice);
  };

  return (
    <div>
      <Button
        className={SHOPSTRBUTTONCLASSNAMES + " m-2"}
        onClick={() => setShowMintModal(!showMintModal)}
        startContent={
          <BanknotesIcon className="h-6 w-6 hover:text-yellow-500 dark:hover:text-purple-500" />
        }
      >
        Mint
      </Button>
      <Modal
        backdrop="blur"
        isOpen={showMintModal}
        onClose={handleToggleMintModal}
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
            Mint Tokens
          </ModalHeader>
          <form onSubmit={handleMintSubmit(onMintSubmit)}>
            <ModalBody>
              <Controller
                name="sats"
                control={mintControl}
                rules={{
                  required: "A whole number is required.",
                  maxLength: {
                    value: 500,
                    message: "This input exceed maxLength of 500.",
                  },
                  validate: (value) =>
                    /^\d+$/.test(value) || "Please enter a whole number.",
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
                    <Input
                      className="text-light-text dark:text-dark-text"
                      autoFocus
                      variant="bordered"
                      fullWidth={true}
                      label="Token amount in sats"
                      labelPlacement="inside"
                      isInvalid={isErrored}
                      errorMessage={errorMessage}
                      // controller props
                      onChange={onChange} // send value to hook form
                      onBlur={onBlur} // notify when input is touched/blur
                      value={value}
                    />
                  );
                }}
              />
              {signer instanceof NostrNIP46Signer && (
                <div className="mx-4 my-2 flex items-center justify-center text-center">
                  <InformationCircleIcon className="text-light-text dark:text-dark-text h-6 w-6" />
                  <p className="text-light-text dark:text-dark-text ml-2 text-xs">
                    If the token is taking a while to be minted, make sure to
                    check your bunker application to approve the transaction
                    events.
                  </p>
                </div>
              )}
              {showInvoiceCard && (
                <Card className="mt-3 max-w-[700px]">
                  <CardHeader className="flex justify-center gap-3">
                    <span className="text-xl font-bold">Lightning Invoice</span>
                  </CardHeader>
                  <Divider />
                  <CardBody className="flex flex-col items-center">
                    {!paymentConfirmed ? (
                      <div className="flex flex-col items-center justify-center">
                        {qrCodeUrl ? (
                          <>
                            <Image
                              alt="Lightning invoice"
                              className="object-cover"
                              src={qrCodeUrl}
                            />
                            <div className="flex items-center justify-center">
                              <p className="text-center">
                                {invoice.length > 30
                                  ? `${invoice.substring(
                                      0,
                                      10
                                    )}...${invoice.substring(
                                      invoice.length - 10,
                                      invoice.length
                                    )}`
                                  : invoice}
                              </p>
                              <ClipboardIcon
                                onClick={handleCopyInvoice}
                                className={`text-light-text dark:text-dark-text ml-2 h-4 w-4 cursor-pointer ${
                                  copiedToClipboard ? "hidden" : ""
                                }`}
                              />
                              <CheckIcon
                                className={`text-light-text dark:text-dark-text ml-2 h-4 w-4 cursor-pointer ${
                                  copiedToClipboard ? "" : "hidden"
                                }`}
                              />
                            </div>
                          </>
                        ) : (
                          <div>
                            <p>Waiting for lightning invoice...</p>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center">
                        <h3 className="mt-3 text-center text-lg leading-6 font-medium text-gray-900">
                          Payment confirmed!
                        </h3>
                        <Image
                          alt="Payment Confirmed"
                          className="object-cover"
                          src="../../payment-confirmed.gif"
                          width={350}
                        />
                      </div>
                    )}
                  </CardBody>
                </Card>
              )}
            </ModalBody>

            <ModalFooter>
              <Button
                color="danger"
                variant="light"
                onClick={handleToggleMintModal}
              >
                Cancel
              </Button>

              <Button className={SHOPSTRBUTTONCLASSNAMES} type="submit">
                Mint
              </Button>
            </ModalFooter>
          </form>
        </ModalContent>
      </Modal>
      <FailureModal
        bodyText={failureText}
        isOpen={showFailureModal}
        onClose={() => {
          setShowFailureModal(false);
          setFailureText("");
        }}
      />
      <SuccessModal
        bodyText="Payment received! Your wallet is still loading, the sats will be added as soon as it's done."
        isOpen={showWalletLoadingModal}
        onClose={() => setShowWalletLoadingModal(false)}
      />
    </div>
  );
};

export default MintButton;

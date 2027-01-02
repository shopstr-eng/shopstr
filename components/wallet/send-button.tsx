import { useContext, useEffect, useRef, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import {
  ArrowUpTrayIcon,
  ClipboardIcon,
  CheckIcon,
  CheckCircleIcon,
  InformationCircleIcon,
  XCircleIcon,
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
  Input,
} from "@heroui/react";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import {
  getStoredMints,
  publishProofEvent,
} from "@/utils/nostr/nostr-helper-functions";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { TRANSACTION_TYPES } from "@/utils/types/types";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  getEncodedToken,
  Keyset as MintKeyset,
  Proof,
} from "@cashu/cashu-ts";
import { safeSwap } from "@/utils/cashu/swap-retry-service";
import {
  dedupeProofs,
  getPendingWalletSwaps,
  proofKey,
  reconcilePendingWalletSwaps,
  type ReconcileWalletSwapsResult,
  recordPendingWalletSwap,
} from "@/utils/cashu/pending-wallet-swaps";
import { CashuWalletContext } from "../../utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { NostrNIP46Signer } from "@/utils/nostr/signers/nostr-nip46-signer";
import { useCopyToClipboard } from "@/utils/hooks/useCopyToClipboard";

const INSUFFICIENT_FUNDS_MESSAGE =
  "You don't have enough funds to send. Please try again with a new amount, or change your mint in settings.";
const QUARANTINED_SWAP_MESSAGE =
  "Swap outcome was uncertain while contacting the mint. Affected proofs have been safely quarantined; reopen Send to re-check their status.";

function sumProofSats(proofs: Proof[]): number {
  return proofs.reduce((sum, p) => {
    const n = Number(p.amount ?? 0);
    return sum + (Number.isFinite(n) ? n : 0);
  }, 0);
}

function isInsufficientBalanceError(message?: string): boolean {
  if (!message) return false;
  const lowered = message.toLowerCase();
  return (
    lowered.includes("insufficient") ||
    lowered.includes("not enough") ||
    lowered.includes("no proofs")
  );
}

function replaceWalletProofs(
  spentProofs: Proof[],
  nextProofs: Proof[] = []
): Proof[] {
  const spentKeys = new Set(
    spentProofs
      .map((proof) => proofKey(proof))
      .filter((key): key is string => Boolean(key))
  );
  const spentSet = new Set(spentProofs);
  const latestTokens = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
  const remainingProofs = latestTokens.filter((proof) => {
    const key = proofKey(proof);
    return key ? !spentKeys.has(key) : !spentSet.has(proof);
  });
  return nextProofs.length > 0
    ? dedupeProofs([...remainingProofs, ...nextProofs])
    : remainingProofs;
}

const formatReconcileNotice = (outcome: ReconcileWalletSwapsResult): string => {
  const parts: string[] = [];
  if (outcome.restored > 0) {
    parts.push(
      `Recovered ${outcome.restored} unspent proof(s) from an interrupted send.`
    );
  }
  if (outcome.recoveredOutputs > 0) {
    parts.push(
      `Recovered ${outcome.recoveredOutputSats} sats from completed swap outputs on the mint.`
    );
  }
  if (outcome.spentUnrecovered > 0) {
    parts.push(
      `Mint already marked ${outcome.spentUnrecoveredSats} sats as spent before swap outputs arrived; see Pending Swaps on the Wallet page.`
    );
  }
  if (outcome.keptPending > 0) {
    parts.push(
      "A previous send is still awaiting mint confirmation and remains quarantined."
    );
  }
  return parts.join(" ");
};

const SendButton = () => {
  const [showSendModal, setShowSendModal] = useState(false);
  const [showTokenCard, setShowTokenCard] = useState(false);
  const [newToken, setNewToken] = useState("");
  const { copied: copiedToClipboard, copy: copyToClipboard } =
    useCopyToClipboard();
  const [sendFailed, setSendFailed] = useState(false);
  const [sendErrorMessage, setSendErrorMessage] = useState("");
  const [reconcileNotice, setReconcileNotice] = useState("");
  const [isSending, setIsSending] = useState(false);
  const sendingRef = useRef(false);

  const walletContext = useContext(CashuWalletContext);

  const { signer, pubkey } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);

  const {
    handleSubmit: handleSendSubmit,
    control: sendControl,
    reset: sendReset,
  } = useForm({
    defaultValues: {
      sats: "",
    },
  });

  useEffect(() => {
    if (!showSendModal || sendingRef.current) return;
    const activeSwaps = getPendingWalletSwaps().filter(
      (r) => r.status !== "spent_unrecovered"
    );
    if (activeSwaps.length === 0) return;

    let cancelled = false;
    (async () => {
      try {
        const mints = getStoredMints();
        const activeMint = mints[0];
        if (!activeMint) return;
        const ownerPubkey = pubkey || (await signer?.getPubKey?.()) || "";
        if (
          cancelled ||
          sendingRef.current ||
          !ownerPubkey ||
          getPendingWalletSwaps({ ownerPubkey, mintUrl: activeMint }).filter(
            (r) => r.status !== "spent_unrecovered"
          ).length === 0
        ) {
          return;
        }
        const wallet = new CashuWallet(new CashuMint(activeMint));
        await wallet.loadMint();
        if (cancelled || sendingRef.current) return;
        const outcome = await reconcilePendingWalletSwaps({
          ownerPubkey,
          mintUrl: activeMint,
          wallet,
        });
        if (cancelled || sendingRef.current) return;
        const notice = formatReconcileNotice(outcome);
        if (notice) setReconcileNotice(notice);
      } catch {
        // Keep quarantined records intact for retry on next open or send.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [showSendModal, pubkey, signer]);

  const openSendModal = () => {
    sendReset();
    setShowTokenCard(false);
    setSendFailed(false);
    setSendErrorMessage("");
    setReconcileNotice("");
    setNewToken("");
    setShowSendModal(true);
  };

  const closeSendModal = () => {
    if (sendingRef.current) return;
    sendReset();
    setShowSendModal(false);
    setShowTokenCard(false);
    setSendFailed(false);
    setSendErrorMessage("");
    setReconcileNotice("");
    setNewToken("");
  };

  const onSendSubmit = async (data: { sats: string }) => {
    const numSats = parseInt(data.sats, 10);
    // Add a check to ensure parsing was successful before proceeding
    if (isNaN(numSats) || numSats <= 0) return;
    await handleSend(numSats!);
  };

  const handleSend = async (numSats: number) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setIsSending(true);
    setSendFailed(false);
    setSendErrorMessage("");
    try {
      const mints = getStoredMints();
      const activeMint = mints[0];
      if (!activeMint) {
        setSendErrorMessage(
          "No active Cashu mint configured. Please select a mint in settings and try again."
        );
        setSendFailed(true);
        return;
      }
      const mint = new CashuMint(activeMint);
      const wallet = new CashuWallet(mint);
      await wallet.loadMint();

      if (
        getPendingWalletSwaps({ mintUrl: activeMint }).some(
          (r) => r.status !== "spent_unrecovered"
        )
      ) {
        const ownerPubkey = pubkey || (await signer?.getPubKey?.()) || "";
        if (
          ownerPubkey &&
          getPendingWalletSwaps({ ownerPubkey, mintUrl: activeMint }).some(
            (r) => r.status !== "spent_unrecovered"
          )
        ) {
          const outcome = await reconcilePendingWalletSwaps({
            ownerPubkey,
            mintUrl: activeMint,
            wallet,
          });
          const notice = formatReconcileNotice(outcome);
          if (notice) setReconcileNotice(notice);
        }
      }

      const mintKeySetIds = await wallet.keyChain.getKeysets();
      const currentTokens = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
      const filteredProofs = currentTokens.filter((p: Proof) =>
        mintKeySetIds?.some((keysetId: MintKeyset) => keysetId.id === p.id)
      );
      const sendTotal = numSats;
      const swapOutcome = await safeSwap(wallet, sendTotal, filteredProofs, {
        sendConfig: { includeFees: true },
      });

      const usedInputs =
        swapOutcome.selectedInputs && swapOutcome.selectedInputs.length > 0
          ? swapOutcome.selectedInputs
          : filteredProofs;

      if (swapOutcome.status === "unknown") {
        if (usedInputs.length > 0) {
          const ownerPubkey = pubkey || (await signer?.getPubKey?.()) || "";
          if (!ownerPubkey) {
            setSendErrorMessage(
              "Swap outcome was uncertain and no account public key was available to quarantine proofs safely."
            );
            setSendFailed(true);
            return;
          }
          // Persist quarantine record BEFORE removing selected inputs from TOKENS
          // so a storage write failure cannot drop proof records.
          recordPendingWalletSwap({
            mintUrl: activeMint,
            amount: sendTotal,
            ownerPubkey,
            quarantinedProofs: usedInputs,
            pendingOutputs: swapOutcome.pendingOutputs,
            errorMessage:
              swapOutcome.errorMessage ?? "Token swap outcome ambiguous",
          });
          storage.setJson(STORAGE_KEYS.TOKENS, replaceWalletProofs(usedInputs));
          const quarantinedSats = sumProofSats(usedInputs);
          setSendErrorMessage(
            quarantinedSats > 0
              ? `Swap outcome was uncertain while contacting the mint. Affected proofs have been safely quarantined (${quarantinedSats} sats); reopen Send or check Pending Swaps on your Wallet page to recover.`
              : QUARANTINED_SWAP_MESSAGE
          );
        } else {
          setSendErrorMessage(INSUFFICIENT_FUNDS_MESSAGE);
        }
        setSendFailed(true);
        return;
      }

      if (swapOutcome.status !== "swapped") {
        setSendErrorMessage(
          isInsufficientBalanceError(swapOutcome.errorMessage) ||
            filteredProofs.length === 0
            ? INSUFFICIENT_FUNDS_MESSAGE
            : (swapOutcome.errorMessage ??
                "Could not reach the mint to complete the send. Your proofs were not spent; please try again.")
        );
        setSendFailed(true);
        return;
      }

      const { keep, send } = swapOutcome;

      const deletedEventIds = [
        ...new Set([
          ...walletContext.proofEvents
            .filter((event) =>
              event.proofs.some((proof: Proof) =>
                usedInputs.some((used) => used.secret === proof.secret)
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

      const encodedSendToken = getEncodedToken({
        mint: activeMint,
        proofs: send,
      });
      const changeProofs = keep;
      const proofArray = replaceWalletProofs(usedInputs, changeProofs);
      storage.setJson(STORAGE_KEYS.TOKENS, proofArray);
      const latestHistory = storage.getJson<any[]>(STORAGE_KEYS.HISTORY, []);
      storage.setJson(STORAGE_KEYS.HISTORY, [
        {
          type: TRANSACTION_TYPES.SEND,
          amount: numSats,
          date: Math.floor(Date.now() / 1000),
        },
        ...latestHistory,
      ]);
      setShowTokenCard(true);
      setNewToken(encodedSendToken);
      try {
        await publishProofEvent(
          nostr!,
          signer!,
          activeMint,
          changeProofs && changeProofs.length >= 1 ? changeProofs : [],
          "out",
          sendTotal.toString(),
          deletedEventIds
        );
      } catch (publishError) {
        console.warn(
          "[send-button] proof event publish failed; token and wallet state are saved locally:",
          publishError
        );
      }
    } catch (error) {
      setSendErrorMessage(
        error instanceof Error && error.message
          ? error.message
          : INSUFFICIENT_FUNDS_MESSAGE
      );
      setSendFailed(true);
    } finally {
      sendingRef.current = false;
      setIsSending(false);
    }
  };

  const handleCopyTokenString = () => {
    void copyToClipboard(newToken);
  };

  return (
    <div>
      <Button
        className={SHOPSTRBUTTONCLASSNAMES + " m-2"}
        onClick={openSendModal}
        startContent={
          <ArrowUpTrayIcon className="h-6 w-6 hover:text-yellow-500 dark:hover:text-purple-500" />
        }
      >
        Send
      </Button>
      <Modal
        backdrop="blur"
        isOpen={showSendModal}
        onClose={closeSendModal}
        isDismissable={!isSending}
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
            Send Tokens
          </ModalHeader>
          <form onSubmit={handleSendSubmit(onSendSubmit)}>
            <ModalBody>
              <Controller
                name="sats"
                control={sendControl}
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
                    If the token is taking a while to be generated, make sure to
                    check your bunker application to approve the transaction
                    events.
                  </p>
                </div>
              )}
              {reconcileNotice && (
                <div className="bg-default-100 text-light-text dark:text-dark-text rounded-medium mt-2 px-3 py-2 text-xs">
                  {reconcileNotice}
                </div>
              )}
              {sendFailed && (
                <Card className="mt-3 max-w-[700px]">
                  <CardHeader className="flex justify-center gap-3">
                    <div className="flex items-center justify-center">
                      <XCircleIcon className="h-6 w-6 text-red-500" />
                      <div className="ml-2">Send failed!</div>
                    </div>
                  </CardHeader>
                  <Divider />
                  <CardBody className="flex flex-col items-center">
                    <div className="flex flex-col items-center justify-center">
                      <p className="text-center">
                        {sendErrorMessage || INSUFFICIENT_FUNDS_MESSAGE}
                      </p>
                    </div>
                  </CardBody>
                </Card>
              )}
              {showTokenCard && (
                <Card className="mt-3 max-w-[700px]">
                  <CardHeader className="flex justify-center gap-3">
                    <div className="flex items-center justify-center">
                      <CheckCircleIcon className="h-6 w-6 text-green-500" />
                      <div className="ml-2">
                        New token string is ready to be copied and sent!
                      </div>
                    </div>
                  </CardHeader>
                  <Divider />
                  <CardBody className="flex flex-col items-center">
                    {newToken ? (
                      <div className="flex flex-col items-center justify-center">
                        <p className="break-all whitespace-break-spaces">
                          {newToken}
                        </p>
                        <ClipboardIcon
                          onClick={handleCopyTokenString}
                          className={`text-light-text dark:text-dark-text ml-2 h-6 w-6 cursor-pointer ${
                            copiedToClipboard ? "hidden" : ""
                          }`}
                        />
                        <CheckIcon
                          className={`text-light-text dark:text-dark-text ml-2 h-6 w-6 cursor-pointer ${
                            copiedToClipboard ? "" : "hidden"
                          }`}
                        />
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center">
                        <p className="text-center">
                          Waiting for token string...
                        </p>
                      </div>
                    )}
                  </CardBody>
                </Card>
              )}
            </ModalBody>

            {!newToken && (
              <>
                <ModalFooter>
                  <Button
                    color="danger"
                    variant="light"
                    onClick={closeSendModal}
                    isDisabled={isSending}
                  >
                    Cancel
                  </Button>

                  <Button
                    className={SHOPSTRBUTTONCLASSNAMES}
                    type="submit"
                    isDisabled={isSending}
                    isLoading={isSending}
                  >
                    Send
                  </Button>
                </ModalFooter>
              </>
            )}
          </form>
        </ModalContent>
      </Modal>
    </div>
  );
};

export default SendButton;

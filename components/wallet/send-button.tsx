import { useContext, useState } from "react";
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
import { CashuWalletContext } from "../../utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { NostrNIP46Signer } from "@/utils/nostr/signers/nostr-nip46-signer";
import { useCopyToClipboard } from "@/utils/hooks/useCopyToClipboard";

const proofKey = (proof: Partial<Proof>): string | undefined =>
  proof.secret || proof.C;

const dedupeProofs = (proofs: Proof[]): Proof[] => {
  const seen = new Set<string>();
  return proofs.filter((proof) => {
    const key = proofKey(proof);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const SendButton = () => {
  const [showSendModal, setShowSendModal] = useState(false);
  const [showTokenCard, setShowTokenCard] = useState(false);
  const [newToken, setNewToken] = useState("");
  const { copied: copiedToClipboard, copy: copyToClipboard } =
    useCopyToClipboard();
  const [sendFailed, setSendFailed] = useState(false);

  const walletContext = useContext(CashuWalletContext);

  const { signer } = useContext(SignerContext);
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

  const handleToggleSendModal = () => {
    sendReset();
    setShowSendModal(!showSendModal);
    setShowTokenCard(false);
    setSendFailed(false);
    setNewToken("");
  };

  const onSendSubmit = async (data: { sats: string }) => {
    const numSats = parseInt(data.sats, 10);
    // Add a check to ensure parsing was successful before proceeding
    if (isNaN(numSats) || numSats <= 0) return;
    await handleSend(numSats!);
  };

  const handleSend = async (numSats: number) => {
    setSendFailed(false);
    try {
      const mints = getStoredMints();
      const activeMint = mints[0];
      if (!activeMint) {
        throw new Error("No active Cashu mint configured.");
      }
      const mint = new CashuMint(activeMint);
      const wallet = new CashuWallet(mint);
      await wallet.loadMint();
      const mintKeySetIds = await wallet.keyChain.getKeysets();
      const currentTokens = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
      const filteredProofs = currentTokens.filter((p: Proof) =>
        mintKeySetIds?.some((keysetId: MintKeyset) => keysetId.id === p.id)
      );
      const sendTotal = numSats;
      const swapOutcome = await safeSwap(wallet, sendTotal, filteredProofs, {
        sendConfig: { includeFees: true },
      });
      if (swapOutcome.status !== "swapped") {
        throw new Error(
          swapOutcome.errorMessage ??
            `Token swap did not complete (${swapOutcome.status})`
        );
      }
      const { keep, send } = swapOutcome;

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

      const encodedSendToken = getEncodedToken({
        mint: activeMint,
        proofs: send,
      });
      setShowTokenCard(true);
      setNewToken(encodedSendToken);
      const changeProofs = keep;
      const spentKeys = new Set(
        filteredProofs
          .map((proof) => proofKey(proof))
          .filter((key): key is string => Boolean(key))
      );
      const spentSet = new Set(filteredProofs);
      const latestTokens = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
      const remainingProofs = latestTokens.filter((proof) => {
        const key = proofKey(proof);
        return key ? !spentKeys.has(key) : !spentSet.has(proof);
      });
      const proofArray =
        changeProofs && changeProofs.length >= 1
          ? dedupeProofs([...remainingProofs, ...changeProofs])
          : remainingProofs;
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
      await publishProofEvent(
        nostr!,
        signer!,
        activeMint,
        changeProofs && changeProofs.length >= 1 ? changeProofs : [],
        "out",
        sendTotal.toString(),
        deletedEventIds
      );
    } catch {
      setSendFailed(true);
    }
  };

  const handleCopyTokenString = () => {
    void copyToClipboard(newToken);
  };

  return (
    <div>
      <Button
        className={SHOPSTRBUTTONCLASSNAMES + " m-2"}
        onClick={() => setShowSendModal(!showSendModal)}
        startContent={
          <ArrowUpTrayIcon className="h-6 w-6 hover:text-yellow-500 dark:hover:text-purple-500" />
        }
      >
        Send
      </Button>
      <Modal
        backdrop="blur"
        isOpen={showSendModal}
        onClose={handleToggleSendModal}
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
                        You don&apos;t have enough funds to send. Please try
                        again with a new amount, or change your mint in
                        settings.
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
                    onClick={handleToggleSendModal}
                  >
                    Cancel
                  </Button>

                  <Button className={SHOPSTRBUTTONCLASSNAMES} type="submit">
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

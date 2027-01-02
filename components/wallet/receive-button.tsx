import { useContext, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import {
  ArrowDownTrayIcon,
  CheckCircleIcon,
  InformationCircleIcon,
  XCircleIcon,
} from "@heroicons/react/24/outline";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Textarea,
} from "@heroui/react";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import {
  getLocalStorageData,
  publishProofEvent,
  publishWalletEvent,
} from "@/utils/nostr/nostr-helper-functions";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  getTokenMetadata,
  Proof,
} from "@cashu/cashu-ts";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { isSatUnit } from "@/utils/cashu/token-unit";
import { TRANSACTION_TYPES } from "@/utils/types/types";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { NostrNIP46Signer } from "@/utils/nostr/signers/nostr-nip46-signer";
import { CashuWalletContext } from "@/utils/context/context";
import {
  checkMintP2pkSupport,
  parseP2PKProofSet,
} from "@/utils/cashu/p2pk-checkout";
import { storage, STORAGE_KEYS } from "@/utils/storage";

const ReceiveButton = () => {
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [isClaimed, setIsClaimed] = useState(false);
  const [isSpent, setIsSpent] = useState(false);
  const [isInvalidToken, setIsInvalidToken] = useState(false);
  const [isDuplicateToken, setIsDuplicateToken] = useState(false);
  const [unsupportedUnit, setUnsupportedUnit] = useState<string | null>(null);

  const { signer } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);
  const { cashuPubkey, cashuPrivkey } = useContext(CashuWalletContext);

  const {
    handleSubmit: handleReceiveSubmit,
    control: receiveControl,
    reset: receiveReset,
  } = useForm({
    defaultValues: {
      token: "",
    },
  });

  const handleToggleReceiveModal = () => {
    receiveReset();
    setShowReceiveModal(!showReceiveModal);
  };

  const onReceiveSubmit = async (data: { [x: string]: string }) => {
    const tokenString = data["token"];
    await handleReceive(tokenString!);
  };

  const storeReceivedProofs = async (
    tokenMint: string,
    receivedProofs: Proof[],
    transactionAmount: number
  ) => {
    const { mints, tokens } = getLocalStorageData();
    const existingTokens = tokens as Proof[];
    const uniqueProofs = receivedProofs.filter(
      (proof: Proof) =>
        !existingTokens.some(
          (token: Proof) =>
            (Boolean(proof.secret) && token.secret === proof.secret) ||
            (Boolean(proof.C) && token.C === proof.C)
        )
    );
    if (
      uniqueProofs.length === 0 ||
      uniqueProofs.length !== receivedProofs.length
    ) {
      setIsDuplicateToken(true);
      return false;
    }

    const tokenArray = [...existingTokens, ...uniqueProofs];
    storage.setJson(STORAGE_KEYS.TOKENS, tokenArray);
    if (!mints.includes(tokenMint)) {
      const updatedMints = [...mints, tokenMint];
      storage.setJson(STORAGE_KEYS.MINTS, updatedMints);
      if (cashuPrivkey) {
        await publishWalletEvent(
          nostr!,
          signer!,
          { cashuPubkey, cashuPrivkey },
          { mints: updatedMints }
        );
      }
    }
    setIsClaimed(true);
    handleToggleReceiveModal();
    const { history } = getLocalStorageData();
    storage.setJson(STORAGE_KEYS.HISTORY, [
      {
        type: TRANSACTION_TYPES.RECEIVE,
        amount: transactionAmount,
        date: Math.floor(Date.now() / 1000),
      },
      ...history,
    ]);
    await publishProofEvent(
      nostr!,
      signer!,
      tokenMint,
      uniqueProofs,
      "in",
      transactionAmount.toString()
    );
    return true;
  };

  const handleReceive = async (tokenString: string) => {
    setIsDuplicateToken(false);
    setIsClaimed(false);
    setIsSpent(false);
    setIsInvalidToken(false);
    setUnsupportedUnit(null);
    try {
      const tokenMetadata = getTokenMetadata(tokenString);
      if (!isSatUnit(tokenMetadata.unit)) {
        setUnsupportedUnit(tokenMetadata.unit);
        return;
      }
      const wallet = new CashuWallet(new CashuMint(tokenMetadata.mint), {
        unit: tokenMetadata.unit,
      });
      await wallet.loadMint();
      const token = wallet.decodeToken(tokenString);
      const tokenMint = token.mint;
      const tokenProofs = token.proofs;
      const transactionAmount = sumProofAmounts(tokenProofs);
      const parsedP2pk = parseP2PKProofSet(tokenProofs);
      if (parsedP2pk.invalidReason) {
        setIsInvalidToken(true);
        return;
      }

      if (parsedP2pk.p2pk) {
        if (!cashuPrivkey) {
          setIsInvalidToken(true);
          return;
        }
        const mintSupport = await checkMintP2pkSupport(tokenMint);
        if (!mintSupport.supported) {
          setIsInvalidToken(true);
          return;
        }
        const freshProofs = await wallet.receive(tokenProofs, {
          privkey: cashuPrivkey,
        });
        await storeReceivedProofs(tokenMint, freshProofs, transactionAmount);
        return;
      }

      const proofsStates = await wallet.checkProofsStates(tokenProofs);
      const spentYs = new Set(
        proofsStates
          .filter((state) => state.state === "SPENT")
          .map((state) => state.Y)
      );
      if (spentYs.size === 0) {
        await storeReceivedProofs(tokenMint, tokenProofs, transactionAmount);
      } else {
        setIsSpent(true);
      }
    } catch {
      setIsInvalidToken(true);
    }
  };

  return (
    <>
      <div>
        <Button
          className={SHOPSTRBUTTONCLASSNAMES + " m-2"}
          onClick={() => setShowReceiveModal(!showReceiveModal)}
          startContent={
            <ArrowDownTrayIcon className="h-6 w-6 hover:text-yellow-500 dark:hover:text-purple-500" />
          }
        >
          Receive
        </Button>
        <Modal
          backdrop="blur"
          isOpen={showReceiveModal}
          onClose={handleToggleReceiveModal}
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
              Receive Token
            </ModalHeader>
            <form onSubmit={handleReceiveSubmit(onReceiveSubmit)}>
              <ModalBody>
                <Controller
                  name="token"
                  control={receiveControl}
                  rules={{
                    required: "A Cashu token string is required.",
                    validate: (value) =>
                      /^(web\+cashu:\/\/|cashu:\/\/|cashu:|cashu[a-zA-Z])/.test(
                        value
                      ) ||
                      "The token must start with 'web+cashu://', 'cashu://', 'cashu:', or 'cashu' followed by a versioning letter.",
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
                      <Textarea
                        className="text-light-text dark:text-dark-text"
                        autoFocus
                        variant="bordered"
                        fullWidth={true}
                        label="Cashu token string"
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
                      If the token is taking a while to be received, make sure
                      to check your bunker application to approve the
                      transaction events.
                    </p>
                  </div>
                )}
              </ModalBody>

              <ModalFooter>
                <Button
                  color="danger"
                  variant="light"
                  onClick={handleToggleReceiveModal}
                >
                  Cancel
                </Button>

                <Button className={SHOPSTRBUTTONCLASSNAMES} type="submit">
                  Receive
                </Button>
              </ModalFooter>
            </form>
          </ModalContent>
        </Modal>
      </div>
      {isClaimed ? (
        <>
          <Modal
            backdrop="blur"
            isOpen={isClaimed}
            onClose={() => setIsClaimed(false)}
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
                <div className="ml-2">Token successfully claimed!</div>
              </ModalHeader>
              <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                <div className="flex items-center justify-center">
                  Your Shopstr wallet balance should now be updated.
                </div>
              </ModalBody>
            </ModalContent>
          </Modal>
        </>
      ) : null}
      {isDuplicateToken ? (
        <>
          <Modal
            backdrop="blur"
            isOpen={isDuplicateToken}
            onClose={() => setIsDuplicateToken(false)}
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
                <div className="ml-2">Duplicate token!</div>
              </ModalHeader>
              <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                <div className="flex items-center justify-center">
                  The token you are trying to claim is already in your Shopstr
                  wallet.
                </div>
              </ModalBody>
            </ModalContent>
          </Modal>
        </>
      ) : null}
      {isInvalidToken ? (
        <>
          <Modal
            backdrop="blur"
            isOpen={isInvalidToken}
            onClose={() => setIsInvalidToken(false)}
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
                <div className="ml-2">Invalid token!</div>
              </ModalHeader>
              <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                <div className="flex items-center justify-center">
                  The token you are trying to claim is not a valid Cashu string.
                </div>
              </ModalBody>
            </ModalContent>
          </Modal>
        </>
      ) : null}
      {unsupportedUnit ? (
        <>
          <Modal
            backdrop="blur"
            isOpen={unsupportedUnit !== null}
            onClose={() => setUnsupportedUnit(null)}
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
                <div className="ml-2">Token is not in sats!</div>
              </ModalHeader>
              <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                <div className="flex items-center justify-center">
                  {`This token is in ${unsupportedUnit}, and your Shopstr wallet only holds sats. The token was not claimed, so you can still receive it in a wallet that supports ${unsupportedUnit}.`}
                </div>
              </ModalBody>
            </ModalContent>
          </Modal>
        </>
      ) : null}
      {isSpent ? (
        <>
          <Modal
            backdrop="blur"
            isOpen={isSpent}
            onClose={() => setIsSpent(false)}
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
                <div className="ml-2">Spent token!</div>
              </ModalHeader>
              <ModalBody className="text-light-text dark:text-dark-text flex flex-col overflow-hidden">
                <div className="flex items-center justify-center">
                  The token you are trying to claim has already been redeemed.
                </div>
              </ModalBody>
            </ModalContent>
          </Modal>
        </>
      ) : null}
    </>
  );
};

export default ReceiveButton;

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Input,
  Button,
} from "@heroui/react";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import { useRouter } from "next/router";
import ShopstrSpinner from "@/components/utility-components/shopstr-spinner";
import { EyeIcon, EyeSlashIcon } from "@heroicons/react/24/outline";

export default function PassphraseChallengeModal({
  actionOnSubmit,
  actionOnCancel,
  isOpen,
  setIsOpen,
  onCancelRouteTo,
  error,
}: {
  actionOnSubmit?: (passphrase: string, remind: boolean) => void;
  actionOnCancel?: () => void;
  isOpen: boolean;
  setIsOpen: (value: boolean) => void;
  onCancelRouteTo?: string; // route to go to on cancel
  error?: Error;
}) {
  const [remindToggled, setRemindToggled] = useState(false);
  const [passphraseInput, setPassphraseInput] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const isButtonDisabled = useMemo(() => {
    return passphraseInput.trim().length === 0;
  }, [passphraseInput]);
  const router = useRouter();

  useEffect(() => {
    if (!isOpen) {
      setIsLoading(false);
      setPassphraseInput("");
      setRemindToggled(false);
      setShowPassword(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (error) {
      setIsLoading(false);
    }
  }, [error]);
  const passphraseInputRef = useRef<HTMLInputElement>(null);

  const buttonClassName = useMemo(() => {
    const enabledStyle = SHOPSTRBUTTONCLASSNAMES;
    const className = "text-white shadow-lg bg-gradient-to-tr" + enabledStyle;
    return className;
  }, []);

  const onSubmit = () => {
    if (isButtonDisabled && passphraseInputRef.current) {
      passphraseInputRef.current.focus();
    } else if (!isButtonDisabled) {
      setIsLoading(true);
      if (actionOnSubmit) {
        setTimeout(() => {
          actionOnSubmit(passphraseInput, remindToggled);
        }, 0);
      }
    }
  };

  const onCancel = () => {
    if (actionOnCancel) actionOnCancel();
    setIsOpen(false);
    if (onCancelRouteTo) {
      router.push(onCancelRouteTo);
    } else {
      router.push("/marketplace");
    }
  };

  return (
    <Modal
      backdrop="blur"
      isOpen={isOpen}
      onClose={onCancel}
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
      isDismissable={false}
    >
      <ModalContent>
        <ModalHeader className="text-light-text dark:text-dark-text flex flex-col gap-1">
          Enter Passphrase
        </ModalHeader>
        <form
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
          }}
        >
          <ModalBody>
            <Input
              className="text-light-text dark:text-dark-text"
              autoFocus
              ref={passphraseInputRef}
              name="wallet-unlock-passphrase"
              autoComplete="off"
              variant="flat"
              label="Passphrase"
              labelPlacement="inside"
              type={showPassword ? "text" : "password"}
              onChange={(e) => setPassphraseInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onSubmit();
              }}
              value={passphraseInput}
              endContent={
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="text-gray-400"
                >
                  {showPassword ? (
                    <EyeSlashIcon className="h-5 w-5" />
                  ) : (
                    <EyeIcon className="h-5 w-5" />
                  )}
                </button>
              }
            />
            <div className="mt-4 flex items-center gap-2">
              <input
                type="checkbox"
                checked={remindToggled}
                onChange={() => setRemindToggled(!remindToggled)}
              />
              <label className="text-light-text dark:text-dark-text">
                Remember passphrase for this session
              </label>
            </div>
            {error && (
              <div className="mt-2 text-sm text-red-500">{error.message}</div>
            )}
          </ModalBody>

          <ModalFooter>
            <Button
              color="danger"
              variant="light"
              onClick={onCancel}
              isDisabled={isLoading}
            >
              Cancel
            </Button>

            <Button
              className={buttonClassName}
              type="submit"
              onClick={onSubmit}
              isDisabled={isLoading}
            >
              {isLoading ? (
                <div className="flex items-center justify-center">
                  <ShopstrSpinner />
                </div>
              ) : (
                "Submit"
              )}
            </Button>
          </ModalFooter>
        </form>
      </ModalContent>
    </Modal>
  );
}

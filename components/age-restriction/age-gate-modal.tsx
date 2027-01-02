import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import { useAgeRestriction } from "./age-restriction-context";

export default function AgeGateModal() {
  const { gate, confirm, leave } = useAgeRestriction();
  if (!gate) return null;

  const title =
    gate.source === "store"
      ? `This shop has ${gate.threshold}+ listings`
      : `This listing is ${gate.threshold}+`;

  return (
    <Modal
      isOpen
      hideCloseButton
      isDismissable={false}
      placement="center"
      classNames={{
        wrapper: "px-3",
        base: "mx-3 w-full max-w-md",
      }}
    >
      <ModalContent>
        <ModalHeader className="text-light-text dark:text-dark-text">
          Confirm your age
        </ModalHeader>
        <ModalBody>
          <p className="text-light-text dark:text-dark-text text-sm leading-relaxed">
            {title}. Confirm that you are at least {gate.threshold} years old to
            view this content. This is a self-attestation, not identity
            verification.
          </p>
        </ModalBody>
        <ModalFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            variant="bordered"
            onPress={leave}
            className="w-full sm:w-auto"
          >
            Leave
          </Button>
          <Button
            className={`${SHOPSTRBUTTONCLASSNAMES} w-full sm:w-auto`}
            onPress={confirm}
          >
            Confirm
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

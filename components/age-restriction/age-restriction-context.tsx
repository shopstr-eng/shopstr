import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  applyAgeConfirmationAttribute,
  confirmationSatisfies,
  readAgeConfirmation,
  writeAgeConfirmation,
  type AgeRestrictionYears,
} from "@/utils/age-restriction";

type AgeGateRequest = {
  threshold: AgeRestrictionYears;
  sellerPubkey?: string;
  source: "listing" | "store";
};

type AgeRestrictionContextValue = {
  confirmedAge?: AgeRestrictionYears;
  gate: AgeGateRequest | null;
  confirm: () => void;
  leave: () => void;
  requestGate: (request: AgeGateRequest) => void;
  clearGate: () => void;
  isConfirmedFor: (threshold: AgeRestrictionYears) => boolean;
};

const AgeRestrictionContext = createContext<AgeRestrictionContextValue>({
  confirmedAge: undefined,
  gate: null,
  confirm: () => undefined,
  leave: () => undefined,
  requestGate: () => undefined,
  clearGate: () => undefined,
  isConfirmedFor: () => false,
});

export function AgeRestrictionProvider({
  children,
  onLeave,
}: {
  children: ReactNode;
  onLeave?: () => void;
}) {
  const [confirmedAge, setConfirmedAge] = useState<
    AgeRestrictionYears | undefined
  >(undefined);
  const [gate, setGate] = useState<AgeGateRequest | null>(null);

  useEffect(() => {
    const stored = readAgeConfirmation();
    setConfirmedAge(stored);
    applyAgeConfirmationAttribute(stored);
  }, []);

  const confirm = useCallback(() => {
    if (!gate) return;
    writeAgeConfirmation(gate.threshold);
    const next = readAgeConfirmation();
    setConfirmedAge(next);
    setGate(null);
  }, [gate]);

  const leave = useCallback(() => {
    setGate(null);
    onLeave?.();
  }, [onLeave]);

  const requestGate = useCallback(
    (request: AgeGateRequest) => {
      if (
        confirmationSatisfies(
          confirmedAge ?? readAgeConfirmation(),
          request.threshold
        )
      ) {
        return;
      }
      setGate((current) =>
        current &&
        current.threshold === request.threshold &&
        current.source === request.source &&
        current.sellerPubkey === request.sellerPubkey
          ? current
          : request
      );
    },
    [confirmedAge]
  );

  const clearGate = useCallback(() => {
    setGate((current) => (current ? null : current));
  }, []);

  const isConfirmedFor = useCallback(
    (threshold: AgeRestrictionYears) =>
      confirmationSatisfies(confirmedAge, threshold),
    [confirmedAge]
  );

  const value = useMemo(
    () => ({
      confirmedAge,
      gate,
      confirm,
      leave,
      requestGate,
      clearGate,
      isConfirmedFor,
    }),
    [clearGate, confirm, confirmedAge, gate, isConfirmedFor, leave, requestGate]
  );

  return (
    <AgeRestrictionContext.Provider value={value}>
      {children}
    </AgeRestrictionContext.Provider>
  );
}

export function useAgeRestriction() {
  return useContext(AgeRestrictionContext);
}

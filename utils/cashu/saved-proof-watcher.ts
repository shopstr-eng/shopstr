import type { Proof } from "@cashu/cashu-ts";
import { STORAGE_KEYS, storage } from "@/utils/storage";
import { storageEmitter } from "@/utils/storage-emitter";

export type SavedProofWatcher = {
  /** True if the saved wallet held this proof at any time since the start. */
  hasSeen: (proof: Proof) => boolean;
  stop: () => void;
};

/**
 * Remembers every proof the saved wallet holds, in this tab or another one,
 * from now until `stop`.
 *
 * A wallet fetch works on a snapshot. If a payment takes proofs out of the
 * saved wallet before the result is merged, the result still lists them, and
 * only this tells them apart from proofs that are new to this browser.
 */
export function watchSavedProofs(): SavedProofWatcher {
  const seenSecrets = new Set<string>();

  const remember = () => {
    const proofs = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [], {
      validate: (value): value is Proof[] => Array.isArray(value),
    });
    proofs.forEach((proof) => seenSecrets.add(proof.secret));
  };
  const handleStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEYS.TOKENS) remember();
  };

  remember();
  const unsubscribe = storageEmitter.on(STORAGE_KEYS.TOKENS, remember);
  window.addEventListener("storage", handleStorage);

  return {
    hasSeen: (proof) => seenSecrets.has(proof.secret),
    stop: () => {
      unsubscribe();
      window.removeEventListener("storage", handleStorage);
    },
  };
}

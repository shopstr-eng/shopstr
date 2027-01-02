import { Proof } from "@cashu/cashu-ts";
import { STORAGE_KEYS, storage } from "@/utils/storage";
import { watchSavedProofs } from "../saved-proof-watcher";

const proof = (secret: string) => ({ id: "keyset", secret }) as Proof;

describe("watchSavedProofs", () => {
  afterEach(() => localStorage.clear());

  it("remembers proofs that have left the saved wallet", () => {
    storage.setJson(STORAGE_KEYS.TOKENS, [proof("at-start")]);
    const watcher = watchSavedProofs();
    storage.setJson(STORAGE_KEYS.TOKENS, [proof("change")]);
    storage.setJson(STORAGE_KEYS.TOKENS, []);

    expect(watcher.hasSeen(proof("at-start"))).toBe(true);
    expect(watcher.hasSeen(proof("change"))).toBe(true);
    expect(watcher.hasSeen(proof("never-saved"))).toBe(false);
    watcher.stop();
  });

  it("sees proofs saved by another tab", () => {
    const watcher = watchSavedProofs();
    localStorage.setItem(
      STORAGE_KEYS.TOKENS,
      JSON.stringify([proof("other-tab")])
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: STORAGE_KEYS.TOKENS })
    );

    expect(watcher.hasSeen(proof("other-tab"))).toBe(true);
    watcher.stop();
  });

  it("stops watching", () => {
    const watcher = watchSavedProofs();
    watcher.stop();
    storage.setJson(STORAGE_KEYS.TOKENS, [proof("later")]);
    window.dispatchEvent(
      new StorageEvent("storage", { key: STORAGE_KEYS.TOKENS })
    );

    expect(watcher.hasSeen(proof("later"))).toBe(false);
  });

  it("ignores a saved wallet that is not a list", () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(STORAGE_KEYS.TOKENS, '{"broken":true}');
    const watcher = watchSavedProofs();

    expect(watcher.hasSeen(proof("any"))).toBe(false);
    watcher.stop();
  });
});

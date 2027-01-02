/** @jest-environment jsdom */
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  deriveWalletSeed,
  getSeedId,
  StoredCounterSource,
} from "@/utils/cashu/wallet-seed";

const KEY = "11".repeat(32);
const OTHER_KEY = "22".repeat(32);

describe("deriveWalletSeed", () => {
  it("never changes for a key, or saved proofs could not be restored", () => {
    expect(bytesToHex(deriveWalletSeed(KEY))).toBe(
      "695cec9c752729d39e7fab38e2065da4a7c04a67d4e95447a6ccec76fc33b97d785a45ef2f81754be20f45ef9d11aedca9f1e623ec5371e966e8e556b6959daf"
    );
  });

  it("ignores case and spaces around the key", () => {
    expect(deriveWalletSeed(` ${"AB".repeat(32)} `)).toEqual(
      deriveWalletSeed("ab".repeat(32))
    );
  });

  it("differs per key and does not contain the key", () => {
    const seed = bytesToHex(deriveWalletSeed(KEY));
    expect(seed).not.toBe(bytesToHex(deriveWalletSeed(OTHER_KEY)));
    expect(seed).not.toContain(KEY);
  });

  it("rejects an invalid key", () => {
    expect(() => deriveWalletSeed("nope")).toThrow("Invalid Cashu wallet key");
  });
});

describe("StoredCounterSource", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => jest.restoreAllMocks());

  const source = (key = KEY) =>
    new StoredCounterSource(getSeedId(deriveWalletSeed(key)));

  it("starts at 1 and never hands out a counter twice after a reload", async () => {
    expect(await source().reserve("ks", 3)).toEqual({ start: 1, count: 3 });
    expect(await source().reserve("ks", 2)).toEqual({ start: 4, count: 2 });
  });

  it("only reads the next counter when asked for none", async () => {
    await source().reserve("ks", 3);
    expect(await source().reserve("ks", 0)).toEqual({ start: 4, count: 0 });
    expect(await source().reserve("ks", 1)).toEqual({ start: 4, count: 1 });
  });

  it("keeps keysets and wallets apart", async () => {
    await source().reserve("ks", 3);
    expect((await source().reserve("other", 1)).start).toBe(1);
    expect((await source(OTHER_KEY).reserve("ks", 1)).start).toBe(1);
  });

  it("only moves forward", async () => {
    await source().advanceToAtLeast("ks", 10);
    await source().advanceToAtLeast("ks", 4);
    expect((await source().reserve("ks", 1)).start).toBe(10);
  });

  it("fails instead of reusing a counter when it can't be saved", async () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await expect(source().reserve("ks", 1)).rejects.toThrow();
  });
});

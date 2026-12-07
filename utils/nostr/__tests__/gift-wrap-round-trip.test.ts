import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip44,
  verifyEvent,
} from "nostr-tools";
import {
  constructGiftWrappedEvent,
  constructMessageGiftWrap,
  constructMessageSeal,
} from "../gift-wrap";
import { unwrapGiftWrap } from "../unwrap-gift-wrap";

// Every other test of these builders mocks nip44 and finalizeEvent. This file
// uses real NIP-44 encryption and Schnorr signatures, so it checks that a
// message built for chats and orders can actually be opened by its recipient.

jest.mock("../nostr-helper-functions", () => ({
  getLocalStorageData: () => ({ relays: ["wss://relay.example"] }),
}));

const senderSk = generateSecretKey();
const senderPk = getPublicKey(senderSk);
const recipientSk = generateSecretKey();
const recipientPk = getPublicKey(recipientSk);

// Implements the two NostrSigner methods the seal needs with the sender's key.
const senderSigner = {
  encrypt: async (pubkey: string, plainText: string) =>
    nip44.encrypt(plainText, nip44.getConversationKey(senderSk, pubkey)),
  sign: async (event: Parameters<typeof finalizeEvent>[0]) =>
    finalizeEvent(event, senderSk),
} as any;

const decrypterFor = (secretKey: Uint8Array) => ({
  decrypt: (pubkey: string, cipherText: string) =>
    nip44.decrypt(cipherText, nip44.getConversationKey(secretKey, pubkey)),
});

const buildWrappedOrderMessage = async () => {
  const rumor = await constructGiftWrappedEvent(
    senderPk,
    recipientPk,
    "Your order has shipped",
    "order-info",
    { isOrder: true, orderId: "order-1", status: "shipped", type: 3 }
  );
  const seal = await constructMessageSeal(
    senderSigner,
    rumor,
    senderPk,
    recipientPk
  );
  const wrapSk = generateSecretKey();
  const wrap = await constructMessageGiftWrap(
    seal,
    getPublicKey(wrapSk),
    wrapSk,
    recipientPk
  );
  return { rumor, seal, wrap, wrapPk: getPublicKey(wrapSk) };
};

describe("gift wrap round trip with real encryption", () => {
  it("lets the recipient unwrap the exact message the sender built", async () => {
    const { rumor, wrap } = await buildWrappedOrderMessage();

    const opened = await unwrapGiftWrap(wrap, decrypterFor(recipientSk));

    expect(opened).toEqual(rumor);
    expect(opened?.pubkey).toBe(senderPk);
    expect(opened?.tags).toEqual(
      expect.arrayContaining([
        ["order", "order-1"],
        ["status", "shipped"],
      ])
    );
  });

  it("produces a validly signed kind 1059 wrap addressed to the recipient from a throwaway key", async () => {
    const { wrap, wrapPk } = await buildWrappedOrderMessage();

    expect(verifyEvent(wrap)).toBe(true);
    expect(wrap.kind).toBe(1059);
    expect(wrap.pubkey).toBe(wrapPk);
    expect(wrap.pubkey).not.toBe(senderPk);
    expect(wrap.tags).toEqual([["p", recipientPk, "wss://relay.example"]]);
  });

  it("produces a kind 13 seal signed by the sender and encrypted to the recipient", async () => {
    const { rumor, seal } = await buildWrappedOrderMessage();

    expect(verifyEvent(seal)).toBe(true);
    expect(seal.kind).toBe(13);
    expect(seal.pubkey).toBe(senderPk);
    expect(seal.tags).toEqual([]);
    expect(
      JSON.parse(decrypterFor(recipientSk).decrypt(senderPk, seal.content))
    ).toEqual(rumor);
  });

  it("does not open for anyone other than the recipient", async () => {
    const { wrap } = await buildWrappedOrderMessage();
    const debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});

    await expect(
      unwrapGiftWrap(wrap, decrypterFor(generateSecretKey()))
    ).resolves.toBeNull();
    await expect(
      unwrapGiftWrap(wrap, decrypterFor(senderSk))
    ).resolves.toBeNull();

    debugSpy.mockRestore();
  });

  it("encrypts a seal built with a throwaway key so only the recipient can read it", async () => {
    const rumor = await constructGiftWrappedEvent(
      senderPk,
      recipientPk,
      "hello",
      "listing-inquiry"
    );
    const sealSk = generateSecretKey();

    const seal = await constructMessageSeal(
      senderSigner,
      rumor,
      senderPk,
      recipientPk,
      sealSk
    );

    expect(verifyEvent(seal)).toBe(true);
    expect(seal.pubkey).toBe(getPublicKey(sealSk));
    expect(
      JSON.parse(
        decrypterFor(recipientSk).decrypt(getPublicKey(sealSk), seal.content)
      )
    ).toEqual(rumor);
  });
});

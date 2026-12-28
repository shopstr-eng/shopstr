import { Proof } from "@cashu/cashu-ts";

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  publishProofEvent: jest.fn().mockResolvedValue(undefined),
}));

const verifyEventMock = jest.fn().mockReturnValue(true);
jest.mock("nostr-tools", () => ({
  ...jest.requireActual("nostr-tools"),
  verifyEvent: (...args: unknown[]) => verifyEventMock(...args),
}));

const mockDecodeToken = jest.fn();
const mockLoadMint = jest.fn().mockResolvedValue(undefined);
const mockReceive = jest.fn();

jest.mock("@cashu/cashu-ts", () => ({
  ...jest.requireActual("@cashu/cashu-ts"),
  getTokenMetadata: jest.fn().mockReturnValue({
    mint: "https://mint.example",
    unit: "sat",
  }),
  signP2PKProof: jest.fn((proof: any, privkey: string) => ({
    ...proof,
    witness: { signatures: [`sig-from-${privkey}-for-${proof.secret}`] },
  })),
  Mint: jest.fn().mockImplementation(() => ({})),
  Wallet: jest.fn().mockImplementation(() => ({
    loadMint: mockLoadMint,
    decodeToken: mockDecodeToken,
    receive: mockReceive,
  })),
}));

import { publishProofEvent } from "@/utils/nostr/nostr-helper-functions";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import {
  createPartialRedemption,
  combineAndRedeem,
  findIncomingEscrowPayload,
} from "../dispute-redemption";

const mkProof = (secret: string, amount = 10): Proof =>
  ({
    id: "00d0a1b24d1c1a53",
    amount,
    secret,
    C: `C-${secret}`,
  }) as unknown as Proof;

describe("createPartialRedemption", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("decodes the token and returns one signature per original, undecorated proof", async () => {
    const proofs = [mkProof("secret-a"), mkProof("secret-b")];
    mockDecodeToken.mockReturnValue({ mint: "https://mint.example", proofs });

    const result = await createPartialRedemption(
      "cashuAtoken",
      "buyer-privkey"
    );

    expect(result.proofs).toBe(proofs);
    expect(result.proofs.every((p) => p.witness === undefined)).toBe(true);
    expect(result.partialSigs).toEqual([
      "sig-from-buyer-privkey-for-secret-a",
      "sig-from-buyer-privkey-for-secret-b",
    ]);
    expect(mockLoadMint).toHaveBeenCalledTimes(1);
  });
});

describe("combineAndRedeem", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  function redeem(tokens: Proof[] = []) {
    return combineAndRedeem({
      proofs: [mkProof("locked")],
      sig1: ["buyer"],
      sig2: ["seller"],
      tokenMint: "https://mint.example",
      tokenAmount: 10,
      nostr: {} as any,
      signer: {} as any,
      mints: [],
      tokens,
      history: [],
    });
  }

  it("preserves wallet changes made while the mint request is pending", async () => {
    const spent = mkProof("spent");
    const change = mkProof("change");
    const claimed = mkProof("claimed");
    const interveningHistory = { type: 1, amount: 5, date: 123 };
    storage.setJson(STORAGE_KEYS.TOKENS, [spent]);
    mockReceive.mockImplementationOnce(async () => {
      storage.setJson(STORAGE_KEYS.TOKENS, [change, claimed]);
      storage.setJson(STORAGE_KEYS.MINTS, ["https://other-mint.example"]);
      storage.setJson(STORAGE_KEYS.HISTORY, [interveningHistory]);
      return [claimed];
    });

    expect(await redeem([spent])).toEqual({ success: true });

    expect(storage.getJson(STORAGE_KEYS.TOKENS, [])).toEqual([change, claimed]);
    expect(storage.getJson(STORAGE_KEYS.MINTS, [])).toEqual([
      "https://other-mint.example",
      "https://mint.example",
    ]);
    expect(storage.getJson<unknown[]>(STORAGE_KEYS.HISTORY, [])).toEqual([
      expect.objectContaining({ amount: 10 }),
      interveningHistory,
    ]);
  });

  it("does not restore spent proofs when the wallet was emptied during redemption", async () => {
    const spent = mkProof("spent");
    const claimed = mkProof("claimed");
    storage.setJson(STORAGE_KEYS.TOKENS, [spent]);
    mockReceive.mockImplementationOnce(async () => {
      storage.setJson(STORAGE_KEYS.TOKENS, []);
      return [claimed];
    });

    expect(await redeem([spent])).toEqual({ success: true });
    expect(storage.getJson(STORAGE_KEYS.TOKENS, [])).toEqual([claimed]);
  });

  it("retains both claims when concurrent redemptions finish in reverse order", async () => {
    let finishFirst!: (proofs: Proof[]) => void;
    let finishSecond!: (proofs: Proof[]) => void;
    const firstReply = new Promise<Proof[]>((resolve) => {
      finishFirst = resolve;
    });
    const secondReply = new Promise<Proof[]>((resolve) => {
      finishSecond = resolve;
    });
    mockReceive
      .mockReturnValueOnce(firstReply)
      .mockReturnValueOnce(secondReply);
    const first = redeem();
    const second = redeem();
    finishSecond([mkProof("second")]);
    expect(await second).toEqual({ success: true });
    finishFirst([mkProof("first")]);
    expect(await first).toEqual({ success: true });

    expect(storage.getJson(STORAGE_KEYS.TOKENS, [])).toEqual([
      mkProof("second"),
      mkProof("first"),
    ]);
    expect(storage.getJson<unknown[]>(STORAGE_KEYS.HISTORY, [])).toHaveLength(
      2
    );
  });

  it("combines two signature sets into each proof's witness and calls wallet.receive with no privkey option", async () => {
    const setJson = jest.spyOn(storage, "setJson");
    const proofs = [mkProof("secret-a"), mkProof("secret-b")];
    const freshProofs = [mkProof("fresh-a"), mkProof("fresh-b")];
    mockReceive.mockResolvedValue(freshProofs);

    const nostr = {} as any;
    const signer = {} as any;

    const result = await combineAndRedeem({
      proofs,
      sig1: ["buyer-sig-a", "buyer-sig-b"],
      sig2: ["seller-sig-a", "seller-sig-b"],
      tokenMint: "https://mint.example",
      tokenAmount: 20,
      nostr,
      signer,
      mints: [],
      tokens: [],
      history: [],
    });

    expect(result).toEqual({ success: true });

    expect(mockReceive).toHaveBeenCalledTimes(1);
    const [receivedProofs, receivedOptions] = mockReceive.mock.calls[0]!;
    expect(receivedOptions).toBeUndefined();
    expect(receivedProofs).toEqual([
      {
        ...proofs[0],
        witness: JSON.stringify({
          signatures: ["buyer-sig-a", "seller-sig-a"],
        }),
      },
      {
        ...proofs[1],
        witness: JSON.stringify({
          signatures: ["buyer-sig-b", "seller-sig-b"],
        }),
      },
    ]);

    expect(JSON.parse(localStorage.getItem("tokens")!)).toEqual(freshProofs);
    expect(JSON.parse(localStorage.getItem("mints")!)).toEqual([
      "https://mint.example",
    ]);
    expect(setJson).toHaveBeenCalledWith(STORAGE_KEYS.TOKENS, freshProofs);
    expect(setJson).toHaveBeenCalledWith(STORAGE_KEYS.MINTS, [
      "https://mint.example",
    ]);
    expect(setJson).toHaveBeenCalledWith(
      STORAGE_KEYS.HISTORY,
      expect.any(Array)
    );
    expect(publishProofEvent).toHaveBeenCalledWith(
      nostr,
      signer,
      "https://mint.example",
      freshProofs,
      "in",
      "20"
    );
  });

  it("returns a non-throwing error result when signature counts mismatch", async () => {
    const result = await combineAndRedeem({
      proofs: [mkProof("secret-a")],
      sig1: ["only-one"],
      sig2: [],
      tokenMint: "https://mint.example",
      tokenAmount: 10,
      nostr: {} as any,
      signer: {} as any,
      mints: [],
      tokens: [],
      history: [],
    });

    expect(result.success).toBe(false);
    expect(mockReceive).not.toHaveBeenCalled();
  });

  it("returns a non-throwing error result when the mint rejects the swap", async () => {
    mockReceive.mockRejectedValue(new Error("threshold not met"));

    const result = await combineAndRedeem({
      proofs: [mkProof("secret-a")],
      sig1: ["a"],
      sig2: ["b"],
      tokenMint: "https://mint.example",
      tokenAmount: 10,
      nostr: {} as any,
      signer: {} as any,
      mints: [],
      tokens: [],
      history: [],
    });

    expect(result).toEqual({ success: false, error: "threshold not met" });
  });
});

describe("findIncomingEscrowPayload", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    verifyEventMock.mockReturnValue(true);
  });

  function buildWrappedEscrowPayload(senderPubkey: string) {
    const payload = {
      type: "escrow-dispute",
      orderId: "order-1",
      reason: "buyer opened dispute",
      token: "cashuAtoken",
      amount: 10,
    };
    const rumor = {
      id: "rumor-id",
      pubkey: senderPubkey,
      created_at: 100,
      kind: 14,
      tags: [],
      content: JSON.stringify(payload),
      sig: "rumor-sig",
    };
    const seal = {
      id: "seal-id",
      pubkey: senderPubkey,
      created_at: 99,
      kind: 13,
      tags: [],
      content: "encrypted-rumor",
      sig: "seal-sig",
    };
    const wrap = {
      id: "wrap-id",
      pubkey: "wrap-random-pubkey",
      created_at: 101,
      kind: 1059,
      tags: [["p", "recipient-pubkey"]],
      content: "encrypted-seal",
      sig: "wrap-sig",
    };

    return { payload, rumor, seal, wrap };
  }

  it("returns an escrow payload when the seal author is an expected sender", async () => {
    const { payload, rumor, seal, wrap } =
      buildWrappedEscrowPayload("buyer-pubkey");
    const nostr = { fetch: jest.fn().mockResolvedValue([wrap]) };
    const signer = {
      decrypt: jest
        .fn()
        .mockResolvedValueOnce(JSON.stringify(seal))
        .mockResolvedValueOnce(JSON.stringify(rumor)),
    };

    const result = await findIncomingEscrowPayload(
      nostr as any,
      signer as any,
      "recipient-pubkey",
      "order-1",
      "escrow-dispute",
      { expectedSenderPubkeys: ["buyer-pubkey"] }
    );

    expect(result).toEqual(payload);
  });

  it("rejects an escrow payload whose role data matches but whose seal author is not expected", async () => {
    const { rumor, seal, wrap } = buildWrappedEscrowPayload("attacker-pubkey");
    const nostr = { fetch: jest.fn().mockResolvedValue([wrap]) };
    const signer = {
      decrypt: jest
        .fn()
        .mockResolvedValueOnce(JSON.stringify(seal))
        .mockResolvedValueOnce(JSON.stringify(rumor)),
      sign: jest.fn(),
    };
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as jest.Mock;

    const result = await findIncomingEscrowPayload(
      nostr as any,
      signer as any,
      "recipient-pubkey",
      "order-1",
      "escrow-dispute",
      { expectedSenderPubkeys: ["buyer-pubkey"] }
    );

    expect(result).toBeNull();
  });
});

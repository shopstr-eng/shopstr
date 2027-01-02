const verifyNip98RequestMock = jest.fn();
const markMessagesAsReadMock = jest.fn();

jest.mock("@/utils/nostr/nip98-auth", () => ({
  verifyNip98Request: (...args: unknown[]) => verifyNip98RequestMock(...args),
}));

jest.mock("@/utils/db/db-service", () => ({
  markMessagesAsRead: (...args: unknown[]) => markMessagesAsReadMock(...args),
}));

import handler from "@/pages/api/db/mark-messages-read";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
  };
}

async function markRead(messageIds: unknown) {
  const res = createResponse();
  await handler(
    { method: "POST", headers: {}, body: { messageIds } } as any,
    res as any
  );
  return res;
}

describe("/api/db/mark-messages-read", () => {
  beforeEach(() => {
    verifyNip98RequestMock.mockReset();
    verifyNip98RequestMock.mockResolvedValue({ ok: true, pubkey: "reader" });
    markMessagesAsReadMock.mockReset();
    markMessagesAsReadMock.mockResolvedValue(undefined);
  });

  it("marks the caller's messages as read", async () => {
    const res = await markRead(["message-1", "message-2"]);

    expect(markMessagesAsReadMock).toHaveBeenCalledWith(
      ["message-1", "message-2"],
      "reader"
    );
    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({ success: true });
  });

  it.each([["message-1"], [["message-1", 2]], [[{ id: "message-1" }]]])(
    "rejects message ids that are not a string array: %j",
    async (messageIds) => {
      const res = await markRead(messageIds);

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "messageIds must be a string array",
      });
      expect(markMessagesAsReadMock).not.toHaveBeenCalled();
    }
  );

  it("returns 500 when the read state cannot be saved", async () => {
    const errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    markMessagesAsReadMock.mockRejectedValue(new Error("database is down"));

    try {
      const res = await markRead(["message-1"]);

      expect(res.statusCode).toBe(500);
      expect(res.jsonBody).toEqual({
        error: "Failed to mark messages as read",
      });
    } finally {
      errorSpy.mockRestore();
    }
  });
});

import { describe, it, expect } from "vitest";
import { parseGmailThread } from "../src/gmail/thread.js";

function b64url(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}

describe("parseGmailThread", () => {
  it("parses messages, decodes base64url bodies, and infers direction", () => {
    const data = {
      messages: [
        {
          internalDate: String(Date.UTC(2024, 0, 1)),
          labelIds: ["INBOX"],
          payload: {
            mimeType: "text/plain",
            body: { data: b64url("inbound hello") },
          },
        },
        {
          internalDate: String(Date.UTC(2024, 0, 2)),
          labelIds: ["SENT"],
          payload: {
            mimeType: "multipart/alternative",
            parts: [
              { mimeType: "text/plain", body: { data: b64url("outbound reply") } },
            ],
          },
        },
      ],
    };

    const result = parseGmailThread({
      providerAccountId: "pa_1",
      externalConversationId: "thread_1",
      data,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.channel).toBe("EMAIL");
      expect(result.data.messages).toHaveLength(2);
      expect(result.data.messages[0].direction).toBe("INBOUND");
      expect(result.data.messages[0].transientBody).toBe("inbound hello");
      expect(result.data.messages[1].direction).toBe("OUTBOUND");
      expect(result.data.messages[1].transientBody).toBe("outbound reply");
      expect(result.data.messages[1].sentAt?.getTime()).toBe(Date.UTC(2024, 0, 2));
    }
  });

  it("fails GMAIL_THREAD_MALFORMED on non-object data", () => {
    const result = parseGmailThread({
      providerAccountId: "pa_1",
      externalConversationId: "thread_1",
      data: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("GMAIL_THREAD_MALFORMED");
  });

  it("returns an empty message list when messages is absent", () => {
    const result = parseGmailThread({
      providerAccountId: "pa_1",
      externalConversationId: "thread_1",
      data: {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.messages).toHaveLength(0);
  });
});

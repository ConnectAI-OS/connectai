import { describe, it, expect } from "vitest";
import { extractBodyFromPayload, parseGmailThread } from "../thread.js";

function b64url(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}

describe("extractBodyFromPayload (prefers text/plain)", () => {
  it("returns the text/plain part when both text/plain and text/html are present", () => {
    const payload = {
      mimeType: "multipart/alternative",
      parts: [
        { mimeType: "text/plain", body: { data: b64url("Plain text body wins.") } },
        {
          mimeType: "text/html",
          body: { data: b64url("<p>HTML body should be ignored</p>") },
        },
      ],
    };
    const out = extractBodyFromPayload(payload);
    expect(out).toBe("Plain text body wins.");
    expect(out).not.toContain("<p>");
  });

  it("falls back to text/html when no text/plain part exists", () => {
    const payload = {
      mimeType: "multipart/alternative",
      parts: [
        {
          mimeType: "text/html",
          body: { data: b64url("<p>Only HTML here</p>") },
        },
      ],
    };
    // extractBodyFromPayload returns the raw html; cleanRawText (in windowRawText) is what strips it.
    expect(extractBodyFromPayload(payload)).toContain("Only HTML here");
  });

  it("falls back to the top-level body.data when there are no parts", () => {
    const payload = { mimeType: "text/plain", body: { data: b64url("Top-level body.") } };
    expect(extractBodyFromPayload(payload)).toBe("Top-level body.");
  });

  it("finds a nested text/plain part inside multipart/mixed", () => {
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/html", body: { data: b64url("<div>html</div>") } },
            { mimeType: "text/plain", body: { data: b64url("nested plain text") } },
          ],
        },
        { mimeType: "application/pdf", body: { attachmentId: "att-1" } },
      ],
    };
    expect(extractBodyFromPayload(payload)).toBe("nested plain text");
  });

  it("returns empty string for null / non-object payloads (tst-5 guard)", () => {
    expect(extractBodyFromPayload(null)).toBe("");
    expect(extractBodyFromPayload(undefined)).toBe("");
    expect(extractBodyFromPayload("not an object")).toBe("");
    expect(extractBodyFromPayload(42)).toBe("");
  });

  it("uses the depth-first last-resort leaf when no text/plain, text/html, or top-level body exists (tst-5)", () => {
    // An odd shape: no recognized mime part and no top-level body.data, but a nested leaf carries body
    // data under a non-standard mimeType. The last-resort DFS must still surface it.
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "application/octet-stream", body: { attachmentId: "att-1" } },
        {
          mimeType: "multipart/related",
          parts: [{ mimeType: "text/markdown", body: { data: b64url("odd-shape leaf body") } }],
        },
      ],
    };
    expect(extractBodyFromPayload(payload)).toBe("odd-shape leaf body");
  });
});

describe("parseGmailThread (transientBody uses the preferred part)", () => {
  it("carries the text/plain body as transientBody for a multipart message", () => {
    const data = {
      messages: [
        {
          internalDate: String(Date.UTC(2026, 5, 1, 12, 0, 0)),
          labelIds: ["INBOX"],
          payload: {
            mimeType: "multipart/alternative",
            headers: [{ name: "From", value: "A <a@example.com>" }],
            parts: [
              { mimeType: "text/plain", body: { data: b64url("clean plain body") } },
              { mimeType: "text/html", body: { data: b64url("<p>html body</p>") } },
            ],
          },
        },
      ],
    };
    const parsed = parseGmailThread({
      providerAccountId: "pa-1",
      externalConversationId: "thr-1",
      data,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.messages[0]!.transientBody).toBe("clean plain body");
  });
});

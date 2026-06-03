import { describe, it, expect, vi } from "vitest";
import { ok, err, type AppResult } from "@connectai/result";
import { GmailConnector } from "../gmail-connector.js";
import type { GmailSearchTransport } from "../../gmail/search.js";
import type { GmailThreadTransport } from "../../gmail/thread.js";

// A recognizable secret embedded in the raw Gmail body. It MUST NOT appear anywhere in a LakeRecord
// returned by read() (database rules section 2). The whole privacy test pivots on this string.
const RAW_BODY_SECRET = "TOP-SECRET-DEAL-PRICE-$4,200,000-ACME-MERGER";
const RAW_SUBJECT = "Confidential: ACME merger terms";
const SENDER_EMAIL = "alice.insider@acme.example";
const SENDER_NAME = "Alice Insider";
const ACCOUNT_EMAIL = "owner@cobrain.example";

function base64UrlBody(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}

// A realistic Gmail threads.get payload: headers (From/To/Subject) + a base64url-encoded body that
// contains the secret. This is exactly the shape extractBodyFromPayload + parseGmailThread consume.
function mockThreadPayload(threadId: string) {
  return {
    id: threadId,
    messages: [
      {
        id: "msg-provider-id-AAA111",
        threadId,
        internalDate: String(Date.UTC(2026, 4, 20, 9, 0, 0)),
        labelIds: ["INBOX"],
        payload: {
          headers: [
            { name: "From", value: `${SENDER_NAME} <${SENDER_EMAIL}>` },
            { name: "To", value: `Owner <${ACCOUNT_EMAIL}>` },
            { name: "Subject", value: RAW_SUBJECT },
          ],
          body: { data: base64UrlBody(`Hi Owner,\n\n${RAW_BODY_SECRET}\n\nRegards,\nAlice`) },
        },
      },
      {
        id: "msg-provider-id-BBB222",
        threadId,
        internalDate: String(Date.UTC(2026, 4, 20, 10, 30, 0)),
        labelIds: ["SENT"],
        payload: {
          headers: [
            { name: "From", value: `Owner <${ACCOUNT_EMAIL}>` },
            { name: "To", value: `${SENDER_NAME} <${SENDER_EMAIL}>` },
            { name: "Subject", value: `Re: ${RAW_SUBJECT}` },
          ],
          body: { data: base64UrlBody("Thanks Alice, reviewing now.") },
        },
      },
    ],
  };
}

const THREAD_ID = "thread-XYZ-789";

function mockRepository() {
  return {
    getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub"),
    getAccountEmailAddress: async (): Promise<AppResult<string>> => ok(ACCOUNT_EMAIL),
    getReplyContext: async (): Promise<AppResult<never>> =>
      err({ code: "UNUSED", message: "unused", statusHint: 500 }),
    getNewConversationContext: async (): Promise<AppResult<never>> =>
      err({ code: "UNUSED", message: "unused", statusHint: 500 }),
  };
}

function mockTransports(): {
  searchTransport: GmailSearchTransport;
  threadTransport: GmailThreadTransport;
} {
  const threadPayload = mockThreadPayload(THREAD_ID);
  const searchTransport: GmailSearchTransport = {
    searchThreads: async () => ({
      ok: true,
      status: 200,
      data: { threads: [{ id: THREAD_ID }] },
    }),
    fetchThread: async () => ({ ok: true, status: 200, data: threadPayload }),
  };
  const threadTransport: GmailThreadTransport = {
    fetchThread: async () => ({ ok: true, status: 200, data: threadPayload }),
    markThreadRead: async () => ({ ok: true, status: 200, data: null }),
  };
  return { searchTransport, threadTransport };
}

describe("GmailConnector.read (privacy)", () => {
  it("returns derived records with NO raw body, subject, email, display name, or per-message id", async () => {
    const { searchTransport, threadTransport } = mockTransports();
    const connector = new GmailConnector({
      repository: mockRepository(),
      searchTransport,
      threadTransport,
    });

    const result = await connector.read({
      kind: "email.thread",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.records).toHaveLength(1);
    const record = result.data.records[0]!;

    // The breadcrumb carries the thread id only.
    expect(record.connectorId).toBe("gmail");
    expect(record.kind).toBe("email.thread");
    expect(record.breadcrumb.provider).toBe("GMAIL");
    expect(record.breadcrumb.externalId).toBe(THREAD_ID);
    expect(record.occurredAt).toBeInstanceOf(Date);

    // THE LOAD-BEARING ASSERTION: serialize the entire returned record and confirm none of the raw
    // provider PII survives anywhere in it.
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain(RAW_BODY_SECRET);
    expect(serialized).not.toContain(RAW_SUBJECT);
    expect(serialized).not.toContain(SENDER_EMAIL);
    expect(serialized).not.toContain(SENDER_NAME);
    expect(serialized).not.toContain("msg-provider-id-AAA111");
    expect(serialized).not.toContain("msg-provider-id-BBB222");

    // Derived text is present (the synthesized summary), and participants are an opaque hash.
    expect(record.derived.length).toBeGreaterThan(0);
    expect(record.derived).not.toContain(RAW_BODY_SECRET);
    if (record.participantsHash) {
      expect(record.participantsHash).toMatch(/^[a-f0-9]{64}$/);
      expect(record.participantsHash).not.toContain(SENDER_EMAIL);
    }
  });

  it("passes the raw body to an injected synthesizer but never returns it", async () => {
    const { searchTransport, threadTransport } = mockTransports();
    const synthesize = vi.fn(() => "DERIVED-SUMMARY-NO-RAW");
    const connector = new GmailConnector({
      repository: mockRepository(),
      searchTransport,
      threadTransport,
      synthesize,
    });

    const result = await connector.read({
      kind: "email.thread",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });

    expect(result.ok).toBe(true);
    // The synthesizer DID see the raw body (synthesize-and-discard), proving the body is available
    // transiently for synthesis but not returned.
    expect(synthesize).toHaveBeenCalledTimes(1);
    const firstCall = synthesize.mock.calls[0] as unknown as [{ messages: unknown }];
    const passed = JSON.stringify(firstCall[0]);
    expect(passed).toContain(RAW_BODY_SECRET);
    if (result.ok) {
      expect(JSON.stringify(result.data)).not.toContain(RAW_BODY_SECRET);
      expect(result.data.records[0]!.derived).toBe("DERIVED-SUMMARY-NO-RAW");
    }
  });
});

describe("GmailConnector.act", () => {
  it("invokes the injected send and returns a SUBMITTED ActionOutcome", async () => {
    const send = vi.fn(async () => ok({ messageId: "m-1", threadId: THREAD_ID }));
    const repository = {
      ...mockRepository(),
      getReplyContext: async () =>
        ok({
          refreshToken: "rt",
          credentialId: "cred-1",
          from: ACCOUNT_EMAIL,
          to: SENDER_EMAIL,
          subject: null,
          inReplyTo: null,
          references: null,
        }),
    };
    const connector = new GmailConnector({ repository, send });

    const result = await connector.act({
      kind: "email.send",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      externalConversationId: THREAD_ID,
      body: "Sounds good, let's proceed.",
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.status).toBe("SUBMITTED");
      expect(result.data.externalId).toBe(THREAD_ID);
    }
  });
});

describe("GmailConnector.healthCheck", () => {
  it("returns ACTION_REQUIRED on a simulated expired/revoked refresh token", async () => {
    const connector = new GmailConnector({
      grantedScopes: [
        "openid",
        "email",
        "https://www.googleapis.com/auth/gmail.modify",
        "https://www.googleapis.com/auth/gmail.send",
      ],
      refreshProbe: async () =>
        err({ code: "OAUTH_REFRESH_FAILED", message: "invalid_grant", statusHint: 502 }),
    });

    const result = await connector.healthCheck();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.state).toBe("ACTION_REQUIRED");
    }
  });

  it("returns HEALTHY when the refresh probe succeeds", async () => {
    const connector = new GmailConnector({
      grantedScopes: [
        "openid",
        "email",
        "https://www.googleapis.com/auth/gmail.modify",
        "https://www.googleapis.com/auth/gmail.send",
      ],
      refreshProbe: async () => ok("fresh-access-token"),
    });

    const result = await connector.healthCheck();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.state).toBe("HEALTHY");
    }
  });

  it("returns ACTION_REQUIRED when granted scopes are insufficient", async () => {
    const connector = new GmailConnector({
      grantedScopes: ["openid", "email"],
      refreshProbe: async () => ok("fresh-access-token"),
    });

    const result = await connector.healthCheck();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.state).toBe("ACTION_REQUIRED");
    }
  });
});

describe("GmailConnector.capabilities", () => {
  it("advertises email.thread reads and email.send actions", () => {
    const caps = new GmailConnector().capabilities();
    expect(caps.connectorId).toBe("gmail");
    expect(caps.reads).toContain("email.thread");
    expect(caps.actions).toContain("email.send");
  });
});

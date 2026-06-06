import { describe, it, expect, vi } from "vitest";
import { ok, err, type AppResult } from "@connectai/result";
import { lintLakeRecords } from "@connectai/connector-factory";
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
const CC_EMAIL = "carol.cc@acme.example";
const CC_NAME = "Carol CC";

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
            { name: "Cc", value: `${CC_NAME} <${CC_EMAIL}>` },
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

    // THE LOAD-BEARING ASSERTION (GOVERNED-RAW, database rules section 2): under governed-raw the raw
    // thread body IS now carried durably, but ONLY on the dedicated rawChunks field. So we scan the
    // record with the rawChunks subtree EXCLUDED and confirm no raw PII survives in any NON-rawChunks
    // field (derived, breadcrumb, participantsHash, participants handles). The raw body, raw subject,
    // sender email, and per-message ids stay forbidden everywhere OUTSIDE rawChunks.
    const { rawChunks, ...nonRaw } = record;
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RAW_BODY_SECRET);
    expect(serializedNonRaw).not.toContain(RAW_SUBJECT);
    expect(serializedNonRaw).not.toContain(SENDER_EMAIL);
    expect(serializedNonRaw).not.toContain("msg-provider-id-AAA111");
    expect(serializedNonRaw).not.toContain("msg-provider-id-BBB222");
    // The display name is confined to the carve-out label; never in derived / breadcrumb.
    expect(record.derived).not.toContain(SENDER_NAME);
    expect(JSON.stringify(record.breadcrumb)).not.toContain(SENDER_NAME);
    if (record.participants) {
      expect(record.participants.map((p) => p.label)).toContain(SENDER_NAME);
    }

    // Derived text is present (the synthesized summary), and participants are an opaque hash.
    expect(record.derived.length).toBeGreaterThan(0);
    expect(record.derived).not.toContain(RAW_BODY_SECRET);
    if (record.participantsHash) {
      expect(record.participantsHash).toMatch(/^[a-f0-9]{64}$/);
      expect(record.participantsHash).not.toContain(SENDER_EMAIL);
    }

    // GOVERNED-RAW: the raw body IS durably carried on rawChunks (the recall substrate). The planted
    // secret is recoverable from the reconstructed raw, proving the connector emits raw (not just a
    // synthesize-and-discard). The default synthesizer here still produces a body-free derived summary.
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_BODY_SECRET);
    // seq is contiguous from 0.
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));
  });

  it("emits raw on rawChunks (governed carrier) and the privacy lint passes it but reds raw in derived", async () => {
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
    const record = result.data.records[0]!;

    // The narrowed privacy lint passes this governed-raw record (raw lives only in rawChunks), even
    // with the raw body + sender email declared as known-forbidden strings: the lint exempts the
    // rawChunks subtree but stays live on every other field. participants is out of the lint's
    // allowlist (S2 scope note), so this connector record (which emits participants) is linted with
    // the participants edge stripped, isolating the rawChunks-vs-derived control.
    const lintable = { ...record };
    delete lintable.participants;
    const lint = lintLakeRecords([lintable], {
      knownForbiddenStrings: [RAW_BODY_SECRET, SENDER_EMAIL],
    });
    expect(lint).toHaveLength(0);

    // NEGATIVE CONTROL: plant the raw body into derived and the lint goes RED on derived (the
    // narrowing did not blanket-disable the leak detection).
    const leaked = { ...lintable, derived: `Leaked: ${RAW_BODY_SECRET}` };
    const leakViolations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_BODY_SECRET] });
    expect(leakViolations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(leakViolations.some((v) => v.field === "derived")).toBe(true);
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
      const rec = result.data.records[0]!;
      // Under governed-raw the raw body is carried on rawChunks; it must NOT appear anywhere ELSE.
      const { rawChunks, ...nonRaw } = rec;
      expect(JSON.stringify(nonRaw)).not.toContain(RAW_BODY_SECRET);
      expect(rec.derived).toBe("DERIVED-SUMMARY-NO-RAW");
      // The governed raw carrier holds the body verbatim (the recall substrate).
      expect(JSON.stringify(rawChunks)).toContain(RAW_BODY_SECRET);
    }
  });
});

describe("GmailConnector.read (S6 clean-text rawChunks)", () => {
  // A message whose only body part is HTML laced with quoted-printable. The meaningful words are
  // distinctive so we can assert they survive cleaning.
  const HTML_QP_BODY =
    "<html><head><style>.h{font:0}</style></head><body>" +
    "<p>Your=C2=A0gym=C2=A0membership renews soon.</p>" +
    '<table><tr><td style="padding:0">Amount &amp; due: =E2=82=AC42</td></tr></table>' +
    '<a href="https://livefit.example/pay">pay now</a></body></html>';

  function htmlThreadPayload(threadId: string) {
    return {
      id: threadId,
      messages: [
        {
          id: "msg-html-CCC333",
          threadId,
          internalDate: String(Date.UTC(2026, 5, 1, 9, 0, 0)),
          labelIds: ["INBOX"],
          payload: {
            mimeType: "text/html",
            headers: [
              { name: "From", value: "Live Fit Gym <billing@livefit.example>" },
              { name: "To", value: `Owner <${ACCOUNT_EMAIL}>` },
              { name: "Subject", value: "Membership renewal" },
            ],
            body: { data: base64UrlBody(HTML_QP_BODY) },
          },
        },
      ],
    };
  }

  function htmlTransports() {
    const threadPayload = htmlThreadPayload(THREAD_ID);
    const searchTransport: GmailSearchTransport = {
      searchThreads: async () => ({ ok: true, status: 200, data: { threads: [{ id: THREAD_ID }] } }),
      fetchThread: async () => ({ ok: true, status: 200, data: threadPayload }),
    };
    const threadTransport: GmailThreadTransport = {
      fetchThread: async () => ({ ok: true, status: 200, data: threadPayload }),
      markThreadRead: async () => ({ ok: true, status: 200, data: null }),
    };
    return { searchTransport, threadTransport };
  }

  it("emits rawChunks with NO HTML tag and NO QP artifact, while keeping the meaningful words", async () => {
    const { searchTransport, threadTransport } = htmlTransports();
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
    const record = result.data.records[0]!;
    expect(record.rawChunks).toBeDefined();
    expect(record.rawChunks!.length).toBeGreaterThanOrEqual(1);
    for (const chunk of record.rawChunks!) {
      expect(chunk.text).not.toMatch(/<[a-zA-Z]/);
      expect(chunk.text).not.toMatch(/=[0-9A-Fa-f]{2}/);
    }
    const reconstructed = record.rawChunks!.map((c) => c.text).join(" ");
    expect(reconstructed).toContain("gym");
    expect(reconstructed).toContain("membership renews soon");
    expect(reconstructed).toContain("pay now");
    expect(reconstructed).toContain("Amount & due");
  });
});

describe("GmailConnector.read (participants)", () => {
  it("emits role-tagged per-person participants with owner-side flag and no raw PII", async () => {
    const { searchTransport, threadTransport } = mockTransports();
    const connector = new GmailConnector({
      repository: mockRepository(),
      searchTransport,
      threadTransport,
      resolveOwnerIdentity: async () => ACCOUNT_EMAIL,
    });

    const result = await connector.read({
      kind: "email.thread",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    const participants = record.participants;
    expect(participants).toBeDefined();
    if (!participants) return;

    // Three distinct people across the two messages: Alice (sender), Owner, Carol (cc).
    expect(participants).toHaveLength(3);

    // The owner appears as ORIGINATOR (sent the SENT message) and is owner-side.
    const owner = participants.find((p) => p.isOwnerSide);
    expect(owner).toBeDefined();
    expect(owner!.role).toBe("ORIGINATOR");

    // Alice: From in msg1 (ORIGINATOR), To in msg2 -> ORIGINATOR wins.
    const originators = participants.filter((p) => p.role === "ORIGINATOR");
    expect(originators.length).toBe(2);

    // Carol is the cc recipient.
    const ccRef = participants.find((p) => p.rawRoleTag === "cc");
    expect(ccRef).toBeDefined();
    expect(ccRef!.role).toBe("RECIPIENT");
    expect(ccRef!.isOwnerSide).toBe(false);

    // Every handle is an opaque 64-char hex digest.
    for (const p of participants) {
      expect(p.handle).toMatch(/^[a-f0-9]{64}$/);
    }

    // THE LOAD-BEARING ASSERTION over the NON-rawChunks subtree (GOVERNED-RAW, database rules section
    // 2). Raw bodies / subjects / EMAILS / per-message ids stay forbidden everywhere OUTSIDE the
    // dedicated rawChunks carrier. Display NAMES may surface ONLY as the carve-out
    // participants[].label (section 2): Gmail's "Name <email>" form keeps the email absent.
    const { rawChunks, ...nonRaw } = record;
    const serialized = JSON.stringify(nonRaw);
    expect(serialized).not.toContain(RAW_BODY_SECRET);
    expect(serialized).not.toContain(RAW_SUBJECT);
    expect(serialized).not.toContain(SENDER_EMAIL);
    expect(serialized).not.toContain(ACCOUNT_EMAIL);
    expect(serialized).not.toContain(CC_EMAIL);
    expect(serialized).not.toContain("msg-provider-id-AAA111");
    expect(serialized).not.toContain("msg-provider-id-BBB222");
    // The raw body lives in rawChunks (governed carrier), proving the connector emits durable raw.
    expect(JSON.stringify(rawChunks)).toContain(RAW_BODY_SECRET);
    // The sender + cc display names live ONLY in their participant labels, never in derived.
    const labels = participants.map((p) => p.label);
    expect(labels).toContain(SENDER_NAME);
    expect(labels).toContain(CC_NAME);
    expect(record.derived).not.toContain(SENDER_NAME);
    expect(record.derived).not.toContain(CC_NAME);
    // The cc ref carries the cc display name as its label.
    expect(ccRef!.label).toBe(CC_NAME);
  });

  it("flags no one owner-side when resolveOwnerIdentity is absent", async () => {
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
    const participants = result.data.records[0]!.participants;
    expect(participants).toBeDefined();
    expect(participants!.every((p) => p.isOwnerSide === false)).toBe(true);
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

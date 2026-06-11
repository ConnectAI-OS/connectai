// Intercom connector contract test: golden harness plus an offline fixture client. The fixture's raw
// message text, subject, names, emails, and participant ids are listed in knownForbiddenStrings, so the
// harness proves none of them leak into a NON-rawChunks field. The governed-raw block below proves the
// SAME conversation text IS durably carried on rawChunks (database rules section 2): chunked, seq-ordered,
// reconstructable, and excluded from every other field.

import { ok } from "@connectai/result";
import { describe, expect, it } from "vitest";
import { lintLakeRecords } from "@connectai/connector-factory";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { IntercomConnector, type IntercomClient } from "../intercom-connector.js";
import { createIntercomTransport } from "../intercom/transport.js";

const CONVERSATION_ID = "503";
const UPDATED_AT = "2026-06-03T17:30:00.000Z";
const RAW_SUBJECT = "Billing export broken for Acme";
const RAW_BODY =
  "Dana Park cannot export invoices and shared the customer address dana@acme.example.";
const RAW_PART =
  "Evan Rao replied that CSV exports fail when the date filter is empty.";
const CONTACT_NAME = "Dana Park";
const ADMIN_NAME = "Evan Rao";
const CONTACT_EMAIL = "dana@acme.example";
const ADMIN_EMAIL = "evan@connectai.example";
const CONTACT_ID = "contact_abc123";
const ADMIN_ID = "admin_def456";

function fixtureClient(): IntercomClient {
  return {
    async listConversations() {
      return ok({
        items: [
          {
            externalId: CONVERSATION_ID,
            occurredAt: new Date(UPDATED_AT),
            rawText: `${RAW_SUBJECT}\n${RAW_BODY}\n${RAW_PART}`,
            participantHandles: [CONTACT_ID, ADMIN_ID],
            status: "open",
            priority: "priority",
            slaStatus: "active",
            aiResolutionState: "escalated",
            salesOutcome: "escalated_to_support",
          },
        ],
        nextCursor: UPDATED_AT,
      });
    },
    async identify() {
      return ok("abc123");
    },
  };
}

const synthesize = () =>
  "Intercom support ticket: open priority issue. Pain: billing data cannot be downloaded. Product gap: date-filter edge case. Resolution: escalated to support.";

runConnectorContractTests({
  makeConnector: () => new IntercomConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "intercom", reads: ["support.ticket"], actions: [] },
  reads: [
    {
      name: "recent support conversations",
      query: { kind: "support.ticket", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        RAW_SUBJECT,
        RAW_BODY,
        RAW_PART,
        CONTACT_NAME,
        ADMIN_NAME,
        CONTACT_EMAIL,
        ADMIN_EMAIL,
        CONTACT_ID,
        ADMIN_ID,
      ],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "contact email leaked into derived",
      records: [
        {
          connectorId: "intercom",
          kind: "support.ticket",
          derived: "Ticket from dana@acme.example about billing export.",
          breadcrumb: { provider: "INTERCOM", externalId: CONVERSATION_ID },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("IntercomConnector governed-raw rawChunks", () => {
  async function readFirst() {
    const connector = new IntercomConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "support.ticket",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("read failed");
    const record = result.data.records[0]!;
    return record;
  }

  it("emits rawChunks carrying the conversation message text", async () => {
    const record = await readFirst();
    expect(record.rawChunks).toBeDefined();
    expect(record.rawChunks!.length).toBeGreaterThanOrEqual(1);

    const reconstructed = record.rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain("CSV exports fail when the date filter is empty");
    expect(reconstructed).toContain(RAW_SUBJECT);
  });

  it("numbers rawChunks contiguously from 0", async () => {
    const record = await readFirst();
    record.rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));
  });

  it("keeps raw bodies, subject, email, and ids OFF every non-rawChunks field", async () => {
    const record = await readFirst();
    const { rawChunks, ...nonRaw } = record;
    void rawChunks;
    const serialized = JSON.stringify(nonRaw);
    for (const forbidden of [RAW_SUBJECT, RAW_BODY, RAW_PART, CONTACT_EMAIL, CONTACT_ID, ADMIN_ID]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("emits an empty rawChunks array for an empty conversation", async () => {
    const emptyClient: IntercomClient = {
      async listConversations() {
        return ok({
          items: [
            {
              externalId: "empty-1",
              occurredAt: new Date(UPDATED_AT),
              rawText: "   \n  ",
              participantHandles: [CONTACT_ID],
              status: "closed",
            },
          ],
        });
      },
      async identify() {
        return ok("abc123");
      },
    };
    const connector = new IntercomConnector({ client: emptyClient, synthesize });
    const result = await connector.read({
      kind: "support.ticket",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("read failed");
    const record = result.data.records[0]!;
    // windowRawText returns [] for whitespace-only raw, so the connector emits an empty rawChunks array (the key is always present).
    expect(record.rawChunks).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(record, "rawChunks")).toBe(true);
  });

  it("passes the privacy lint with the raw text as knownForbiddenStrings", async () => {
    const record = await readFirst();
    // The raw IS durable on rawChunks (lint skips that subtree); it must not appear anywhere else.
    const violations = lintLakeRecords([record], {
      knownForbiddenStrings: [RAW_SUBJECT, RAW_BODY, RAW_PART, CONTACT_EMAIL, CONTACT_ID, ADMIN_ID],
    });
    expect(violations, JSON.stringify(violations, null, 2)).toHaveLength(0);
  });
});

function intercomJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createIntercomTransport", () => {
  it("resumes a capped page without skipping conversations with the same updated_at second", async () => {
    const updatedAt = 1_780_000_000;
    const fetcher = (async (url: string, init?: RequestInit) => {
      if (url.includes("/conversations/search")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          pagination?: { starting_after?: string };
        };
        if (body.pagination?.starting_after === "cursor-after-first") {
          return intercomJson({
            conversations: [{ id: "conversation-second" }],
            pages: { next: null },
          });
        }
        return intercomJson({
          conversations: [{ id: "conversation-first" }],
          pages: { next: { starting_after: "cursor-after-first" } },
        });
      }
      if (url.includes("/conversations/conversation-first")) {
        return intercomJson({
          id: "conversation-first",
          updated_at: updatedAt,
          state: "open",
          source: { body: "First body", author: { id: "contact-1" } },
          conversation_parts: { conversation_parts: [] },
        });
      }
      if (url.includes("/conversations/conversation-second")) {
        return intercomJson({
          id: "conversation-second",
          updated_at: updatedAt,
          state: "open",
          source: { body: "Second body", author: { id: "contact-2" } },
          conversation_parts: { conversation_parts: [] },
        });
      }
      return intercomJson({ app: { id_code: "app" } });
    }) as unknown as typeof fetch;

    const client = createIntercomTransport({ token: "token", fetcher });
    const first = await client.listConversations({ window: { limit: 1 } });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.items.map((item) => item.externalId)).toEqual(["conversation-first"]);
    expect(first.data.nextCursor).toContain("cursor-after-first");

    const second = await client.listConversations({
      window: { sinceCursor: first.data.nextCursor, limit: 1 },
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.items.map((item) => item.externalId)).toEqual(["conversation-second"]);
  });

  // Raw-safety proven against the REAL toConversation assembler (not an injected fixture rawText). The
  // assembler must: assemble rawText from source.subject + source.body + conversation_parts[].body ONLY;
  // collect participantHandles from AUTHOR ids ONLY (contact/admin id), never the per-message part id;
  // and keep names/emails/the part id off both rawText and participantHandles. The connector then windows
  // that rawText onto the durable rawChunks substrate, where the governed-raw invariant lives.
  it("assembles rawText + author-only handles and excludes names/emails/part-id (real assembler)", async () => {
    const contactId = "contact_abc123";
    const adminId = "admin_def456";
    const partId = "part_zzz999";
    // PII (display names + emails) lives ONLY in author/contact metadata fields, never in body prose, so
    // the assertions below prove the assembler excludes author metadata (not that it happens to dedupe
    // strings that also appear in a body). The body content is deliberately PII-free.
    const contactName = "Dana Park";
    const adminName = "Evan Rao";
    const contactEmail = "dana@acme.example";
    const adminEmail = "evan@connectai.example";
    const subject = "Billing export broken for Acme";
    const sourceBody = "Customer cannot export invoices for the current month.";
    // An HTML part body: the visible text is content, but the <a href> and its token are markup that the
    // shared cleanRawText MUST strip out of the durable rawChunks.
    const trackingToken = "trk_7f3a9c0e_secret";
    const partVisibleText = "CSV exports fail when the date filter is empty";
    const partBodyHtml =
      `<div>${partVisibleText}. ` +
      `<a href="https://t.example/c?u=${trackingToken}">details</a></div>`;

    const fetcher = (async (url: string) => {
      if (url.includes("/conversations/search")) {
        return intercomJson({
          conversations: [{ id: "503" }],
          pages: { next: null },
        });
      }
      if (url.includes("/conversations/503")) {
        return intercomJson({
          id: "503",
          updated_at: 1_780_000_000,
          state: "open",
          priority: "priority",
          source: {
            subject,
            body: sourceBody,
            author: { id: contactId, name: contactName, email: contactEmail },
          },
          contacts: {
            contacts: [{ id: contactId, name: contactName, email: contactEmail }],
          },
          teammates: {
            admins: [{ id: adminId, name: adminName, email: adminEmail }],
          },
          conversation_parts: {
            conversation_parts: [
              {
                id: partId,
                body: partBodyHtml,
                author: { id: adminId, name: adminName, email: adminEmail },
              },
            ],
          },
        });
      }
      return intercomJson({ app: { id_code: "app" } });
    }) as unknown as typeof fetch;

    const client = createIntercomTransport({ token: "token", fetcher });
    const listed = await client.listConversations({ window: {} });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const conv = listed.data.items[0]!;

    // rawText carries all three bodies (subject + source body + the part's visible text).
    expect(conv.rawText).toContain(subject);
    expect(conv.rawText).toContain(sourceBody);
    expect(conv.rawText).toContain(partVisibleText);

    // participantHandles are AUTHOR ids ONLY: the contact id and the admin id, never the per-message part
    // id. (The part author is the admin, so the admin id appears; the part's OWN id must not.)
    expect(conv.participantHandles).toContain(contactId);
    expect(conv.participantHandles).toContain(adminId);
    expect(conv.participantHandles).not.toContain(partId);

    // Names, emails, and the part id are excluded from rawText and from participantHandles.
    const handlesSerialized = JSON.stringify(conv.participantHandles);
    for (const forbidden of [contactName, adminName, contactEmail, adminEmail, partId]) {
      expect(conv.rawText).not.toContain(forbidden);
      expect(handlesSerialized).not.toContain(forbidden);
    }

    // Run the assembled rawText through the SAME connector path onto durable rawChunks, then prove the
    // HTML <a href> and its tracking token were stripped by cleanRawText and never reach the substrate.
    const connector = new IntercomConnector({
      client: {
        async listConversations() {
          return ok({ items: [conv] });
        },
        async identify() {
          return ok("app");
        },
      },
      synthesize,
    });
    const read = await connector.read({
      kind: "support.ticket",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const record = read.data.records[0]!;
    const reconstructed = (record.rawChunks ?? []).map((c) => c.text).join("");
    expect(reconstructed).toContain(partVisibleText);
    expect(reconstructed).not.toContain(trackingToken);
    expect(reconstructed).not.toContain("href");
    expect(reconstructed).not.toContain("t.example");
  });
});

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import {
  Microsoft365Connector,
  MICROSOFT_365_CONNECTOR_SCOPES,
  type Microsoft365Client,
  type Microsoft365Record,
} from "../microsoft-365-connector.js";

const MAIL_SUBJECT = "Renewal risk for Northwind";
const MAIL_BODY = "Adele Vance said the account may churn unless support responds by Friday.";
const EVENT_TITLE = "Northwind executive review";
const EVENT_BODY = "Adele Vance and Diego Rivera discussed the renewal blockers.";
const DOC_TITLE = "Northwind Success Plan";
const DOC_BODY = "The document names Diego Rivera as owner of the renewal recovery plan.";
const TEAMS_BODY = "Adele Vance asked Diego Rivera to prepare the mitigation plan in Teams.";
const USER_A = "adele@northwind.example";
const USER_B = "diego@connectai.example";

function record(
  externalId: string,
  rawText: string,
  permalink: string,
): Microsoft365Record {
  return {
    externalId,
    occurredAt: new Date("2026-06-04T15:30:00.000Z"),
    rawText,
    participantHandles: [USER_A, USER_B],
    permalink,
    messageCount: 2,
    lastMessageDirection: "INBOUND",
  };
}

function fixtureClient(): Microsoft365Client {
  return {
    async listMailThreads() {
      return ok({
        items: [
          record(
            "outlook-thread-1",
            `${MAIL_SUBJECT}\n${MAIL_BODY}`,
            "https://outlook.office.com/mail/inbox/id/outlook-thread-1",
          ),
        ],
        nextCursor: "mail-cursor-1",
      });
    },
    async listCalendarEvents() {
      return ok({
        items: [
          record(
            "calendar-event-1",
            `${EVENT_TITLE}\n${EVENT_BODY}`,
            "https://outlook.office.com/calendar/item/calendar-event-1",
          ),
        ],
        nextCursor: "calendar-cursor-1",
      });
    },
    async listDocuments() {
      return ok({
        items: [
          record(
            "drive-item-1",
            `${DOC_TITLE}\n${DOC_BODY}`,
            "https://contoso.sharepoint.com/docs/drive-item-1",
          ),
        ],
        nextCursor: "document-cursor-1",
      });
    },
    async listTeamsThreads() {
      return ok({
        items: [
          record(
            "team-channel-1:thread-1",
            TEAMS_BODY,
            "https://teams.microsoft.com/l/message/team-channel-1/thread-1",
          ),
        ],
        nextCursor: "teams-cursor-1",
      });
    },
    async healthCheck() {
      return ok("microsoft-graph-user");
    },
  };
}

const synthesize = () =>
  "Microsoft 365 source indicates a renewal risk and assigns an owner for mitigation.";

describe("Microsoft365Connector capabilities", () => {
  it("advertises User.Read because OAuth connect resolves the Graph /me profile", () => {
    expect(MICROSOFT_365_CONNECTOR_SCOPES).toEqual(
      expect.arrayContaining(["offline_access", "User.Read", "Mail.Read"]),
    );
    expect(new Microsoft365Connector().capabilities().scopes).toEqual(
      expect.arrayContaining(["offline_access", "User.Read", "Mail.Read"]),
    );
  });
});

runConnectorContractTests({
  makeConnector: () =>
    new Microsoft365Connector({ client: fixtureClient(), synthesize }),
  expect: {
    connectorId: "microsoft-365",
    reads: ["email.thread", "calendar.event", "document", "chat.thread"],
    actions: [],
  },
  reads: [
    {
      name: "Outlook mail threads",
      query: { kind: "email.thread", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [MAIL_SUBJECT, MAIL_BODY, USER_A, USER_B],
      minRecords: 1,
    },
    {
      name: "Outlook calendar events",
      query: {
        kind: "calendar.event",
        workspaceId: "w1",
        providerAccountId: "a1",
      },
      knownForbiddenStrings: [EVENT_TITLE, EVENT_BODY, USER_A, USER_B],
      minRecords: 1,
    },
    {
      name: "OneDrive and SharePoint documents",
      query: { kind: "document", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [DOC_TITLE, DOC_BODY, USER_A, USER_B],
      minRecords: 1,
    },
    {
      name: "Teams chat threads",
      query: { kind: "chat.thread", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [TEAMS_BODY, USER_A, USER_B],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "Microsoft 365 email leaked into derived",
      records: [
        {
          connectorId: "microsoft-365",
          kind: "email.thread",
          derived: "Adele can be reached at adele@northwind.example.",
          breadcrumb: {
            provider: "MICROSOFT_365",
            externalId: "outlook-thread-1",
            permalink: "https://outlook.office.com/mail/inbox/id/outlook-thread-1",
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("Microsoft365Connector.read (governed raw)", () => {
  const cases: ReadonlyArray<{
    kind: "email.thread" | "calendar.event" | "document" | "chat.thread";
    title?: string;
    body: string;
  }> = [
    { kind: "email.thread", title: MAIL_SUBJECT, body: MAIL_BODY },
    { kind: "calendar.event", title: EVENT_TITLE, body: EVENT_BODY },
    { kind: "document", title: DOC_TITLE, body: DOC_BODY },
    { kind: "chat.thread", body: TEAMS_BODY },
  ];

  for (const { kind, title, body } of cases) {
    it(`emits ${kind} rawText on rawChunks (recoverable) and NOWHERE else`, async () => {
      const connector = new Microsoft365Connector({
        client: fixtureClient(),
        synthesize,
      });
      const result = await connector.read({
        kind,
        workspaceId: "w1",
        providerAccountId: "a1",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const record = result.data.records[0]!;

      // GOVERNED-RAW: the mail/event/doc/Teams text IS carried durably, but ONLY on rawChunks.
      const { rawChunks, ...nonRaw } = record;
      expect(rawChunks).toBeDefined();
      expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
      const reconstructed = rawChunks!.map((c) => c.text).join("");
      if (title) expect(reconstructed).toContain(title);
      expect(reconstructed).toContain(body);
      // seq is contiguous from 0.
      rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

      // The raw body / subject / participant emails appear NOWHERE outside rawChunks.
      const serializedNonRaw = JSON.stringify(nonRaw);
      if (title) expect(serializedNonRaw).not.toContain(title);
      expect(serializedNonRaw).not.toContain(body);
      expect(serializedNonRaw).not.toContain(USER_A);
      expect(serializedNonRaw).not.toContain(USER_B);

      // The lint PASSES the governed-raw record (raw only in rawChunks)...
      const forbidden = [body, USER_A, USER_B, ...(title ? [title] : [])];
      const clean = lintLakeRecords([record], { knownForbiddenStrings: forbidden });
      expect(clean).toHaveLength(0);
      // ...but REDS raw planted into derived (negative control).
      const leaked = { ...record, derived: `Leaked: ${body}` };
      const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [body] });
      expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
      expect(violations.some((v) => v.field === "derived")).toBe(true);
    });
  }

  it("emits an EMPTY rawChunks array (and still a derived record) when the item carries no raw text", async () => {
    const emptyClient: Microsoft365Client = {
      async listMailThreads() {
        return ok({
          items: [
            {
              externalId: "outlook-thread-empty",
              occurredAt: new Date("2026-06-04T15:30:00.000Z"),
              rawText: "   \n  ", // whitespace-only: windowRawText must yield no chunks
              participantHandles: [USER_A, USER_B],
              permalink: "https://outlook.office.com/mail/inbox/id/outlook-thread-empty",
              messageCount: 1,
              lastMessageDirection: "OUTBOUND",
            },
          ],
        });
      },
      async listCalendarEvents() {
        return ok({ items: [] });
      },
      async listDocuments() {
        return ok({ items: [] });
      },
      async listTeamsThreads() {
        return ok({ items: [] });
      },
      async healthCheck() {
        return ok("microsoft-graph-user");
      },
    };
    const connector = new Microsoft365Connector({ client: emptyClient, synthesize });
    const result = await connector.read({
      kind: "email.thread",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    // No raw text -> rawChunks is an empty array now (the key is always present).
    expect(record.rawChunks).toEqual([]);
    // The derived record is still produced (synthesized), with breadcrumb + opaque handle intact.
    expect(record.derived.length).toBeGreaterThan(0);
    expect(record.breadcrumb.externalId).toBe("outlook-thread-empty");
    expect(typeof record.participantsHash).toBe("string");
    // And still no participant email anywhere on the record.
    expect(JSON.stringify(record)).not.toContain(USER_A);
  });

  it("rejects an unsupported read kind", async () => {
    const connector = new Microsoft365Connector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "unsupported.kind",
      workspaceId: "w1",
      providerAccountId: "a1",
    } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("MICROSOFT_365_READ_KIND_UNSUPPORTED");
  });
});

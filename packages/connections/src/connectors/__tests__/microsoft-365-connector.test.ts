import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import {
  Microsoft365Connector,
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
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

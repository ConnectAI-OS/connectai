// Intercom connector contract test: golden harness plus an offline fixture client. The fixture's raw
// message text, subject, names, emails, and participant ids are listed in knownForbiddenStrings, so the
// harness proves synthesize-and-discard actually discarded them from returned LakeRecords.

import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { IntercomConnector, type IntercomClient } from "../intercom-connector.js";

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
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

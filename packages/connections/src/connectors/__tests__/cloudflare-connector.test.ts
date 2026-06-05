import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import {
  CloudflareConnector,
  type CloudflareClient,
} from "../cloudflare-connector.js";

const RAW_SECURITY_EVENT =
  "WAF blocked requests from 203.0.113.42 using User-Agent BadBot/1.0 against /admin/export.";
const RAW_AUDIT_LOG =
  "Avery Stone changed SSL mode on example.com from flexible to full at 2026-06-04T15:20:00Z.";
const ACTOR_EMAIL = "avery@example.com";
const ACTOR_ID = "cloudflare-user-123";
const ZONE_ID = "zone-123";

function fixtureClient(): CloudflareClient {
  return {
    async listFindings() {
      return ok({
        items: [
          {
            externalId: `${ZONE_ID}:security-event-1`,
            occurredAt: new Date("2026-06-04T15:18:00.000Z"),
            rawText: RAW_SECURITY_EVENT,
            participantHandles: [ACTOR_ID, ACTOR_EMAIL],
            permalink:
              "https://dash.cloudflare.com/account-123/example.com/security/events",
            severity: "HIGH",
            source: "SECURITY_EVENT",
          },
          {
            externalId: `${ZONE_ID}:audit-log-1`,
            occurredAt: new Date("2026-06-04T15:20:00.000Z"),
            rawText: RAW_AUDIT_LOG,
            participantHandles: [ACTOR_ID, ACTOR_EMAIL],
            permalink:
              "https://dash.cloudflare.com/account-123/audit-log/audit-log-1",
            severity: "MEDIUM",
            source: "AUDIT_LOG",
          },
        ],
        nextCursor: "2026-06-04T15:20:00.000Z",
      });
    },
    async healthCheck() {
      return ok("cloudflare-account-123");
    },
  };
}

const synthesize = () =>
  "Cloudflare finding shows elevated security or configuration risk and recommends owner review.";

runConnectorContractTests({
  makeConnector: () => new CloudflareConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "cloudflare", reads: ["issue.item"], actions: [] },
  reads: [
    {
      name: "read-only infrastructure and security findings",
      query: { kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        RAW_SECURITY_EVENT,
        RAW_AUDIT_LOG,
        "203.0.113.42",
        "BadBot/1.0",
        "/admin/export",
        "Avery Stone",
        ACTOR_EMAIL,
        ACTOR_ID,
      ],
      minRecords: 2,
    },
  ],
  negativePrivacyCases: [
    {
      name: "Cloudflare actor email leaked into derived",
      records: [
        {
          connectorId: "cloudflare",
          kind: "issue.item",
          derived: "SSL mode was changed by avery@example.com.",
          breadcrumb: {
            provider: "CLOUDFLARE",
            externalId: `${ZONE_ID}:audit-log-1`,
            permalink:
              "https://dash.cloudflare.com/account-123/audit-log/audit-log-1",
          },
          occurredAt: null,
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

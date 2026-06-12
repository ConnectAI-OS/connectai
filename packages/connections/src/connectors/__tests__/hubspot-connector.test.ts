import { describe, expect, it } from "vitest";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import type { LakeRecord, ReadQuery } from "@connectai/connectors-core";
import {
  HubSpotConnector,
  type HubSpotClient,
  type HubSpotDeal,
} from "../hubspot-connector.js";
import { createHubSpotTransport } from "../hubspot/transport.js";

const RAW_DEAL_NAME = "Confidential Renewal Delta";
const RAW_CONTACT_EMAIL = "buyer@example.com";
const RAW_COMPANY_NAME = "Acme Confidential Holdings";
const RAW_NOTE_TEXT = "The buyer mentioned budget concerns in the private CRM note.";

const fixtureDeal: HubSpotDeal = {
  externalId: "123456789",
  occurredAt: new Date("2026-05-20T12:00:00.000Z"),
  signal: {
    stage: "contractsent",
    pipeline: "default",
    amountClass: "large",
    closeTiming: "next_30_days",
    ownerAssigned: true,
    companyAssociationCount: 1,
    contactAssociationCount: 2,
    recentEngagementSignal: "stale",
    salesActivityCount: 4,
    contactedCount: 2,
    stalled: true,
    updatedAt: new Date("2026-05-20T12:00:00.000Z"),
  },
  participantHandles: ["owner:42", "company:77", "contact:88", "contact:99"],
  // GOVERNED-RAW substrate: the deal's free text. Carries the planted raw values; these are allowed
  // durable ONLY on the rawChunks the connector windows from this, never on any other LakeRecord field.
  rawText: `Deal: ${RAW_DEAL_NAME}\n\nNotes: ${RAW_NOTE_TEXT} (${RAW_CONTACT_EMAIL}, ${RAW_COMPANY_NAME})`,
  permalink: "https://app.hubspot.com/contacts/555/record/0-3/123456789",
};

const fixtureClient: HubSpotClient = {
  async listDeals() {
    return {
      ok: true,
      data: {
        items: [fixtureDeal],
        nextCursor: "2026-05-20T12:00:00.000Z",
      },
    };
  },
  async ping() {
    return { ok: true, data: "hubspot" };
  },
};

const crmQuery: ReadQuery = {
  kind: "crm.record",
  workspaceId: "w1",
  providerAccountId: "pa1",
};

runConnectorContractTests({
  makeConnector: () => new HubSpotConnector({ client: fixtureClient }),
  expect: {
    connectorId: "hubspot",
    reads: ["crm.record"],
    actions: [],
  },
  reads: [
    {
      name: "derived CRM deal signal",
      query: crmQuery,
      minRecords: 1,
      knownForbiddenStrings: [
        RAW_DEAL_NAME,
        RAW_CONTACT_EMAIL,
        RAW_COMPANY_NAME,
        RAW_NOTE_TEXT,
      ],
    },
  ],
  negativePrivacyCases: [
    {
      name: "email leak in derived CRM text",
      expectRule: "CONTAINS_EMAIL",
      records: [
        {
          connectorId: "hubspot",
          kind: "crm.record",
          derived: `Leaked ${RAW_CONTACT_EMAIL}`,
          breadcrumb: { provider: "HUBSPOT", externalId: "123456789" },
          occurredAt: new Date("2026-05-20T12:00:00.000Z"),
          rawChunks: [],
        },
      ],
    },
    {
      name: "verbatim raw deal leak",
      expectRule: "VERBATIM_LEAK",
      knownForbiddenStrings: [RAW_DEAL_NAME],
      records: [
        {
          connectorId: "hubspot",
          kind: "crm.record",
          derived: `HubSpot deal ${RAW_DEAL_NAME}`,
          breadcrumb: { provider: "HUBSPOT", externalId: "123456789" },
          occurredAt: new Date("2026-05-20T12:00:00.000Z"),
          rawChunks: [],
        },
      ],
    },
  ],
});

describe("HubSpotConnector", () => {
  it("maps missing CRM scopes to ACTION_REQUIRED", async () => {
    const connector = new HubSpotConnector({
      client: fixtureClient,
      scopes: ["oauth", "crm.objects.deals.read"],
    });
    const health = await connector.healthCheck();
    expect(health.ok).toBe(true);
    if (!health.ok) return;
    expect(health.data.state).toBe("ACTION_REQUIRED");
    if (health.data.state !== "ACTION_REQUIRED") return;
    expect(health.data.reason).toContain("crm.objects.companies.read");
  });
});

describe("createHubSpotTransport", () => {
  it("assembles deal free text into rawText and keeps amounts/ids out of it", async () => {
    const fetcher = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const href = String(url);
      if (init?.method === "POST" && href.endsWith("/crm/objects/2026-03/deals/search")) {
        return Response.json({
          results: [{ id: "123456789" }],
        });
      }
      if (init?.method === "GET" && href.includes("/crm/objects/2026-03/deals/123456789")) {
        return Response.json({
          id: "123456789",
          url: "https://app.hubspot.com/contacts/555/record/0-3/123456789",
          updatedAt: "2026-05-20T12:00:00.000Z",
          properties: {
            dealname: RAW_DEAL_NAME,
            description: RAW_NOTE_TEXT,
            amount: "120000",
            closedate: "2026-06-15",
            dealstage: "contractsent",
            pipeline: "default",
            hubspot_owner_id: "42",
            hs_lastmodifieddate: "2026-05-20T12:00:00.000Z",
            notes_last_contacted: "2026-04-01T12:00:00.000Z",
            num_contacted_notes: "2",
            num_notes: "4",
          },
          associations: {
            companies: { results: [{ id: "77", type: "deal_to_company" }] },
            contacts: {
              results: [
                { id: "88", type: "deal_to_contact" },
                { id: "99", type: "deal_to_contact" },
              ],
            },
          },
        });
      }
      return Response.json({ message: "unexpected request" }, { status: 500 });
    };

    const client = createHubSpotTransport({
      accessToken: "hs-access",
      fetcher,
      options: { hubId: "555" },
    });
    const result = await client.listDeals({ window: { limit: 1 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(1);
    const deal = result.data.items[0];
    expect(deal).toBeDefined();

    // GOVERNED-RAW: the deal's free text (name + description / note body) is assembled onto rawText, the
    // durable retrieval substrate the connector windows onto rawChunks.
    expect(deal?.rawText).toContain(RAW_DEAL_NAME);
    expect(deal?.rawText).toContain(RAW_NOTE_TEXT);

    // Pure ids and the exact amount must NOT enter rawText (skip numeric/id-only fields).
    expect(deal?.rawText).not.toContain("120000");
    expect(deal?.rawText).not.toContain("123456789");

    // The signal still carries amount CLASS, not the figure, and ids stay opaque handles.
    expect(deal?.signal.amountClass).toBe("large");
    expect(deal?.participantHandles).toEqual([
      "owner:42",
      "company:77",
      "contact:88",
      "contact:99",
    ]);
    // The amount figure never leaks into the signal object itself.
    expect(JSON.stringify(deal?.signal)).not.toContain("120000");
  });

  it("keeps raw off every non-rawChunks LakeRecord field", async () => {
    const connector = new HubSpotConnector({ client: fixtureClient });
    const read = await connector.read(crmQuery);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const record = read.data.records[0] as LakeRecord | undefined;
    expect(record).toBeDefined();
    expect(record?.breadcrumb.provider).toBe("HUBSPOT");
    expect(record?.participantsHash).toMatch(/^[a-f0-9]{64}$/);
    // The raw free-text lives ONLY on rawChunks: strip it and nothing else may echo any raw value.
    const nonRaw: Partial<LakeRecord> = { ...(record as LakeRecord) };
    delete nonRaw.rawChunks;
    const nonRawJson = JSON.stringify(nonRaw);
    expect(nonRawJson).not.toContain(RAW_DEAL_NAME);
    expect(nonRawJson).not.toContain(RAW_NOTE_TEXT);
    expect(nonRawJson).not.toContain(RAW_CONTACT_EMAIL);
    expect(nonRawJson).not.toContain(RAW_COMPANY_NAME);
  });

  it("emits governed-raw rawChunks carrying the deal free text (database rules section 2)", async () => {
    const connector = new HubSpotConnector({ client: fixtureClient });
    const read = await connector.read(crmQuery);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const record = read.data.records[0] as LakeRecord | undefined;
    expect(record).toBeDefined();
    const rawChunks = record?.rawChunks;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    // seq is contiguous from 0.
    rawChunks!.forEach((chunk, i) => expect(chunk.seq).toBe(i));
    // The raw substrate reconstructs to the planted free text.
    const reconstructed = rawChunks!.map((chunk) => chunk.text).join("");
    expect(reconstructed).toContain(RAW_DEAL_NAME);
    expect(reconstructed).toContain(RAW_NOTE_TEXT);
  });
});

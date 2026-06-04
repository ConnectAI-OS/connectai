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
        },
      ],
    },
  ],
});

describe("HubSpotConnector", () => {
  it("maps missing CRM scopes to ACTION_REQUIRED", async () => {
    const connector = new HubSpotConnector({
      client: fixtureClient,
      scopes: ["oauth"],
    });
    const health = await connector.healthCheck();
    expect(health.ok).toBe(true);
    if (!health.ok) return;
    expect(health.data.state).toBe("ACTION_REQUIRED");
    if (health.data.state === "ACTION_REQUIRED") {
      expect(health.data.reason).toContain("crm.objects.deals.read");
    }
  });
});

describe("createHubSpotTransport", () => {
  it("reduces raw HubSpot deal JSON to safe signal data", async () => {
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
    const serialized = JSON.stringify(result.data.items);
    expect(serialized).not.toContain(RAW_DEAL_NAME);
    expect(serialized).not.toContain(RAW_CONTACT_EMAIL);
    expect(serialized).not.toContain(RAW_COMPANY_NAME);
    expect(serialized).not.toContain(RAW_NOTE_TEXT);
    expect(serialized).not.toContain("120000");
    expect(result.data.items[0]?.signal.amountClass).toBe("large");
    expect(result.data.items[0]?.participantHandles).toEqual([
      "owner:42",
      "company:77",
      "contact:88",
      "contact:99",
    ]);
  });

  it("emits only privacy-safe LakeRecord fields after transport reduction", async () => {
    const connector = new HubSpotConnector({ client: fixtureClient });
    const read = await connector.read(crmQuery);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const record = read.data.records[0] as LakeRecord | undefined;
    expect(record).toBeDefined();
    expect(record?.breadcrumb.provider).toBe("HUBSPOT");
    expect(record?.participantsHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(record)).not.toContain(RAW_CONTACT_EMAIL);
  });

  it("pages the adjacent older HubSpot deal for backfill windows", async () => {
    const searchBodies: Array<Record<string, any>> = [];
    const fetcher = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const href = String(url);
      if (init?.method === "POST" && href.endsWith("/crm/objects/2026-03/deals/search")) {
        searchBodies.push(JSON.parse(String(init.body)) as Record<string, any>);
        return Response.json({
          results: [{ id: "adjacent-older" }],
        });
      }
      if (init?.method === "GET" && href.includes("/crm/objects/2026-03/deals/adjacent-older")) {
        return Response.json({
          id: "adjacent-older",
          updatedAt: "2026-05-19T12:00:00.000Z",
          properties: {
            dealstage: "appointmentscheduled",
            pipeline: "default",
            amount: "9000",
            closedate: "2026-07-15",
            hs_lastmodifieddate: "2026-05-19T12:00:00.000Z",
          },
          associations: {},
        });
      }
      return Response.json({ message: "unexpected request" }, { status: 500 });
    };

    const client = createHubSpotTransport({
      accessToken: "hs-access",
      fetcher,
      options: { hubId: "555" },
    });
    const before = new Date("2026-05-20T12:00:00.000Z");
    const result = await client.listDeals({ window: { before, limit: 1 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.items.map((deal) => deal.externalId)).toEqual(["adjacent-older"]);
    expect(result.data.nextCursor).toBeUndefined();
    expect(searchBodies).toHaveLength(1);
    expect(searchBodies[0]?.sorts).toEqual([
      { propertyName: "hs_lastmodifieddate", direction: "DESCENDING" },
    ]);
    expect(searchBodies[0]?.filterGroups?.[0]?.filters).toContainEqual({
      propertyName: "hs_lastmodifieddate",
      operator: "LT",
      value: String(before.getTime()),
    });
  });

  it("drains same-timestamp HubSpot deals at the backfill page boundary", async () => {
    const searchBodies: Array<Record<string, any>> = [];
    const updatedById: Record<string, string> = {
      newer: "2026-05-19T13:00:00.000Z",
      "boundary-a": "2026-05-19T12:00:00.000Z",
      "boundary-b": "2026-05-19T12:00:00.000Z",
      older: "2026-05-18T12:00:00.000Z",
    };
    const fetcher = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const href = String(url);
      if (init?.method === "POST" && href.endsWith("/crm/objects/2026-03/deals/search")) {
        const body = JSON.parse(String(init.body)) as Record<string, any>;
        searchBodies.push(body);
        if (body["after"] === "page-2") {
          return Response.json({
            results: [{ id: "boundary-b" }, { id: "older" }],
          });
        }
        return Response.json({
          results: [{ id: "newer" }, { id: "boundary-a" }],
          paging: { next: { after: "page-2" } },
        });
      }
      if (init?.method === "GET" && href.includes("/crm/objects/2026-03/deals/")) {
        const id = decodeURIComponent(href.split("/deals/")[1]!.split("?")[0]!);
        return Response.json({
          id,
          updatedAt: updatedById[id],
          properties: {
            dealstage: "appointmentscheduled",
            pipeline: "default",
            amount: "9000",
            closedate: "2026-07-15",
            hs_lastmodifieddate: updatedById[id],
          },
          associations: {},
        });
      }
      return Response.json({ message: "unexpected request" }, { status: 500 });
    };

    const client = createHubSpotTransport({
      accessToken: "hs-access",
      fetcher,
      options: { hubId: "555" },
    });
    const result = await client.listDeals({
      window: { before: new Date("2026-05-20T12:00:00.000Z"), limit: 2 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.items.map((deal) => deal.externalId)).toEqual([
      "newer",
      "boundary-a",
      "boundary-b",
    ]);
    expect(result.data.nextCursor).toBeUndefined();
    expect(searchBodies).toHaveLength(2);
    expect(searchBodies[1]?.["after"]).toBe("page-2");
  });
});

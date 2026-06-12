// Attio connector contract test: golden harness plus an offline fixture client, plus a real-transport
// collectRawText test (no network). The fixture raw record values include names, emails, phone numbers,
// addresses, and notes, all listed in knownForbiddenStrings so the harness proves those never leak onto
// a NON-rawChunks field; under GOVERNED-RAW (database rules section 2) the raw lands on rawChunks.

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import { AttioConnector, type AttioClient } from "../attio-connector.js";
import { createAttioTransport } from "../attio/transport.js";

const DEAL_RECORD_ID = "bf071e1f-6035-429d-b874-d83ea64ea13b";
const COMPANY_RECORD_ID = "4f9f32d1-7928-48d6-8a03-97f9b33ca728";
const OBJECT_ID = "97052eb9-e65e-443f-a297-f2d9a4a7f795";
const STATUS_ID = "527def35-7994-4ef7-9584-80ef8de352a8";
const LIST_ID = "33ebdbe9-e529-47c9-b894-0ba25e9c15c0";
const ENTRY_ID = "2e6e29ea-c4e0-4f44-842d-78a891f8c156";
const RAW_DEAL_NAME = "Northstar Pilot Expansion";
const RAW_PERSON_NAME = "Dana Park";
const RAW_EMAIL = "dana@northstar.example";
const RAW_PHONE = "+1 415 555 0188";
const RAW_ADDRESS = "123 Market Street";
const RAW_NOTE = "Champion asked for the private pricing note before Friday.";

function fixtureClient(): AttioClient {
  return {
    async listCrmRecords() {
      return ok({
        items: [
          {
            externalId: `deals:${DEAL_RECORD_ID}`,
            objectSlug: "deals",
            objectId: OBJECT_ID,
            recordId: DEAL_RECORD_ID,
            occurredAt: new Date("2026-06-02T17:12:00.000Z"),
            rawText: JSON.stringify({
              name: RAW_DEAL_NAME,
              contact: RAW_PERSON_NAME,
              email: RAW_EMAIL,
              phone: RAW_PHONE,
              address: RAW_ADDRESS,
              note: RAW_NOTE,
              stage: { statusId: STATUS_ID, title: "Active evaluation" },
            }),
            participantHandles: [DEAL_RECORD_ID, COMPANY_RECORD_ID, LIST_ID, ENTRY_ID],
            permalink: `https://app.attio.com/example/deal/${DEAL_RECORD_ID}`,
            statusValueCount: 1,
            relationshipValueCount: 2,
            listEntryCount: 1,
            timestampValueCount: 3,
          },
        ],
        nextCursor: "2026-06-02T17:12:00.000Z",
      });
    },
    async introspect() {
      return ok({
        workspaceId: "ws-attio",
        scopes: [
          "object_configuration:read",
          "record_permission:read",
          "list_entry:read",
          "list_configuration:read",
        ],
      });
    },
  };
}

const synthesize = () =>
  "Attio deal record shows an active pipeline status, two relationship references, one list membership, and recent timestamp activity.";

runConnectorContractTests({
  makeConnector: () => new AttioConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "attio", reads: ["crm.record"], actions: [] },
  reads: [
    {
      name: "recent CRM records",
      query: { kind: "crm.record", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        RAW_DEAL_NAME,
        RAW_PERSON_NAME,
        RAW_EMAIL,
        RAW_PHONE,
        RAW_ADDRESS,
        RAW_NOTE,
      ],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "contact email leaked into derived",
      records: [
        {
          connectorId: "attio",
          kind: "crm.record",
          derived: "Deal contact is dana@northstar.example and wants the private pricing note.",
          breadcrumb: {
            provider: "ATTIO",
            externalId: `deals:${DEAL_RECORD_ID}`,
            permalink: `https://app.attio.com/example/deal/${DEAL_RECORD_ID}`,
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

// GOVERNED-RAW (database rules section 2): the record's human-readable raw must reach the durable
// retrieval substrate via, and ONLY via, LakeRecord.rawChunks. These assertions follow the canonical
// rawChunks pattern brief: rawChunks present and recoverable, seq contiguous from 0, and no raw body /
// email / id leaking onto any NON-rawChunks field.
describe("attio connector: governed-raw rawChunks", () => {
  it("emits the record raw onto rawChunks and keeps it off every other field", async () => {
    const connector = new AttioConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "crm.record",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const record = result.data.records[0];
    expect(record).toBeDefined();
    if (!record) return;

    // (1) rawChunks present and non-empty.
    const chunks = record.rawChunks;
    expect(chunks).toBeDefined();
    expect(chunks!.length).toBeGreaterThanOrEqual(1);

    // (2) the planted raw substrings are recoverable from the reassembled rawChunks.
    const reconstructed = chunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_DEAL_NAME);
    expect(reconstructed).toContain(RAW_EMAIL);
    expect(reconstructed).toContain(RAW_NOTE);

    // (3) seq is contiguous from 0.
    chunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // (4) NEGATIVE: with rawChunks removed, no raw body / email / id appears on any other field.
    const { rawChunks, ...nonRaw } = record;
    void rawChunks;
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RAW_DEAL_NAME);
    expect(serializedNonRaw).not.toContain(RAW_PERSON_NAME);
    expect(serializedNonRaw).not.toContain(RAW_EMAIL);
    expect(serializedNonRaw).not.toContain(RAW_PHONE);
    expect(serializedNonRaw).not.toContain(RAW_ADDRESS);
    expect(serializedNonRaw).not.toContain(RAW_NOTE);

    // (5) the privacy lint stays green: raw confined to rawChunks is allowed, leaks elsewhere are not.
    const violations = lintLakeRecords([record], {
      knownForbiddenStrings: [RAW_DEAL_NAME, RAW_PERSON_NAME, RAW_EMAIL, RAW_PHONE, RAW_ADDRESS, RAW_NOTE],
    });
    expect(violations, JSON.stringify(violations, null, 2)).toHaveLength(0);
  });
});

// GOVERNED-RAW (database rules section 2): the connector contract test above feeds a hand-built rawText
// through a fixture AttioClient, which does NOT exercise the real transport's collectRawText values-tree
// walk (the load-bearing new logic). This block drives the REAL createAttioTransport with a fake fetcher
// returning a genuine Attio `values` shape, then runs the materialized rawText through the connector and
// the privacy lint end-to-end. It proves the values-tree walk recovers the human-readable content (names,
// emails, phones, notes, statuses) onto rawChunks AND excludes pure ids (UUIDs), system slugs, and ISO
// timestamps from rawText, and that the result is lint-green with raw confined to rawChunks.
describe("attio transport: collectRawText values-tree walk (governed-raw)", () => {
  const RECORD_UUID = "bf071e1f-6035-429d-b874-d83ea64ea13b";
  const OBJECT_UUID = "97052eb9-e65e-443f-a297-f2d9a4a7f795";
  const STATUS_UUID = "527def35-7994-4ef7-9584-80ef8de352a8";
  const ACTOR_UUID = "a1b2c3d4-1111-2222-3333-444455556666";
  const TARGET_UUID = "4f9f32d1-7928-48d6-8a03-97f9b33ca728";
  const ISO_TS = "2026-06-02T17:12:00.000Z";
  const ISO_DATE = "2026-05-30";

  // Human-readable content the recall layer MUST keep on rawChunks.
  const NAME = "Northstar Pilot Expansion";
  const CONTACT = "Dana Park";
  const EMAIL = "dana@northstar.example";
  const PHONE = "+1 415 555 0188";
  const NOTE = "Champion asked for the private pricing note before Friday.";
  const STATUS_TITLE = "Active evaluation";

  // System slugs / ids / timestamps the walk MUST drop from rawText.
  const SLUGS_AND_IDS = [
    RECORD_UUID,
    OBJECT_UUID,
    STATUS_UUID,
    ACTOR_UUID,
    TARGET_UUID,
    ISO_TS,
    ISO_DATE,
    "workspace-member", // created_by_actor.type
    "people", // target_object
    "record-reference", // referenced_actor_type
  ];

  // A genuine Attio record `values` tree: each attribute is an array of value entries, every entry
  // carrying the system envelope (active_from/active_until/created_by_actor/attribute_type) plus the
  // type-specific payload. The walk must keep the payload text and drop the envelope.
  function attioValuesTree(): Record<string, unknown> {
    const actor = { type: "workspace-member", id: ACTOR_UUID };
    return {
      name: [
        { active_from: ISO_TS, active_until: null, created_by_actor: actor, attribute_type: "text", value: NAME },
      ],
      primary_contact: [
        { active_from: ISO_TS, created_by_actor: actor, attribute_type: "text", value: CONTACT },
      ],
      email_addresses: [
        {
          active_from: ISO_TS,
          created_by_actor: actor,
          attribute_type: "email-address",
          email_address: EMAIL,
          email_domain: "northstar.example",
        },
      ],
      phone_numbers: [
        { active_from: ISO_TS, created_by_actor: actor, attribute_type: "phone-number", phone_number: PHONE },
      ],
      next_step: [
        { active_from: ISO_TS, created_by_actor: actor, attribute_type: "text", value: NOTE },
      ],
      stage: [
        {
          active_from: ISO_TS,
          created_by_actor: actor,
          attribute_type: "status",
          status: { id: { status_id: STATUS_UUID }, title: STATUS_TITLE, is_archived: false },
        },
      ],
      associated_company: [
        {
          active_from: ISO_TS,
          created_by_actor: actor,
          attribute_type: "record-reference",
          target_object: "people",
          target_record_id: TARGET_UUID,
          referenced_actor_type: "record-reference",
        },
      ],
      close_date: [
        { active_from: ISO_TS, created_by_actor: actor, attribute_type: "timestamp", value: ISO_DATE },
      ],
    };
  }

  function fakeFetcher(): typeof fetch {
    const json = (body: unknown): Response =>
      ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
    return (async (url: string | URL | Request): Promise<Response> => {
      const href = typeof url === "string" ? url : url.toString();
      if (href.includes("/entries")) return json({ data: [] });
      if (href.includes("/records/query")) {
        return json({
          data: [
            {
              id: { workspace_id: "ws", object_id: OBJECT_UUID, record_id: RECORD_UUID },
              created_at: ISO_TS,
              web_url: `https://app.attio.com/example/deals/${RECORD_UUID}`,
              values: attioValuesTree(),
            },
          ],
        });
      }
      return json({ data: [] });
    }) as unknown as typeof fetch;
  }

  it("recovers human content onto rawChunks and excludes ids, slugs, and timestamps", async () => {
    const transport = createAttioTransport({
      accessToken: "tok",
      fetcher: fakeFetcher(),
      options: { objects: ["deals"] },
    });
    const listed = await transport.listCrmRecords({ workspaceId: "w1", providerAccountId: "a1" });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const crmRecord = listed.data.items[0];
    expect(crmRecord).toBeDefined();
    if (!crmRecord) return;

    // The values-tree walk keeps every human-readable payload.
    for (const kept of [NAME, CONTACT, EMAIL, PHONE, NOTE, STATUS_TITLE]) {
      expect(crmRecord.rawText, `rawText should contain ${kept}`).toContain(kept);
    }
    // ...and drops every pure id / system slug / ISO timestamp.
    for (const dropped of SLUGS_AND_IDS) {
      expect(crmRecord.rawText, `rawText should NOT contain ${dropped}`).not.toContain(dropped);
    }

    // End-to-end through the connector: raw lands on rawChunks (and only there), lint-green.
    const connector = new AttioConnector({
      client: { listCrmRecords: async () => ok(listed.data), introspect: async () => ok({ workspaceId: "w", scopes: [] }) },
      synthesize: () => "Attio deal record summary (synthesized, no raw).",
    });
    const result = await connector.read({ kind: "crm.record", workspaceId: "w1", providerAccountId: "a1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0];
    expect(record).toBeDefined();
    if (!record) return;

    const reconstructed = (record.rawChunks ?? []).map((c) => c.text).join("");
    expect(reconstructed).toContain(NAME);
    expect(reconstructed).toContain(EMAIL);
    expect(reconstructed).toContain(NOTE);

    const { rawChunks, ...nonRaw } = record;
    void rawChunks;
    const serializedNonRaw = JSON.stringify(nonRaw);
    for (const secret of [NAME, CONTACT, EMAIL, PHONE, NOTE, STATUS_TITLE]) {
      expect(serializedNonRaw).not.toContain(secret);
    }

    const violations = lintLakeRecords([record], {
      knownForbiddenStrings: [NAME, CONTACT, EMAIL, PHONE, NOTE, STATUS_TITLE],
    });
    expect(violations, JSON.stringify(violations, null, 2)).toHaveLength(0);
  });
});

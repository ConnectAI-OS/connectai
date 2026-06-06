// Attio connector contract test: golden harness plus an offline fixture client. No network. The
// fixture raw record values include names, emails, phone numbers, addresses, and notes, all listed in
// knownForbiddenStrings so the harness proves synthesize-and-discard.

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import { AttioConnector, type AttioClient } from "../attio-connector.js";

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

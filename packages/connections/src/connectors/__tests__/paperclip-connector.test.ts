// Paperclip connector contract test: the golden harness plus an offline fixture client. No network.
// The fixture's raw issue / comment text + actor handles are listed in knownForbiddenStrings, so the
// harness proves synthesize-and-discard actually discarded them from the returned LakeRecords.

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import { PaperclipConnector, type PaperclipClient } from "../paperclip-connector.js";

// Raw values the connector consumes transiently. None may appear in any returned LakeRecord.
const RAW_TITLE = "Phase 1: build the Paperclip connector";
const RAW_DESCRIPTION =
  "We need the productionized PAPERCLIP connector covering issues plus comments plus identities.";
const RAW_COMMENT = "Dana Park: I will own the cursor incrementality. Evan Rao: sounds good.";
const RAW_TEXT = `CON-78: ${RAW_TITLE}\n\nStatus: in_progress\n\n${RAW_DESCRIPTION}\n\n--- comment ---\n${RAW_COMMENT}`;
const HANDLE_A = "agt_dana";
const HANDLE_B = "usr_evan";
const COMPANY_ID = "cmp_acme";
const ISSUE_ID = "iss_0001";

function fixtureClient(): PaperclipClient {
  return {
    async listTasks() {
      return ok({
        items: [
          {
            externalId: `${COMPANY_ID}:${ISSUE_ID}`,
            occurredAt: new Date("2026-06-13T12:00:00.000Z"),
            rawText: RAW_TEXT,
            participantHandles: [HANDLE_A, HANDLE_B],
            permalink: "https://paperclip.example/CON/issues/CON-78",
            identifier: "CON-78",
            status: "in_progress",
          },
        ],
        nextCursor: JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:00.000Z" }),
      });
    },
    async ping() {
      return ok(COMPANY_ID);
    },
  };
}

// A synthesizer that emits a non-verbatim derived line (never echoes the raw issue / comment text or handles).
const synthesize = () => "An issue tracked the build of a connector and an owner took the cursor work.";

runConnectorContractTests({
  makeConnector: () => new PaperclipConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "paperclip", reads: ["issue.item"], actions: [] },
  reads: [
    {
      name: "recent company issues with comments",
      query: { kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [RAW_TITLE, RAW_DESCRIPTION, RAW_COMMENT, "Dana Park", "Evan Rao", HANDLE_A, HANDLE_B],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "actor email leaked into derived",
      records: [
        {
          connectorId: "paperclip",
          kind: "issue.item",
          derived: "Issue opened by dana@acme.example about the connector.",
          breadcrumb: {
            provider: "PAPERCLIP",
            externalId: `${COMPANY_ID}:${ISSUE_ID}`,
            permalink: "https://paperclip.example/CON/issues/CON-78",
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("PaperclipConnector.read (governed raw)", () => {
  it("emits the issue + comment rawText on rawChunks (recoverable) and NOWHERE else", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // GOVERNED-RAW: the issue title + description + comment bodies ARE carried durably, but ONLY on rawChunks.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_COMMENT);
    expect(reconstructed).toContain(RAW_DESCRIPTION);
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The raw comment text appears NOWHERE outside rawChunks (derived, breadcrumb, participantsHash).
    expect(JSON.stringify(nonRaw)).not.toContain(RAW_COMMENT);
    expect(JSON.stringify(nonRaw)).not.toContain(RAW_DESCRIPTION);

    // The lint PASSES the governed-raw record (raw only in rawChunks)...
    const clean = lintLakeRecords([record], { knownForbiddenStrings: [RAW_COMMENT] });
    expect(clean).toHaveLength(0);
    // ...but REDS raw planted into derived (negative control).
    const leaked = { ...record, derived: `Leaked: ${RAW_COMMENT}` };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_COMMENT] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(violations.some((v) => v.field === "derived")).toBe(true);
  });

  it("carries the advanced updatedAt watermark as nextCursor", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:00.000Z" }));
  });

  it("read() and act() are read-only: act rejects every kind", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const acted = await connector.act({
      kind: "email.send",
      workspaceId: "w1",
      providerAccountId: "a1",
      body: "x",
    });
    expect(acted.ok).toBe(false);
  });
});

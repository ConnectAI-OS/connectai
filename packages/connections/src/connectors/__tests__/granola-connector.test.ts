// Granola connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw transcript / speaker names are listed in knownForbiddenStrings, so the harness proves
// synthesize-and-discard actually discarded them from the returned LakeRecords.

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import { GranolaConnector, type GranolaClient } from "../granola-connector.js";

// Raw values the connector consumes transiently. None may appear in any returned LakeRecord.
const RAW_TRANSCRIPT =
  "Alice Chen: we should ship Friday. Bob Nguyen: agreed, I will own the release.";
const SPEAKER_A = "alice-chen";
const SPEAKER_B = "bob-nguyen";

function fixtureClient(): GranolaClient {
  return {
    async listNotes() {
      return ok({
        items: [
          {
            externalId: "note-abc123",
            occurredAt: new Date("2026-05-01T15:00:00.000Z"),
            rawText: `Transcript: ${RAW_TRANSCRIPT} Summary: the team decided to ship on Friday.`,
            participantHandles: [SPEAKER_A, SPEAKER_B],
            permalink: "https://notes.granola.ai/d/note-abc123",
          },
        ],
        nextCursor: "2026-05-01T15:00:00.000Z",
      });
    },
    async ping() {
      return ok("granola-key-valid");
    },
  };
}

// A synthesizer that emits a non-verbatim derived line (never echoes the raw transcript or names).
const synthesize = () => "Meeting reached a decision about a Friday release and an owner.";

runConnectorContractTests({
  makeConnector: () => new GranolaConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "granola", reads: ["meeting.transcript"], actions: [] },
  reads: [
    {
      name: "recent meetings",
      query: { kind: "meeting.transcript", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: ["Alice Chen", "Bob Nguyen", SPEAKER_A, SPEAKER_B, RAW_TRANSCRIPT],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "owner email leaked into derived",
      records: [
        {
          connectorId: "granola",
          kind: "meeting.transcript",
          derived: "Meeting hosted by alice@acme.example about the launch.",
          breadcrumb: {
            provider: "GRANOLA",
            externalId: "note-x",
            permalink: "https://notes.granola.ai/d/note-x",
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("GranolaConnector.read (governed raw)", () => {
  it("emits the note rawText on rawChunks (recoverable) and NOWHERE else; lint passes raw-in-rawChunks but reds raw in derived", async () => {
    const connector = new GranolaConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "meeting.transcript",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // GOVERNED-RAW: the diarized transcript + summary ARE carried durably, but ONLY on rawChunks.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_TRANSCRIPT);
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The raw transcript appears NOWHERE outside rawChunks.
    expect(JSON.stringify(nonRaw)).not.toContain(RAW_TRANSCRIPT);

    // The lint PASSES the governed-raw record (raw only in rawChunks)...
    const clean = lintLakeRecords([record], { knownForbiddenStrings: [RAW_TRANSCRIPT] });
    expect(clean).toHaveLength(0);
    // ...but REDS raw planted into derived (negative control).
    const leaked = { ...record, derived: `Leaked: ${RAW_TRANSCRIPT}` };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_TRANSCRIPT] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(violations.some((v) => v.field === "derived")).toBe(true);
  });
});

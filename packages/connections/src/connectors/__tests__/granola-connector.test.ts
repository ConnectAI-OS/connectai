// Granola connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw transcript / speaker names are listed in knownForbiddenStrings, so the harness proves
// synthesize-and-discard actually discarded them from the returned LakeRecords.

import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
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
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

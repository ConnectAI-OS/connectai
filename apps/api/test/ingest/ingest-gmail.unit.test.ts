// Unit: the gmail ingest fact-extraction core (gmail-live).
//
// Exercises ingestGmailRecords with a MOCKED connector read (a single derived
// LakeRecord, NO raw body) and a MOCKED inference dispatch returning a canned
// fact JSON. Asserts:
//   - the system prompt + the derived summary (never a raw body) feed dispatch,
//   - the canned fact is parsed, keyed with a stable factKey, and handed to the
//     persist sink with the thread breadcrumb,
//   - an episode is persisted per thread,
//   - a dispatch failure for a thread is skipped (onWarn) not fatal,
//   - parseExtractedFacts tolerates code fences / prose and caps at 3 facts.
//
// No DB and no network: every effect is injected.

import { describe, expect, it, vi } from "vitest";
import { ok, err, type AppResult } from "@connectai/result";
import type { LakeRecord } from "@connectai/connectors-core";
import {
  ingestGmailRecords,
  parseExtractedFacts,
  deriveFactKey,
  statusForExtractedFact,
  INGEST_SYSTEM_PROMPT,
  type FactToPersist,
  type EpisodeToPersist,
} from "../../src/application/services/ingest/ingest-gmail.js";

const DERIVED_SUMMARY =
  "Email thread with 2 message(s) (1 inbound, 1 outbound).";

function lakeRecord(externalId: string): LakeRecord {
  return {
    connectorId: "gmail",
    kind: "email.thread",
    derived: DERIVED_SUMMARY,
    breadcrumb: {
      provider: "GMAIL",
      externalId,
      permalink: `https://mail.google.com/mail/u/0/#all/${externalId}`,
    },
    occurredAt: new Date("2026-05-20T10:00:00.000Z"),
    participantsHash: "ph_opaque_abc",
  };
}

describe("ingestGmailRecords", () => {
  it("extracts a canned fact, keys it, and persists fact + episode", async () => {
    const cannedFactJson = JSON.stringify([
      {
        statement: "Acme signed a 42000 dollar annual contract.",
        kind: "CONTEXT",
        confidence: 0.9,
      },
    ]);

    const dispatch = vi.fn(
      async (): Promise<AppResult<{ finalText: string }>> =>
        ok({ finalText: cannedFactJson }),
    );

    const persistedFacts: FactToPersist[] = [];
    const persistedEpisodes: EpisodeToPersist[] = [];

    const result = await ingestGmailRecords({
      workspaceId: "wsp_seed_default",
      read: async () => ok([lakeRecord("thread-AAA")]),
      dispatch,
      persistEpisode: async (e) => {
        persistedEpisodes.push(e);
      },
      persistFact: async (f) => {
        persistedFacts.push(f);
        return { written: true };
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({
      threadsRead: 1,
      factsExtracted: 1,
      factsWritten: 1,
      episodesWritten: 1,
    });

    // The dispatch saw the ingest system prompt + the DERIVED summary only.
    expect(dispatch).toHaveBeenCalledTimes(1);
    const call = dispatch.mock.calls[0][0] as {
      system: string;
      messages: ReadonlyArray<{ content: string }>;
      kind: string;
    };
    expect(call.system).toBe(INGEST_SYSTEM_PROMPT);
    expect(call.kind).toBe("synthesis");
    expect(call.messages[0].content).toContain(DERIVED_SUMMARY);

    // The persisted fact carries the stable key + the thread breadcrumb.
    expect(persistedFacts).toHaveLength(1);
    expect(persistedFacts[0].factKey).toBe(
      deriveFactKey("thread-AAA", "Acme signed a 42000 dollar annual contract."),
    );
    expect(persistedFacts[0].breadcrumb.externalId).toBe("thread-AAA");
    expect(persistedFacts[0].kind).toBe("CONTEXT");

    // One episode persisted, carrying the breadcrumb + participants hash.
    expect(persistedEpisodes).toHaveLength(1);
    expect(persistedEpisodes[0].externalId).toBe("thread-AAA");
    expect(persistedEpisodes[0].participantsHash).toBe("ph_opaque_abc");
  });

  it("born-PROPOSED routes an inferred PREFERENCE/POLICY, leaves factual kinds APPROVED-default (ED-10/SR-5)", async () => {
    // The general extractor infers a mix of kinds in one thread: a PREFERENCE and a
    // POLICY (mined beliefs, must never be auto-trusted) plus a DECISION (a factual
    // observation, unchanged). CON-22: the two mined kinds are born status PROPOSED;
    // the factual kind carries no status so the sink applies its APPROVED default.
    const persistedFacts: FactToPersist[] = [];
    const result = await ingestGmailRecords({
      workspaceId: "wsp_seed_default",
      read: async () => ok([lakeRecord("thread-PREF")]),
      dispatch: async () =>
        ok({
          finalText: JSON.stringify([
            { statement: "Owner prefers terse replies.", kind: "PREFERENCE", confidence: 0.7 },
            { statement: "Refunds require manager sign-off.", kind: "POLICY", confidence: 0.6 },
            { statement: "Chose vendor Beta for hosting.", kind: "DECISION", confidence: 0.8 },
          ]),
        }),
      persistEpisode: async () => {},
      persistFact: async (f) => {
        persistedFacts.push(f);
        return { written: true };
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(persistedFacts).toHaveLength(3);
    const byKind = Object.fromEntries(persistedFacts.map((f) => [f.kind, f.status]));
    expect(byKind.PREFERENCE).toBe("PROPOSED");
    expect(byKind.POLICY).toBe("PROPOSED");
    // Factual kind: no explicit status, so the sink defaults it APPROVED (unchanged).
    expect(byKind.DECISION).toBeUndefined();
  });

  it("skips (warns, not fatal) a thread whose extraction inference fails", async () => {
    const warnings: string[] = [];
    const result = await ingestGmailRecords({
      workspaceId: "wsp_seed_default",
      read: async () => ok([lakeRecord("thread-BBB")]),
      dispatch: async () =>
        err({ code: "LLM_PROVIDER_UNREACHABLE", message: "ollama down", statusHint: 503 }),
      persistEpisode: async () => {},
      persistFact: async () => ({ written: true }),
      onWarn: (m) => warnings.push(m),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.threadsRead).toBe(1);
    expect(result.data.factsExtracted).toBe(0);
    expect(result.data.factsWritten).toBe(0);
    // The episode is still persisted (it precedes the extraction).
    expect(result.data.episodesWritten).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("thread-BBB");
  });

  it("propagates a terminal read failure", async () => {
    const result = await ingestGmailRecords({
      workspaceId: "wsp_seed_default",
      read: async () =>
        err({ code: "GMAIL_SEARCH_FAILED", message: "boom", statusHint: 502 }),
      dispatch: async () => ok({ finalText: "[]" }),
      persistEpisode: async () => {},
      persistFact: async () => ({ written: true }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("GMAIL_SEARCH_FAILED");
  });

  it("counts a skipped (already-present) fact as not written", async () => {
    const result = await ingestGmailRecords({
      workspaceId: "wsp_seed_default",
      read: async () => ok([lakeRecord("thread-CCC")]),
      dispatch: async () =>
        ok({
          finalText: JSON.stringify([
            { statement: "Already known fact.", kind: "CONTEXT", confidence: 0.8 },
          ]),
        }),
      persistEpisode: async () => {},
      // Simulate the idempotent skip: the fact already exists.
      persistFact: async () => ({ written: false }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.factsExtracted).toBe(1);
    expect(result.data.factsWritten).toBe(0);
  });
});

describe("parseExtractedFacts", () => {
  it("parses a clean JSON array", () => {
    const facts = parseExtractedFacts(
      '[{"statement":"X happened.","kind":"DECISION","confidence":0.7}]',
    );
    expect(facts).toHaveLength(1);
    expect(facts[0].kind).toBe("DECISION");
  });

  it("tolerates a code fence + surrounding prose", () => {
    const facts = parseExtractedFacts(
      'Here you go:\n```json\n[{"statement":"Y.","kind":"POLICY","confidence":0.5}]\n```\nDone.',
    );
    expect(facts).toHaveLength(1);
    expect(facts[0].statement).toBe("Y.");
  });

  it("returns [] for unparseable junk and for an empty array", () => {
    expect(parseExtractedFacts("no json here")).toEqual([]);
    expect(parseExtractedFacts("[]")).toEqual([]);
  });

  it("rejects (drops) a payload of more than 3 facts via the max(3) schema", () => {
    const four = JSON.stringify(
      Array.from({ length: 4 }, (_, i) => ({
        statement: `S${i}`,
        kind: "CONTEXT",
        confidence: 0.5,
      })),
    );
    // The array exceeds max(3): the whole parse fails closed to [].
    expect(parseExtractedFacts(four)).toEqual([]);
  });

  it("drops a fact with an invalid kind or out-of-range confidence", () => {
    expect(
      parseExtractedFacts('[{"statement":"S","kind":"BOGUS","confidence":0.5}]'),
    ).toEqual([]);
    expect(
      parseExtractedFacts('[{"statement":"S","kind":"CONTEXT","confidence":2}]'),
    ).toEqual([]);
  });
});

describe("deriveFactKey", () => {
  it("is stable for the same thread + statement and varies by statement", () => {
    const a = deriveFactKey("t1", "The contract is annual.");
    const b = deriveFactKey("t1", "The contract is annual.");
    const c = deriveFactKey("t1", "A different fact.");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.startsWith("gmail:t1:")).toBe(true);
  });

  it("is case/whitespace insensitive on the statement", () => {
    expect(deriveFactKey("t1", "  Hello World  ")).toBe(
      deriveFactKey("t1", "hello world"),
    );
  });
});

describe("statusForExtractedFact", () => {
  it("demotes an inferred PREFERENCE/POLICY to PROPOSED (ED-10/SR-5)", () => {
    expect(statusForExtractedFact("PREFERENCE")).toBe("PROPOSED");
    expect(statusForExtractedFact("POLICY")).toBe("PROPOSED");
  });

  it("leaves factual kinds with no status (sink defaults APPROVED)", () => {
    expect(statusForExtractedFact("VOICE")).toBeUndefined();
    expect(statusForExtractedFact("DECISION")).toBeUndefined();
    expect(statusForExtractedFact("PATTERN")).toBeUndefined();
    expect(statusForExtractedFact("CONTEXT")).toBeUndefined();
  });

  it("an explicit caller status always wins (preference miner, commit-learning)", () => {
    // commit-learning's owner-edit-derived APPROVED preference must NOT be demoted.
    expect(statusForExtractedFact("PREFERENCE", "APPROVED")).toBe("APPROVED");
    // an explicit PROPOSED is preserved verbatim.
    expect(statusForExtractedFact("POLICY", "PROPOSED")).toBe("PROPOSED");
    // a factual kind with an explicit status keeps it too.
    expect(statusForExtractedFact("CONTEXT", "APPROVED")).toBe("APPROVED");
  });
});

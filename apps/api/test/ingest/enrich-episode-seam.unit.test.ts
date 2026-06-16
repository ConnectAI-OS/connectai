// Unit: the CON-188 async-enrichment SEAM (enrichEpisodeFromRecord).
//
// CON-188 lifts the per-episode LLM synthesis off the ingest hot path. The seam is
// the proof that synthesis (entity / facts / summary / procedural / preference) is
// decoupled from the raw-persist sync core: enrichEpisodeFromRecord runs the synthesis
// for ONE episode given only a record + an episodeId + the ENRICH sink subset (no
// persistEpisode / persistChunk / withRawBuffer). The async `sync.enrich` queue
// (CON-197) calls exactly this seam off the hot path; ingestGmailBrain still calls it
// inline (covered by ingest-gmail.unit + governed-raw-ingest.integration, unchanged).
//
// No DB, no network: dispatch + sinks are injected.

import { describe, expect, it, vi } from "vitest";
import { ok, type AppResult } from "@connectai/result";
import type { LakeRecord } from "@connectai/connectors-core";
import {
  enrichEpisodeFromRecord,
  deriveFactKey,
  type EnrichSinks,
} from "../../src/application/services/ingest/ingest-gmail.js";

const DERIVED_SUMMARY = "Thread with 2 message(s). The team agreed a renewal date.";

// A record as the async queue would RECONSTRUCT it from the persisted Episode + raw
// chunks: derived summary + breadcrumb + opaque participantsHash + occurredAt +
// connectorId. No raw body, no episode/chunk writers.
function reconstructedRecord(externalId: string): LakeRecord {
  return {
    connectorId: "paperclip",
    kind: "issue.item",
    derived: DERIVED_SUMMARY,
    breadcrumb: {
      provider: "PAPERCLIP",
      externalId,
      permalink: `https://paperclip.example/issues/${externalId}`,
    },
    occurredAt: new Date("2026-06-15T10:00:00.000Z"),
    participantsHash: "ph_opaque_xyz",
    rawChunks: [],
  };
}

const CANNED_FACTS = JSON.stringify([
  { statement: "The renewal date was set for the first of the month.", kind: "DECISION", confidence: 0.9 },
]);

function collectingSinks() {
  const facts: Array<{ factKey: string; episodeId: string; kind: string }> = [];
  const summaries: Array<{ episodeId: string }> = [];
  const entities: Array<{ episodeId: string }> = [];
  const sinks: EnrichSinks = {
    persistEntity: async (e) => {
      entities.push({ episodeId: e.episodeId });
    },
    persistFact: async (f) => {
      facts.push({ factKey: f.factKey, episodeId: f.episodeId, kind: f.kind });
      return { written: true };
    },
    persistSummary: async (s) => {
      summaries.push({ episodeId: s.episodeId });
    },
    persistProcedural: async () => ({ written: true }),
  };
  return { sinks, facts, summaries, entities };
}

describe("enrichEpisodeFromRecord (CON-188 async-enrichment seam)", () => {
  it("runs synthesis for one episode using only the ENRICH sinks (no episode/chunk writers)", async () => {
    const dispatch = vi.fn(
      async (): Promise<AppResult<{ finalText: string }>> => ok({ finalText: CANNED_FACTS }),
    );
    const { sinks, facts, summaries } = collectingSinks();

    const counts = await enrichEpisodeFromRecord({
      workspaceId: "wsp_seed_default",
      record: reconstructedRecord("CON-78"),
      episodeId: "epi_1",
      validFrom: new Date("2026-06-15T00:00:00.000Z"),
      dispatch,
      sinks,
    });

    // The canned DECISION fact is parsed + written, keyed by the connector-namespaced
    // factKey, and the per-episode summary is persisted. All against episodeId epi_1.
    expect(counts.factsExtracted).toBe(1);
    expect(counts.factsWritten).toBe(1);
    expect(counts.summariesWritten).toBe(1);
    expect(facts).toEqual([
      {
        factKey: deriveFactKey("CON-78", "The renewal date was set for the first of the month.", "paperclip"),
        episodeId: "epi_1",
        kind: "DECISION",
      },
    ]);
    expect(summaries).toEqual([{ episodeId: "epi_1" }]);
    // Synthesis happened via the injected dispatch (off the hot path when called by the queue).
    expect(dispatch).toHaveBeenCalled();
  });

  it("only sends the DERIVED summary to dispatch, never a raw body (privacy floor unchanged)", async () => {
    const dispatch = vi.fn(
      async (input: { messages: ReadonlyArray<{ content: string }> }): Promise<AppResult<{ finalText: string }>> => {
        // Every synthesis call is over the derived summary; no raw body is in scope here.
        for (const m of input.messages) expect(m.content).toContain(DERIVED_SUMMARY);
        return ok({ finalText: CANNED_FACTS });
      },
    );
    const { sinks } = collectingSinks();

    await enrichEpisodeFromRecord({
      workspaceId: "wsp_seed_default",
      record: reconstructedRecord("CON-99"),
      episodeId: "epi_2",
      validFrom: new Date("2026-06-15T00:00:00.000Z"),
      dispatch,
      sinks,
    });
    expect(dispatch).toHaveBeenCalled();
  });

  it("is re-runnable (queue retry): a second enrich forwards the same writes again for the sink to supersede", async () => {
    const dispatch = vi.fn(
      async (): Promise<AppResult<{ finalText: string }>> => ok({ finalText: CANNED_FACTS }),
    );
    const { sinks, facts, summaries } = collectingSinks();

    const args = {
      workspaceId: "wsp_seed_default",
      record: reconstructedRecord("CON-100"),
      episodeId: "epi_3",
      validFrom: new Date("2026-06-15T00:00:00.000Z"),
      dispatch,
      sinks,
    };
    await enrichEpisodeFromRecord(args);
    await enrichEpisodeFromRecord(args);

    // The seam forwards the same idempotent factKey + per-episode summary on each run;
    // dedupe/supersession is the sink's job (bi-temporal factKey, per-episode summary
    // upsert), so a pg-boss retry never corrupts the derived layer.
    expect(facts).toHaveLength(2);
    expect(facts[0]!.factKey).toBe(facts[1]!.factKey);
    expect(summaries).toHaveLength(2);
  });
});

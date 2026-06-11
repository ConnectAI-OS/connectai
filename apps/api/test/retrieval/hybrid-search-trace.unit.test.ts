// Unit (S0.5): the NarrowingTrace counting logic in hybridSearch is pure JS over the in-memory leg
// rows, so it is hermetically testable with a stubbed $queryRaw client (no DB, no Ollama). Pins the
// distinguishing cases the trace exists for: candidates-cut-by-floor vs no-data, and the filter flag.
import { describe, it, expect, vi } from "vitest";
import { EMBEDDING_DIM, type PrismaClient } from "@connectai/database";
import { hybridSearch, type NarrowingTrace } from "../../src/application/services/retrieval/hybrid-search.js";

const QV = Array.from({ length: EMBEDDING_DIM }, () => 0.01); // a valid (1024-dim) precomputed query vector

interface Row {
  chunkId: string;
  episodeId: string;
  rawText: string;
  breadcrumb: unknown;
  provider: string;
  occurredAt: Date;
  distance?: number;
}

function denseRow(i: number, distance: number): Row {
  return { chunkId: `c${i}`, episodeId: `e${i}`, rawText: `raw ${i}`, breadcrumb: {}, provider: "GOOGLE_CALENDAR", occurredAt: new Date("2026-06-01T00:00:00Z"), distance };
}

/** A client whose two $queryRaw calls (dense leg, then lexical leg) return the canned rows. */
function mockClient(dense: Row[], lexical: Row[]): PrismaClient {
  const $queryRaw = vi.fn().mockResolvedValueOnce(dense).mockResolvedValueOnce(lexical);
  return { $queryRaw } as unknown as PrismaClient;
}

async function traceOf(args: Parameters<typeof hybridSearch>[1], dense: Row[], lexical: Row[]): Promise<NarrowingTrace> {
  let trace: NarrowingTrace | undefined;
  await hybridSearch("ws_test", args, mockClient(dense, lexical), undefined, QV, (t) => { trace = t; });
  if (!trace) throw new Error("no trace emitted");
  return trace;
}

describe("hybridSearch NarrowingTrace", () => {
  it("counts each stage for a matching query (candidates survive the floor)", async () => {
    const dense = [denseRow(1, 0.1), denseRow(2, 0.2), denseRow(3, 0.3)]; // all within the 0.5 ceiling
    const trace = await traceOf({ query: "q" }, dense, []);
    expect(trace.denseCandidates).toBe(3);
    expect(trace.denseAfterFloor).toBe(3);
    expect(trace.lexicalCandidates).toBe(0);
    expect(trace.passages).toBe(3); // three distinct episodes
    expect(trace.hadSourceOrDateFilter).toBe(false);
  });

  it("shows WRONGLY-FILTERED: dense candidates existed but the floor cut them all", async () => {
    const dense = [denseRow(1, 0.9), denseRow(2, 0.95), denseRow(3, 0.99)]; // all beyond the 0.75 rescue
    const trace = await traceOf({ query: "q" }, dense, []);
    expect(trace.denseCandidates).toBe(3);
    expect(trace.denseAfterFloor).toBe(0);
    expect(trace.passages).toBe(0);
  });

  it("flags hadSourceOrDateFilter when a source filter is applied (NO-DATA, not the floor)", async () => {
    const trace = await traceOf({ query: "q", sourceTypes: ["CALENDAR"] }, [], []);
    expect(trace.denseCandidates).toBe(0);
    expect(trace.lexicalCandidates).toBe(0);
    expect(trace.hadSourceOrDateFilter).toBe(true);
  });

  it("flags hadSourceOrDateFilter for a date window, and false for an empty sourceTypes array", async () => {
    const withDate = await traceOf({ query: "q", dateFrom: "2026-01-01T00:00:00Z" }, [], []);
    expect(withDate.hadSourceOrDateFilter).toBe(true);
    const emptySources = await traceOf({ query: "q", sourceTypes: [] }, [], []);
    expect(emptySources.hadSourceOrDateFilter).toBe(false);
  });
});

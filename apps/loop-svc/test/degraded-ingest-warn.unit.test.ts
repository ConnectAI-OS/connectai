// Unit: the CON-94 degraded-ingest signal. Hermetic; no DB, no inference. Proves the
// orchestration layer emits ONE prominent WARN (pointing at the OOM / inference-host cause)
// when an ingest drain read records but produced a degraded result, and stays SILENT on a
// healthy or empty drain. This is the signal that turns a silent first-run failure (the
// chat model OOM-killing llama-server -> Ollama HTTP 500 -> every per-record synthesis
// fails) into an actionable log line.

import { describe, expect, it, vi } from "vitest";
import { warnIfDegradedIngest } from "../src/handlers.js";

describe("warnIfDegradedIngest", () => {
  it("warns when records were read but 0 episodes were written (the OOM cold-start)", () => {
    const emit = vi.fn();
    const msg = warnIfDegradedIngest(
      "cold-start conn-1",
      { threadsRead: 14, episodesWritten: 0, recordsSkipped: 14, embedFailures: 0 },
      emit,
    );
    expect(emit).toHaveBeenCalledTimes(1);
    expect(msg).not.toBeNull();
    expect(msg).toContain("DEGRADED ingest for cold-start conn-1");
    expect(msg).toContain("0 of 14 records produced an episode");
    expect(msg).toContain("14 record(s) skipped");
    // It must point at the actual cause + the remediation knob.
    expect(msg).toContain("OOM");
    expect(msg).toContain("OLLAMA_MODEL");
  });

  it("warns on partial embed failures even when some episodes wrote", () => {
    const emit = vi.fn();
    const msg = warnIfDegradedIngest(
      "sync.connection INCREMENTAL conn-2",
      { threadsRead: 10, episodesWritten: 8, recordsSkipped: 0, embedFailures: 2 },
      emit,
    );
    expect(emit).toHaveBeenCalledTimes(1);
    expect(msg).toContain("2 embed failure(s)");
    expect(msg).not.toContain("produced an episode"); // episodes did write, so not that reason
  });

  it("stays silent on a healthy drain (records read, all episodes written, no failures)", () => {
    const emit = vi.fn();
    const msg = warnIfDegradedIngest(
      "cold-start conn-3",
      { threadsRead: 14, episodesWritten: 14, recordsSkipped: 0, embedFailures: 0 },
      emit,
    );
    expect(emit).not.toHaveBeenCalled();
    expect(msg).toBeNull();
  });

  it("stays silent on an empty drain (nothing to ingest is not a failure)", () => {
    const emit = vi.fn();
    const msg = warnIfDegradedIngest(
      "sync.connection INCREMENTAL conn-4",
      { threadsRead: 0, episodesWritten: 0, recordsSkipped: 0, embedFailures: 0 },
      emit,
    );
    expect(emit).not.toHaveBeenCalled();
    expect(msg).toBeNull();
  });
});

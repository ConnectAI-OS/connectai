// Unit: the demo-seed orchestrator (runDemoSeed) is a pure driver over injected effects, so its
// contract is testable without a DB or Ollama (those are exercised in the real-DB proof). Proves:
//   - the workspace is ensured exactly once, before any connector;
//   - each connector seed gets its connection ensured (stable, idempotent) and its real records
//     ingested under that connection + connectorId;
//   - a seed that yields zero records still ensures its connection but ingests nothing (no crash);
//   - the per-connector summary aggregates the counts the ingest effect reports.
// No em dashes (CLAUDE.md).
import { describe, it, expect, vi } from "vitest";

import { runDemoSeed, type DemoConnectorSeed, type DemoSeedEffects } from "../../../../scripts/dev/demo-seed/framework.js";

function fakeSeed(connectorKey: string, provider: string, recordCount: number): DemoConnectorSeed {
  return {
    connectorKey,
    provider,
    connectorId: connectorKey,
    read: vi.fn(async () =>
      Array.from({ length: recordCount }, (_unused, i) => ({
        connectorId: connectorKey,
        kind: "email.thread",
        derived: `${connectorKey} record ${i}`,
        breadcrumb: { provider, externalId: `${connectorKey}-${i}` },
        occurredAt: null,
      })),
    ),
  } as unknown as DemoConnectorSeed;
}

function recordingEffects(): { effects: DemoSeedEffects; calls: string[] } {
  const calls: string[] = [];
  const effects: DemoSeedEffects = {
    ensureWorkspace: vi.fn(async (workspaceId: string) => {
      calls.push(`ensureWorkspace:${workspaceId}`);
    }),
    ensureConnection: vi.fn(async ({ connectorKey }) => {
      calls.push(`ensureConnection:${connectorKey}`);
      return { connectionId: `conn_${connectorKey}`, providerAccountId: `pa_${connectorKey}` };
    }),
    ingest: vi.fn(async ({ connectorKey, connectionId, records }) => {
      calls.push(`ingest:${connectorKey}:${connectionId}:${records.length}`);
      // Report one episode + two chunks per record (a plausible shape).
      return { episodes: records.length, chunks: records.length * 2 };
    }),
  };
  return { effects, calls };
}

describe("runDemoSeed orchestration", () => {
  it("ensures the workspace once, then ingests each connector's real records under a stable connection", async () => {
    const { effects, calls } = recordingEffects();
    const seeds = [fakeSeed("gmail", "GMAIL", 3), fakeSeed("slack", "SLACK", 2)];

    const result = await runDemoSeed({ workspaceId: "wsp_demo", seeds, effects });

    // Workspace ensured exactly once, and BEFORE any connection.
    expect(calls.filter((c) => c.startsWith("ensureWorkspace")).length).toBe(1);
    expect(calls[0]).toBe("ensureWorkspace:wsp_demo");
    // Each connector: connection ensured, then its records ingested under that connection.
    expect(calls).toContain("ensureConnection:gmail");
    expect(calls).toContain("ingest:gmail:conn_gmail:3");
    expect(calls).toContain("ensureConnection:slack");
    expect(calls).toContain("ingest:slack:conn_slack:2");
    // Summary aggregates the ingest effect's reported counts.
    expect(result.perConnector).toEqual([
      { connectorKey: "gmail", records: 3, episodes: 3, chunks: 6 },
      { connectorKey: "slack", records: 2, episodes: 2, chunks: 4 },
    ]);
  });

  it("ensures a zero-record connector's connection but ingests nothing for it", async () => {
    const { effects, calls } = recordingEffects();
    const result = await runDemoSeed({ workspaceId: "wsp_demo", seeds: [fakeSeed("granola", "GRANOLA", 0)], effects });

    expect(calls).toContain("ensureConnection:granola");
    expect(calls.some((c) => c.startsWith("ingest:granola"))).toBe(false);
    expect(result.perConnector).toEqual([{ connectorKey: "granola", records: 0, episodes: 0, chunks: 0 }]);
  });
});

// Unit regression: loadFreshness must agree with loadConnectionContext on WHAT IS CONNECTED.
//
// The bug: a workspace connected via OAuth (ProviderConnection rows present) whose brain Connection
// rows had not been created yet (cold-start sync still pending) produced an EMPTY freshness.perSource.
// The web client gates its "Nothing is connected yet. Connect a source to get started." decline copy on
// `freshness.perSource.length > 0` (hasConnectedSources), so a workspace with 3 connected sources was
// told nothing was connected the moment a data query failed to ground. loadFreshness now unions the
// OAuth-only sources in as pending (never-synced) entries.
//
// HERMETIC: a minimal fake PrismaClient returns the rows; no docker, no live DB. No em dashes (CLAUDE.md).
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@connectai/database";
import { loadFreshness } from "../../src/application/services/query/freshness.js";

type BrainRow = { lastSyncAt: Date | null; status: string; coverageWindowStart: Date | null; connectorType: { key: string; displayName: string } };
type ProviderRow = { provider: string; status: string };

function fakeClient(brain: BrainRow[], provider: ProviderRow[]): PrismaClient {
  return {
    connection: { findMany: async () => brain },
    providerConnection: { findMany: async () => provider },
    episode: {
      findFirst: async () => null,
      count: async () => 0,
    },
  } as unknown as PrismaClient;
}

const ASOF = new Date("2026-06-10T18:31:40Z");

describe("loadFreshness OAuth-only union (regression)", () => {
  it("stamps OAuth-connected sources with no brain Connection as pending perSource entries", async () => {
    // Three sources connected via OAuth, zero brain Connection rows (cold-start not yet run).
    const client = fakeClient(
      [],
      [
        { provider: "GMAIL", status: "READY" },
        { provider: "NOTION", status: "READY" },
        { provider: "CALENDLY", status: "READY" },
      ],
    );

    const f = await loadFreshness("wsp_test", ASOF, client);

    // The exact symptom: perSource is NON-empty, so hasConnectedSources(answer) is true and the UI
    // never shows "Nothing is connected yet" for a connected workspace.
    expect(f.perSource.length).toBe(3);
    expect(f.perSource.map((s) => s.provider).sort()).toEqual(["calendly", "gmail", "notion"]);
    // Never synced -> pending true, and no fabricated last-sync timestamp.
    expect(f.pending).toBe(true);
    for (const s of f.perSource) expect(s.lastSyncedAt).toBeNull();
  });

  it("does not double-count a provider present on BOTH the brain Connection and the OAuth ProviderConnection", async () => {
    const synced = new Date("2026-06-10T18:00:00Z");
    const client = fakeClient(
      [{ lastSyncAt: synced, status: "READY", coverageWindowStart: null, connectorType: { key: "gmail", displayName: "Gmail" } }],
      [
        { provider: "GMAIL", status: "READY" }, // same provider as the brain row -> deduped
        { provider: "NOTION", status: "READY" }, // OAuth-only -> added as pending
      ],
    );

    const f = await loadFreshness("wsp_test", ASOF, client);

    expect(f.perSource.map((s) => s.provider).sort()).toEqual(["gmail", "notion"]);
    // The brain row wins for Gmail and carries the real last-sync; Notion is pending.
    const gmail = f.perSource.find((s) => s.provider === "gmail")!;
    const notion = f.perSource.find((s) => s.provider === "notion")!;
    expect(gmail.lastSyncedAt).toEqual(synced);
    expect(notion.lastSyncedAt).toBeNull();
    expect(f.pending).toBe(false); // gmail carries a real sync
  });

  it("ignores NOT_CONNECTED OAuth rows (a never-completed connect attempt is not a connected source)", async () => {
    const client = fakeClient([], [{ provider: "GMAIL", status: "NOT_CONNECTED" }]);
    const f = await loadFreshness("wsp_test", ASOF, client);
    expect(f.perSource).toHaveLength(0);
  });

  it("flags an OAuth-only ACTION_REQUIRED source as stale with a reconnect prompt", async () => {
    const client = fakeClient([], [{ provider: "GMAIL", status: "ACTION_REQUIRED" }]);
    const f = await loadFreshness("wsp_test", ASOF, client);
    expect(f.perSource).toHaveLength(1);
    const s = f.perSource[0]!;
    expect(s.stale).toBe(true);
    expect(s.actionRequired).toBe(true);
    expect(s.reconnectPrompt).toMatch(/Gmail/);
  });

  it("mixes a synced READY brain source with an ACTION_REQUIRED OAuth-only source correctly", async () => {
    const synced = new Date("2026-06-10T18:00:00Z");
    const client = fakeClient(
      [{ lastSyncAt: synced, status: "READY", coverageWindowStart: null, connectorType: { key: "gmail", displayName: "Gmail" } }],
      [{ provider: "NOTION", status: "ACTION_REQUIRED" }],
    );

    const f = await loadFreshness("wsp_test", ASOF, client);

    const gmail = f.perSource.find((s) => s.provider === "gmail")!;
    const notion = f.perSource.find((s) => s.provider === "notion")!;
    // The healthy brain source is current; the OAuth-only source is stale with a prompt; the two coexist.
    expect(gmail.stale).toBe(false);
    expect(gmail.lastSyncedAt).toEqual(synced);
    expect(notion.stale).toBe(true);
    expect(notion.actionRequired).toBe(true);
    expect(notion.reconnectPrompt).toMatch(/Notion/);
    // A real sync exists (gmail), so the stamp is NOT pending despite the unsynced OAuth source.
    expect(f.pending).toBe(false);
  });

  it("dedupes an OAuth source against a brain Connection carrying the SAME connector key", async () => {
    // Key-based dedupe: brain 'gmail' (the seeded key) and OAuth GMAIL (-> 'gmail') are the same source.
    const synced = new Date("2026-06-10T18:00:00Z");
    const client = fakeClient(
      [{ lastSyncAt: synced, status: "READY", coverageWindowStart: null, connectorType: { key: "gmail", displayName: "Gmail" } }],
      [{ provider: "GMAIL", status: "READY" }],
    );
    const f = await loadFreshness("wsp_test", ASOF, client);
    expect(f.perSource).toHaveLength(1);
    expect(f.perSource[0]!.provider).toBe("gmail");
    expect(f.perSource[0]!.lastSyncedAt).toEqual(synced); // the brain row (with the real sync) wins
  });
});

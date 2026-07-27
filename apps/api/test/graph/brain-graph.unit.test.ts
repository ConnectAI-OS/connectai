// Unit tests for the pure brain-graph helpers (no docker, no database):
// participantsHash parsing, fact-label truncation, breadcrumb provider reads,
// breadcrumb projection, entity adjacency, episode ranking (importance +
// tiebreak + forced seed neighborhood), and the shared-participant
// co-occurrence pairing with the hub-key skip.
//
// No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import {
  HUB_PERSONKEY_CAP,
  buildEntityAdjacency,
  buildSharedParticipantEdges,
  parseParticipantsHash,
  projectBreadcrumb,
  providerFromBreadcrumb,
  rankEpisodes,
  truncateFactLabel,
} from "../../src/application/services/graph/brain-graph.js";

describe("parseParticipantsHash", () => {
  it("reads the { hash } JSON shape", () => {
    expect(parseParticipantsHash({ hash: "abc123" })).toBe("abc123");
  });

  it("is defensive about every malformed shape", () => {
    expect(parseParticipantsHash(null)).toBeNull();
    expect(parseParticipantsHash(undefined)).toBeNull();
    expect(parseParticipantsHash("abc123")).toBeNull();
    expect(parseParticipantsHash(42)).toBeNull();
    expect(parseParticipantsHash([])).toBeNull();
    expect(parseParticipantsHash({})).toBeNull();
    expect(parseParticipantsHash({ hash: "" })).toBeNull();
    expect(parseParticipantsHash({ hash: "   " })).toBeNull();
    expect(parseParticipantsHash({ hash: 7 })).toBeNull();
  });
});

describe("truncateFactLabel", () => {
  it("passes short statements through unchanged", () => {
    expect(truncateFactLabel("Acme renews in Q4.")).toBe("Acme renews in Q4.");
  });

  it("caps long statements at 120 chars", () => {
    const long = "x".repeat(500);
    const label = truncateFactLabel(long);
    expect(label.length).toBe(120);
    expect(label.endsWith("…")).toBe(true);
  });

  it("leaves an exactly-120-char statement untouched", () => {
    const exact = "y".repeat(120);
    expect(truncateFactLabel(exact)).toBe(exact);
  });
});

describe("providerFromBreadcrumb", () => {
  it("reads the provider off a breadcrumb", () => {
    expect(
      providerFromBreadcrumb({ provider: "gmail", externalId: "t1", permalink: "p" }),
    ).toBe("gmail");
  });

  it("returns null on malformed breadcrumbs", () => {
    expect(providerFromBreadcrumb(null)).toBeNull();
    expect(providerFromBreadcrumb("gmail")).toBeNull();
    expect(providerFromBreadcrumb([])).toBeNull();
    expect(providerFromBreadcrumb({})).toBeNull();
    expect(providerFromBreadcrumb({ provider: "" })).toBeNull();
    expect(providerFromBreadcrumb({ provider: 3 })).toBeNull();
  });
});

describe("projectBreadcrumb", () => {
  it("keeps the documented { provider, externalId, permalink } keys", () => {
    expect(
      projectBreadcrumb({ provider: "gmail", externalId: "t1", permalink: "https://x/1" }),
    ).toEqual({ provider: "gmail", externalId: "t1", permalink: "https://x/1" });
  });

  it("drops unknown keys so future breadcrumb fields never egress", () => {
    const projected = projectBreadcrumb({
      provider: "gmail",
      externalId: "t1",
      permalink: "p",
      rawBody: "SECRET",
      participantEmail: "jane@example.com",
    });
    expect(projected).toEqual({ provider: "gmail", externalId: "t1", permalink: "p" });
    expect(JSON.stringify(projected)).not.toContain("SECRET");
    expect(JSON.stringify(projected)).not.toContain("jane");
  });

  it("keeps a documented key only when it is a string", () => {
    expect(
      projectBreadcrumb({ provider: 7, externalId: ["t1"], permalink: "p" }),
    ).toEqual({ permalink: "p" });
    expect(projectBreadcrumb({ nothing: "here" })).toEqual({});
  });

  it("projects malformed breadcrumbs to null", () => {
    expect(projectBreadcrumb(null)).toBeNull();
    expect(projectBreadcrumb(undefined)).toBeNull();
    expect(projectBreadcrumb("gmail")).toBeNull();
    expect(projectBreadcrumb(42)).toBeNull();
    expect(projectBreadcrumb(["gmail"])).toBeNull();
  });
});

describe("buildEntityAdjacency", () => {
  it("builds a symmetric neighbor map from directed edge rows", () => {
    const adjacency = buildEntityAdjacency([
      { fromEntityId: "a", toEntityId: "b" },
      { fromEntityId: "b", toEntityId: "c" },
    ]);
    expect([...(adjacency.get("a") ?? [])]).toEqual(["b"]);
    expect([...(adjacency.get("b") ?? [])].sort()).toEqual(["a", "c"]);
    expect([...(adjacency.get("c") ?? [])]).toEqual(["b"]);
  });

  it("skips self-loops (metadata, not adjacency)", () => {
    const adjacency = buildEntityAdjacency([{ fromEntityId: "a", toEntityId: "a" }]);
    expect(adjacency.size).toBe(0);
  });

  it("dedupes parallel edges between the same pair", () => {
    const adjacency = buildEntityAdjacency([
      { fromEntityId: "a", toEntityId: "b" },
      { fromEntityId: "b", toEntityId: "a" },
      { fromEntityId: "a", toEntityId: "b" },
    ]);
    expect([...(adjacency.get("a") ?? [])]).toEqual(["b"]);
    expect([...(adjacency.get("b") ?? [])]).toEqual(["a"]);
  });

  it("returns an empty map for no edges", () => {
    expect(buildEntityAdjacency([]).size).toBe(0);
  });
});

describe("rankEpisodes", () => {
  const at = (iso: string) => new Date(iso);

  it("keeps the top-N by importance, tiebreak occurredAt desc", () => {
    const candidates = [
      { id: "low", importance: 1, occurredAt: at("2026-06-01T00:00:00Z") },
      { id: "high", importance: 9, occurredAt: at("2026-01-01T00:00:00Z") },
      { id: "mid-old", importance: 5, occurredAt: at("2026-02-01T00:00:00Z") },
      { id: "mid-new", importance: 5, occurredAt: at("2026-05-01T00:00:00Z") },
    ];
    const { keptIds, trimmed } = rankEpisodes(candidates, 3);
    expect([...keptIds]).toEqual(expect.arrayContaining(["high", "mid-new", "mid-old"]));
    expect(keptIds.has("low")).toBe(false);
    expect(trimmed).toBe(true);
  });

  it("reports trimmed:false when everything fits", () => {
    const candidates = [
      { id: "a", importance: 1, occurredAt: at("2026-06-01T00:00:00Z") },
      { id: "b", importance: 2, occurredAt: at("2026-06-02T00:00:00Z") },
    ];
    const { keptIds, trimmed } = rankEpisodes(candidates, 5);
    expect(keptIds.size).toBe(2);
    expect(trimmed).toBe(false);
  });

  it("force-keeps the seed neighborhood even at zero importance", () => {
    const candidates = [
      { id: "seeded", importance: 0, occurredAt: at("2020-01-01T00:00:00Z") },
      { id: "a", importance: 9, occurredAt: at("2026-06-01T00:00:00Z") },
      { id: "b", importance: 8, occurredAt: at("2026-06-02T00:00:00Z") },
      { id: "c", importance: 7, occurredAt: at("2026-06-03T00:00:00Z") },
    ];
    const { keptIds } = rankEpisodes(candidates, 2, new Set(["seeded"]));
    expect(keptIds.has("seeded")).toBe(true);
    expect(keptIds.size).toBe(2);
  });
});

describe("buildSharedParticipantEdges", () => {
  it("pairs episodes sharing a personKey, weighted by shared-key count", () => {
    const rows = [
      { episodeId: "e1", personKey: "name:jane" },
      { episodeId: "e2", personKey: "name:jane" },
      { episodeId: "e3", personKey: "name:jane" },
      { episodeId: "e1", personKey: "handle:h2" },
      { episodeId: "e2", personKey: "handle:h2" },
    ];
    const edges = buildSharedParticipantEdges(rows);
    // e1-e2 share two keys; e1-e3 and e2-e3 share one.
    expect(edges[0]).toEqual({ a: "e1", b: "e2", weight: 2 });
    expect(edges).toHaveLength(3);
    // Weight-desc ordering.
    expect(edges.map((e) => e.weight)).toEqual([2, 1, 1]);
  });

  it("never serializes the personKey itself", () => {
    const rows = [
      { episodeId: "e1", personKey: "name:jane doe" },
      { episodeId: "e2", personKey: "name:jane doe" },
    ];
    const payload = JSON.stringify(buildSharedParticipantEdges(rows));
    expect(payload).not.toContain("jane");
  });

  it("skips hub personKeys that touch more than the cap", () => {
    const hubRows = Array.from({ length: HUB_PERSONKEY_CAP + 1 }, (_, i) => ({
      episodeId: `e${i}`,
      personKey: "handle:newsletter",
    }));
    expect(buildSharedParticipantEdges(hubRows)).toEqual([]);
    // Exactly at the cap the key still pairs.
    const atCap = hubRows.slice(0, HUB_PERSONKEY_CAP);
    expect(buildSharedParticipantEdges(atCap).length).toBeGreaterThan(0);
  });

  it("dedupes repeated rows (same participant twice on one episode)", () => {
    const rows = [
      { episodeId: "e1", personKey: "k" },
      { episodeId: "e1", personKey: "k" },
      { episodeId: "e2", personKey: "k" },
    ];
    const edges = buildSharedParticipantEdges(rows);
    expect(edges).toEqual([{ a: "e1", b: "e2", weight: 1 }]);
  });

  it("returns no edges for single-episode keys", () => {
    expect(buildSharedParticipantEdges([{ episodeId: "e1", personKey: "k" }])).toEqual([]);
  });
});

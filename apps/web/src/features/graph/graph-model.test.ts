// graph-model unit tests: merge dedupe, the view-model mapping (synthesized
// source hubs, edge-kind collapse), the timeline mapping, and label
// truncation. Pure data, no DOM. No em dashes (CLAUDE.md).
import { describe, it, expect } from "vitest";

import type { BrainGraph, GraphNode } from "@/features/graph/api";
import {
  TIME_STEPS,
  assignTimes,
  buildViewGraph,
  dateForT,
  derivedNeighbors,
  groupCounts,
  linkKind,
  mergeGraphs,
  sourceNodeId,
  truncateLabel,
  visibleStats,
} from "@/features/graph/graph-model";

function node(partial: Partial<GraphNode> & Pick<GraphNode, "id" | "type">): GraphNode {
  return {
    label: partial.id,
    kind: "KIND",
    provider: null,
    occurredAt: null,
    weight: 1,
    factCount: 0,
    breadcrumb: { provider: "gmail", externalId: `ext-${partial.id}` },
    ...partial,
  };
}

const BASE: BrainGraph = {
  nodes: [
    node({ id: "entity:1", type: "entity", label: "acct-7f3a", kind: "CUSTOMER" }),
    node({
      id: "episode:1",
      type: "episode",
      label: "Renewal thread",
      kind: "EMAIL_THREAD",
      provider: "GMAIL",
      occurredAt: "2026-06-01T10:00:00.000Z",
    }),
    node({
      id: "episode:2",
      type: "episode",
      label: "Kickoff notes",
      kind: "MEETING",
      provider: "GRANOLA",
      occurredAt: "2026-06-11T10:00:00.000Z",
    }),
    node({ id: "fact:1", type: "fact", label: "Renews on net-30 terms", kind: "POLICY" }),
  ],
  edges: [
    { source: "entity:1", target: "episode:1", kind: "PARTICIPATES", weight: 2 },
    { source: "fact:1", target: "episode:1", kind: "HAS_FACT", weight: 1 },
    { source: "episode:1", target: "episode:2", kind: "SHARED_PARTICIPANT", weight: 1 },
  ],
  truncated: false,
};

describe("mergeGraphs", () => {
  it("dedupes nodes by id and edges by source+target+kind, ORs truncated", () => {
    const extra: BrainGraph = {
      nodes: [BASE.nodes[0], node({ id: "fact:2", type: "fact", label: "Prefers Tuesdays" })],
      edges: [
        { source: "entity:1", target: "episode:1", kind: "PARTICIPATES", weight: 9 },
        { source: "fact:2", target: "episode:1", kind: "HAS_FACT", weight: 1 },
      ],
      truncated: true,
    };
    const merged = mergeGraphs(BASE, extra);
    expect(merged.nodes.map((n) => n.id)).toEqual([
      "entity:1",
      "episode:1",
      "episode:2",
      "fact:1",
      "fact:2",
    ]);
    expect(merged.edges).toHaveLength(4);
    // The first occurrence wins on a duplicate edge.
    expect(
      merged.edges.find((e) => e.source === "entity:1" && e.target === "episode:1")?.weight,
    ).toBe(2);
    expect(merged.truncated).toBe(true);
  });

  it("keys edges on source|target|kind: same endpoints, different kind stay distinct", () => {
    const twoKinds: BrainGraph = {
      nodes: [BASE.nodes[0], BASE.nodes[1]],
      edges: [
        { source: "entity:1", target: "episode:1", kind: "PARTICIPATES", weight: 1 },
        { source: "entity:1", target: "episode:1", kind: "RELATED", weight: 1 },
      ],
      truncated: false,
    };
    const merged = mergeGraphs(twoKinds, twoKinds);
    expect(merged.edges).toHaveLength(2);
    expect(merged.edges.map((e) => e.kind).sort()).toEqual(["PARTICIPATES", "RELATED"]);
  });

  it("is stable when merging a graph into itself", () => {
    const merged = mergeGraphs(BASE, BASE);
    expect(merged.nodes).toHaveLength(BASE.nodes.length);
    expect(merged.edges).toHaveLength(BASE.edges.length);
    expect(merged.truncated).toBe(false);
  });
});

describe("buildViewGraph", () => {
  it("synthesizes one source hub per distinct episode provider with derived edges", () => {
    const view = buildViewGraph(BASE);
    const hubs = view.nodes.filter((n) => n.group === "source");
    expect(hubs.map((h) => h.id).sort()).toEqual([
      sourceNodeId("GMAIL"),
      sourceNodeId("GRANOLA"),
    ]);
    const hubLinks = view.links.filter(
      (l) => l.target === sourceNodeId("GMAIL") || l.source === sourceNodeId("GMAIL"),
    );
    expect(hubLinks).toHaveLength(1);
    expect(hubLinks[0].kind).toBe("derived");
    expect(hubLinks[0].source).toBe("episode:1");
  });

  it("maps episode nodes onto the doc group and collapses edge kinds", () => {
    const view = buildViewGraph(BASE);
    expect(view.nodes.find((n) => n.id === "episode:1")?.group).toBe("doc");
    const kinds = new Map(view.links.map((l) => [`${l.source}>${l.target}`, l.kind]));
    expect(kinds.get("entity:1>episode:1")).toBe("derived");
    expect(kinds.get("fact:1>episode:1")).toBe("derived");
    expect(kinds.get("episode:1>episode:2")).toBe("related");
  });

  it("computes degree across rendered links (including the hub edge)", () => {
    const view = buildViewGraph(BASE);
    // episode:1: PARTICIPATES + HAS_FACT + SHARED_PARTICIPANT + hub edge = 4.
    expect(view.nodes.find((n) => n.id === "episode:1")?.deg).toBe(4);
    expect(view.nodes.find((n) => n.id === sourceNodeId("GMAIL"))?.deg).toBe(1);
  });
});

describe("linkKind", () => {
  const entity = { group: "entity" as const };
  const doc = { group: "doc" as const };
  it("maps grounding kinds to derived and relatedness kinds to related", () => {
    expect(linkKind("PARTICIPATES", entity, doc)).toBe("derived");
    expect(linkKind("HAS_FACT", doc, doc)).toBe("derived");
    expect(linkKind("SHARED_PARTICIPANT", doc, doc)).toBe("related");
    expect(linkKind("something-else", entity, entity)).toBe("related");
    expect(linkKind("something-else", entity, doc)).toBe("derived");
  });
});

describe("timeline mapping (assignTimes / dateForT)", () => {
  it("maps occurredAt linearly onto 1..TIME_STEPS with sources at 0", () => {
    const view = buildViewGraph(BASE);
    const early = view.nodes.find((n) => n.id === "episode:1");
    const late = view.nodes.find((n) => n.id === "episode:2");
    const hub = view.nodes.find((n) => n.id === sourceNodeId("GMAIL"));
    expect(hub?.t).toBe(0);
    expect(early?.t).toBe(1);
    expect(late?.t).toBe(TIME_STEPS);
  });

  it("nodes without occurredAt inherit the EARLIEST occurredAt among neighbors", () => {
    const view = buildViewGraph(BASE);
    // entity:1 and fact:1 have no occurredAt but neighbor episode:1 (earliest).
    expect(view.nodes.find((n) => n.id === "entity:1")?.t).toBe(1);
    expect(view.nodes.find((n) => n.id === "fact:1")?.t).toBe(1);
  });

  it("nodes with no occurredAt anywhere appear at range start", () => {
    const nodes = buildViewGraph({
      nodes: [node({ id: "fact:9", type: "fact" })],
      edges: [],
      truncated: false,
    }).nodes;
    expect(nodes[0].t).toBe(1);
  });

  it("assignTimes returns the [min,max] range and dateForT formats within it", () => {
    const view = buildViewGraph(BASE);
    expect(view.minMs).toBe(Date.parse("2026-06-01T10:00:00.000Z"));
    expect(view.maxMs).toBe(Date.parse("2026-06-11T10:00:00.000Z"));
    expect(dateForT(view, 1)).toMatch(/Jun/);
    expect(dateForT(view, TIME_STEPS)).toMatch(/Jun/);
    expect(dateForT({ minMs: null, maxMs: null }, 50)).toBeNull();
  });

  it("assignTimes handles a single-date graph without dividing by zero", () => {
    const view = buildViewGraph({
      nodes: [
        node({
          id: "episode:solo",
          type: "episode",
          provider: "GMAIL",
          occurredAt: "2026-06-01T10:00:00.000Z",
        }),
      ],
      edges: [],
      truncated: false,
    });
    expect(view.nodes.find((n) => n.id === "episode:solo")?.t).toBe(1);
    expect(assignTimes(view.nodes, view.links).minMs).toBe(view.minMs);
  });
});

describe("visibleStats / groupCounts", () => {
  it("hides a toggled-off group's nodes AND any link touching one", () => {
    const view = buildViewGraph(BASE);
    const all = visibleStats(view, { source: true, doc: true, entity: true, fact: true }, TIME_STEPS, true);
    expect(all.nodes).toBe(6);
    expect(all.links).toBe(5);
    const noDocs = visibleStats(view, { source: true, doc: false, entity: true, fact: true }, TIME_STEPS, true);
    expect(noDocs.nodes).toBe(4);
    // Every link touches an episode here, so all links drop with the doc group.
    expect(noDocs.links).toBe(0);
  });

  it("excludes related links when relatedness is off and honors the scrubber", () => {
    const view = buildViewGraph(BASE);
    const noRelated = visibleStats(view, { source: true, doc: true, entity: true, fact: true }, TIME_STEPS, false);
    expect(noRelated.links).toBe(4);
    const atStart = visibleStats(view, { source: true, doc: true, entity: true, fact: true }, 0, true);
    expect(atStart.nodes).toBe(2); // only the two source hubs
  });

  it("groupCounts counts per group at the scrubber position", () => {
    const view = buildViewGraph(BASE);
    expect(groupCounts(view, TIME_STEPS)).toEqual({ source: 2, doc: 2, entity: 1, fact: 1 });
    expect(groupCounts(view, 0)).toEqual({ source: 2, doc: 0, entity: 0, fact: 0 });
  });
});

describe("derivedNeighbors", () => {
  it("returns derived-edge neighbors only, deduped and capped", () => {
    const view = buildViewGraph(BASE);
    const around = derivedNeighbors(view, "episode:1");
    expect(around.map((n) => n.id).sort()).toEqual([
      "entity:1",
      "fact:1",
      sourceNodeId("GMAIL"),
    ]);
    // episode:2 is only related-linked, so it is not a breadcrumb.
    expect(around.some((n) => n.id === "episode:2")).toBe(false);
  });
});

describe("truncateLabel", () => {
  it("returns short labels untouched and truncates long ones with an ellipsis", () => {
    expect(truncateLabel("short")).toBe("short");
    const long = "a".repeat(60);
    const cut = truncateLabel(long);
    expect(cut.length).toBeLessThan(60);
    expect(cut.endsWith("…")).toBe(true);
    expect(truncateLabel(long, 10)).toBe(`${"a".repeat(8)}…`);
  });
});

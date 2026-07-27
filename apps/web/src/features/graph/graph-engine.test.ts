// graph-engine unit tests: pure math only (no DOM, no canvas). Covers the
// spawn-near-neighbor visibility step, the link-spring physics, projection,
// position reuse across rebuilds, and picking. No em dashes (CLAUDE.md).
import { describe, it, expect } from "vitest";

import {
  autoFitDistance,
  buildEngineGraph,
  createCamera,
  depthFactor,
  nodeRadius,
  physicsStep,
  pickNode,
  project,
  screenToWorldDelta,
  updateVisibility,
} from "@/features/graph/graph-engine";
import type { ViewLink, ViewNode } from "@/features/graph/graph-model";

const ALL_ON = { source: true, doc: true, entity: true, fact: true };

function vn(partial: Partial<ViewNode> & Pick<ViewNode, "id" | "group">): ViewNode {
  return {
    label: partial.id,
    kind: "KIND",
    provider: null,
    occurredAt: null,
    weight: 1,
    factCount: 0,
    breadcrumb: null,
    deg: 0,
    t: 1,
    ...partial,
  };
}

const NODES: ViewNode[] = [
  vn({ id: "a", group: "doc", t: 1, deg: 1 }),
  vn({ id: "b", group: "fact", t: 50, deg: 1 }),
];
const LINKS: ViewLink[] = [{ source: "a", target: "b", kind: "derived", weight: 1 }];

// Deterministic pseudo-random for reproducible layouts.
function seeded(seed = 42): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

describe("buildEngineGraph", () => {
  it("indexes nodes, maps links to indices, and builds the adjacency", () => {
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    expect(g.nodes).toHaveLength(2);
    expect(g.links).toEqual([{ a: 0, b: 1, kind: "derived" }]);
    expect(g.nb[0]).toEqual([0]);
    expect(g.nb[1]).toEqual([0]);
    expect(g.indexOf.get("b")).toBe(1);
  });

  it("preserves positions and appear-state for nodes that survive a rebuild", () => {
    const g1 = buildEngineGraph(NODES, LINKS, undefined, seeded());
    g1.nodes[0].x = 123;
    g1.nodes[0].y = -45;
    g1.nodes[0].on = true;
    g1.nodes[0].s = 1;
    const g2 = buildEngineGraph(
      [...NODES, vn({ id: "c", group: "entity" })],
      LINKS,
      g1,
      seeded(7),
    );
    expect(g2.nodes[0].x).toBe(123);
    expect(g2.nodes[0].y).toBe(-45);
    expect(g2.nodes[0].on).toBe(true);
    expect(g2.nodes.find((n) => n.id === "c")).toBeDefined();
  });

  it("drops links whose endpoints are missing", () => {
    const g = buildEngineGraph(NODES, [{ source: "a", target: "ghost", kind: "derived", weight: 1 }], undefined, seeded());
    expect(g.links).toHaveLength(0);
  });
});

describe("updateVisibility", () => {
  it("spawns a newly appearing node NEAR an already-visible neighbor", () => {
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    // First step at t=1: only "a" appears (b.t = 50).
    const first = updateVisibility(g, ALL_ON, 1, 0, seeded());
    expect(first.visible.map((n) => n.id)).toEqual(["a"]);
    expect(first.spawned).toBe(true);
    // Move "a" far away, then scrub past b's step: b must spawn within the
    // +-14 jitter window around "a", not at its original seeded ring position.
    const a = g.nodes[0];
    a.x = 900;
    a.y = -900;
    a.z = 400;
    const second = updateVisibility(g, ALL_ON, 96, 1, seeded());
    const b = g.nodes[1];
    expect(second.visible).toHaveLength(2);
    expect(Math.abs(b.x - a.x)).toBeLessThanOrEqual(14);
    expect(Math.abs(b.y - a.y)).toBeLessThanOrEqual(14);
    expect(Math.abs(b.z - a.z)).toBeLessThanOrEqual(14);
  });

  it("hides nodes past the scrubber and when their group is off", () => {
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    updateVisibility(g, ALL_ON, 96, 0, seeded());
    const factsOff = updateVisibility(g, { ...ALL_ON, fact: false }, 96, 1, seeded());
    expect(factsOff.visible.map((n) => n.id)).toEqual(["a"]);
    expect(g.nodes[1].on).toBe(false);
    const rewound = updateVisibility(g, ALL_ON, 10, 2, seeded());
    expect(rewound.visible.map((n) => n.id)).toEqual(["a"]);
  });
});

describe("physicsStep", () => {
  it("link spring pulls two distant linked nodes together and cools alpha", () => {
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    const [a, b] = g.nodes;
    a.on = true;
    b.on = true;
    a.x = -300;
    a.y = 0;
    a.z = 0;
    b.x = 300;
    b.y = 0;
    b.z = 0;
    const before = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    let alpha = 1;
    for (let f = 1; f <= 30; f += 2) {
      // Odd frames skip the O(n^2) repulsion, isolating the spring.
      alpha = physicsStep(g, g.nodes, { rep: 1, link: 1, grav: 0, related: true }, alpha, f);
    }
    const after = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    expect(after).toBeLessThan(before);
    expect(alpha).toBeLessThan(1);
  });

  it("is a no-op once alpha has cooled to the floor", () => {
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    g.nodes.forEach((n) => {
      n.on = true;
    });
    const x = g.nodes[0].x;
    const out = physicsStep(g, g.nodes, { rep: 1, link: 1, grav: 1, related: true }, 0.02, 0);
    expect(out).toBe(0.02);
    expect(g.nodes[0].x).toBe(x);
  });
});

describe("project / screenToWorldDelta", () => {
  it("projects the world origin to the viewport center (plus pan)", () => {
    const cam = createCamera();
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    const n = g.nodes[0];
    n.x = 0;
    n.y = 0;
    n.z = 0;
    project(n, cam, 800, 600);
    expect(n.projected).toBe(true);
    expect(n.px).toBeCloseTo(400);
    expect(n.py).toBeCloseTo(300);
    cam.tx = 50;
    project(n, cam, 800, 600);
    expect(n.px).toBeCloseTo(450);
  });

  it("marks nodes behind the near plane as not projected", () => {
    const cam = createCamera();
    cam.dist = 100;
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    const n = g.nodes[0];
    n.x = 0;
    n.y = 0;
    n.z = -50; // camera-space depth z + dist = 50 < the 80 near plane
    cam.yaw = 0;
    cam.pitch = 0;
    project(n, cam, 800, 600);
    expect(n.projected).toBe(false);
  });

  it("screenToWorldDelta inverts a horizontal screen drag at yaw 0", () => {
    const cam = createCamera();
    cam.yaw = 0;
    cam.pitch = 0;
    const d = screenToWorldDelta(cam, 82, 0, 820);
    expect(d.x).toBeCloseTo(82);
    expect(d.y).toBeCloseTo(0);
    expect(d.z).toBeCloseTo(0);
  });
});

describe("autoFit / depth / radius / picking", () => {
  it("autoFitDistance grows with the cloud radius and clamps", () => {
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    const [a, b] = g.nodes;
    a.x = 0;
    a.y = 0;
    a.z = 0;
    b.x = 200;
    b.y = 0;
    b.z = 0;
    const near = autoFitDistance([a], 800, 600);
    const far = autoFitDistance([a, b], 800, 600);
    expect(far).toBeGreaterThan(near);
    expect(far).toBeLessThanOrEqual(4200);
    expect(near).toBeGreaterThanOrEqual(200);
  });

  it("depthFactor dims far nodes and nodeRadius grows with degree", () => {
    const cam = createCamera();
    expect(depthFactor({ pz: cam.dist * 2 }, cam)).toBeLessThan(depthFactor({ pz: cam.dist * 0.5 }, cam));
    expect(nodeRadius({ deg: 16 })).toBeGreaterThan(nodeRadius({ deg: 1 }));
  });

  it("pickNode hit-tests the projected positions of visible nodes only", () => {
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    const [a, b] = g.nodes;
    a.on = true;
    a.projected = true;
    a.px = 100;
    a.py = 100;
    a.pf = 1;
    b.on = false;
    b.projected = true;
    b.px = 100;
    b.py = 100;
    b.pf = 1;
    expect(pickNode(g, 102, 101)?.id).toBe("a");
    expect(pickNode(g, 400, 400)).toBeNull();
  });

  it("pickNode prefers the front-most node when the cursor is within both radii", () => {
    const g = buildEngineGraph(NODES, LINKS, undefined, seeded());
    const [a, b] = g.nodes;
    a.on = true;
    a.projected = true;
    a.px = 100;
    a.py = 100;
    a.pf = 1;
    a.pz = 900; // behind, but its center is closer to the cursor
    b.on = true;
    b.projected = true;
    b.px = 104;
    b.py = 100;
    b.pf = 1;
    b.pz = 500; // in front
    expect(pickNode(g, 100, 100)?.id).toBe("b");
  });
});

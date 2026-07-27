/**
 * graph-engine: the hand-rolled 3D force layout + orbit-camera projection math
 * behind GraphCanvas, ported from the Brain Graph design mockup's bespoke
 * canvas engine. Pure data + math: no DOM, no canvas, no window, so every
 * helper here is unit-testable and safe to import anywhere (SSG included).
 *
 * The physics is repulsion (every-other-frame, distance-capped) + link springs
 * (short/strong for "derived", long/weak for "related") + centre gravity, with
 * alpha cooling. The camera is yaw/pitch orbit + dist zoom + tx/ty pan with a
 * simple perspective projection. Timeline visibility spawns newly appearing
 * nodes NEAR an already-visible neighbor so growth reads as accretion.
 *
 * No em dashes (CLAUDE.md).
 */

import type { Group, GroupVisibility, ViewLink, ViewNode } from "@/features/graph/graph-model";

export interface EngineNode {
  id: string;
  group: Group;
  label: string;
  deg: number;
  t: number;
  // Simulation state.
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Currently shown (group on + timeline reached). */
  on: boolean;
  /** Appear scale, eased 0 -> 1 after spawn. */
  s: number;
  /** Engine time at spawn (drives the appear ripple). */
  born: number;
  // Projection cache (screen px/py, perspective factor, camera-space depth).
  px: number;
  py: number;
  pf: number;
  pz: number;
  projected: boolean;
}

export interface EngineLink {
  a: number;
  b: number;
  kind: "derived" | "related";
}

export interface EngineGraph {
  nodes: EngineNode[];
  links: EngineLink[];
  /** Node index -> indices into `links`. */
  nb: number[][];
  indexOf: Map<string, number>;
}

export interface Camera {
  yaw: number;
  pitch: number;
  dist: number;
  tx: number;
  ty: number;
}

export interface Forces {
  rep: number;
  link: number;
  grav: number;
  related: boolean;
}

export function createCamera(): Camera {
  return { yaw: 0.5, pitch: -0.22, dist: 1100, tx: 0, ty: 0 };
}

export function nodeRadius(n: Pick<EngineNode, "deg">): number {
  return 2.8 + Math.sqrt(n.deg) * 1.6;
}

/**
 * Build (or rebuild) the engine graph from the view-model. Nodes that existed
 * in `prev` keep their position/velocity/appear state so a merge (expand,
 * search accretion) does not re-scramble the layout.
 */
export function buildEngineGraph(
  nodes: ReadonlyArray<ViewNode>,
  links: ReadonlyArray<ViewLink>,
  prev?: EngineGraph,
  rand: () => number = Math.random,
): EngineGraph {
  const prevBy = prev ? new Map(prev.nodes.map((n) => [n.id, n])) : null;
  const engineNodes: EngineNode[] = nodes.map((vn) => {
    const p = prevBy?.get(vn.id);
    if (p) {
      return { ...p, group: vn.group, label: vn.label, deg: vn.deg, t: vn.t };
    }
    const a = rand() * Math.PI * 2;
    const r = 60 + rand() * 340;
    return {
      id: vn.id,
      group: vn.group,
      label: vn.label,
      deg: vn.deg,
      t: vn.t,
      x: Math.cos(a) * r,
      y: Math.sin(a) * r,
      z: (rand() - 0.5) * 520,
      vx: 0,
      vy: 0,
      vz: 0,
      on: false,
      s: 0,
      born: -9,
      px: 0,
      py: 0,
      pf: 0,
      pz: 0,
      projected: false,
    };
  });
  const indexOf = new Map(engineNodes.map((n, i) => [n.id, i] as const));
  const engineLinks: EngineLink[] = [];
  for (const l of links) {
    const a = indexOf.get(l.source);
    const b = indexOf.get(l.target);
    if (a === undefined || b === undefined || a === b) continue;
    engineLinks.push({ a, b, kind: l.kind });
  }
  const nb: number[][] = engineNodes.map(() => []);
  engineLinks.forEach((l, i) => {
    nb[l.a].push(i);
    nb[l.b].push(i);
  });
  return { nodes: engineNodes, links: engineLinks, nb, indexOf };
}

/**
 * Step visibility for the current groups + timeline position. Newly appearing
 * nodes spawn near an already-visible neighbor (fade/scale-in); returns the
 * visible set and whether anything spawned (the caller re-heats alpha).
 */
export function updateVisibility(
  g: EngineGraph,
  groups: GroupVisibility,
  t: number,
  time: number,
  rand: () => number = Math.random,
): { visible: EngineNode[]; spawned: boolean } {
  const visible: EngineNode[] = [];
  let spawned = false;
  for (let i = 0; i < g.nodes.length; i++) {
    const n = g.nodes[i];
    const on = groups[n.group] && n.t <= t;
    if (on && !n.on) {
      n.on = true;
      n.s = 0;
      n.born = time;
      spawned = true;
      const seed = g.nb[i]
        .map((li) => g.links[li])
        .map((l) => g.nodes[l.a === i ? l.b : l.a])
        .find((m) => m.on);
      if (seed) {
        n.x = seed.x + (rand() - 0.5) * 28;
        n.y = seed.y + (rand() - 0.5) * 28;
        n.z = seed.z + (rand() - 0.5) * 28;
        n.vx = 0;
        n.vy = 0;
        n.vz = 0;
      }
    } else if (!on) {
      n.on = false;
    }
    if (on) {
      n.s += (1 - n.s) * 0.1;
      visible.push(n);
    }
  }
  return { visible, spawned };
}

/**
 * One physics step over the visible set. Mutates positions/velocities and
 * returns the cooled alpha. `frame` gates the O(n^2) repulsion to every other
 * frame; `dragged` (if any) is position-pinned by the pointer. `dt60` is the
 * elapsed frame time in 60Hz-frame units (1 at 60Hz) so the alpha cooling is
 * frame-rate independent.
 */
export function physicsStep(
  g: EngineGraph,
  visible: EngineNode[],
  forces: Forces,
  alpha: number,
  frame: number,
  dragged: EngineNode | null = null,
  dt60 = 1,
): number {
  if (alpha <= 0.021) return alpha;
  const doRep = frame % 2 === 0;
  const rep = 4400 * forces.rep * alpha;
  for (let i = 0; doRep && i < visible.length; i++) {
    const p = visible[i];
    for (let j = i + 1; j < visible.length; j++) {
      const q = visible[j];
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      const dz = p.z - q.z;
      let d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 90000 || d2 === 0) continue;
      if (d2 < 36) d2 = 36;
      const f = rep / d2;
      const d = Math.sqrt(d2);
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      const fz = (dz / d) * f;
      p.vx += fx;
      p.vy += fy;
      p.vz += fz;
      q.vx -= fx;
      q.vy -= fy;
      q.vz -= fz;
    }
  }
  const nodes = g.nodes;
  for (let i = 0; i < g.links.length; i++) {
    const l = g.links[i];
    const p = nodes[l.a];
    const q = nodes[l.b];
    if (!p.on || !q.on) continue;
    if (l.kind === "related" && !forces.related) continue;
    const target = l.kind === "derived" ? 54 : 110;
    const k = (l.kind === "derived" ? 0.026 : 0.008) * forces.link * alpha;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const dz = q.z - p.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const f = (d - target) * k;
    const fx = (dx / d) * f;
    const fy = (dy / d) * f;
    const fz = (dz / d) * f;
    p.vx += fx;
    p.vy += fy;
    p.vz += fz;
    q.vx -= fx;
    q.vy -= fy;
    q.vz -= fz;
  }
  const gpull = 0.0022 * forces.grav * alpha;
  for (const p of visible) {
    p.vx -= p.x * gpull;
    p.vy -= p.y * gpull;
    p.vz -= p.z * gpull * 1.15;
    if (dragged === p) {
      p.vx = 0;
      p.vy = 0;
      p.vz = 0;
      continue;
    }
    p.vx *= 0.84;
    p.vy *= 0.84;
    p.vz *= 0.84;
    const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
    if (sp > 16) {
      const s = 16 / sp;
      p.vx *= s;
      p.vy *= s;
      p.vz *= s;
    }
    p.x += p.vx;
    p.y += p.vy;
    p.z += p.vz;
  }
  return Math.max(0.02, alpha * Math.pow(0.986, dt60));
}

/** Perspective-project one node into screen space (mutates the cache fields). */
export function project(n: EngineNode, cam: Camera, w: number, h: number): void {
  const cy = Math.cos(cam.yaw);
  const sy = Math.sin(cam.yaw);
  const x1 = n.x * cy - n.z * sy;
  const z1 = n.x * sy + n.z * cy;
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const y2 = n.y * cp - z1 * sp;
  const z2 = n.y * sp + z1 * cp;
  const zc = z2 + cam.dist;
  if (zc < 80) {
    n.projected = false;
    return;
  }
  const f = 820 / zc;
  n.px = w / 2 + cam.tx + x1 * f;
  n.py = h / 2 + cam.ty + y2 * f;
  n.pf = f;
  n.pz = zc;
  n.projected = true;
}

/** Invert a screen-space drag delta into a world-space delta at depth zc. */
export function screenToWorldDelta(
  cam: Camera,
  dx: number,
  dy: number,
  zc: number,
): { x: number; y: number; z: number } {
  const k = zc / 820;
  const dx1 = dx * k;
  const dy2 = dy * k;
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const y = dy2 * cp;
  const z1 = -dy2 * sp;
  const cy = Math.cos(cam.yaw);
  const sy = Math.sin(cam.yaw);
  return { x: dx1 * cy + z1 * sy, y, z: -dx1 * sy + z1 * cy };
}

/** Camera distance that fits the visible cloud into a w x h viewport. */
export function autoFitDistance(visible: ReadonlyArray<EngineNode>, w: number, h: number): number {
  let r2 = 0;
  for (const n of visible) {
    const d = n.x * n.x + n.y * n.y + n.z * n.z;
    if (d > r2) r2 = d;
  }
  const rad = Math.max(120, Math.sqrt(r2));
  return Math.min(4200, Math.max(200, (820 * rad) / (Math.min(w, h) * 0.44)));
}

/** Depth dimming factor for a projected node. */
export function depthFactor(n: Pick<EngineNode, "pz">, cam: Pick<Camera, "dist">): number {
  return Math.max(0.16, Math.min(1, 1.45 - n.pz / (cam.dist * 1.5)));
}

/** Hit-test the projected graph at screen coordinates (hover/click picking). */
export function pickNode(g: EngineGraph, mx: number, my: number): EngineNode | null {
  let best: EngineNode | null = null;
  let bd = Infinity;
  for (const n of g.nodes) {
    if (!n.on || !n.projected) continue;
    const d = Math.hypot(n.px - mx, n.py - my);
    if (d >= Math.max(nodeRadius(n) * n.pf + 7, 10)) continue;
    // The cursor is inside this node's pick radius. Among overlapping
    // candidates prefer the front-most (smallest projected depth), then the
    // closest center as the tiebreak.
    if (best === null || n.pz < best.pz || (n.pz === best.pz && d < bd)) {
      bd = d;
      best = n;
    }
  }
  return best;
}

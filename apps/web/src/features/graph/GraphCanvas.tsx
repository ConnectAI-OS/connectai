/**
 * GraphCanvas: the ONLY canvas-touching file in the graph feature. Binds the
 * pure engine (graph-engine.ts) to a <canvas> inside effects: RAF loop, DPR
 * sizing, orbit/pan/zoom/drag pointer handling, hover picking, auto-fit zoom
 * until the user zooms, depth dimming, appear ripples, labels, and the search
 * dim. Nothing here touches window/canvas at module scope (SSG safety), and
 * jsdom tests mock this module entirely.
 *
 * Ported from the Brain Graph design mockup's canvas engine; all colors arrive
 * RESOLVED (hex/rgba strings) from the page, which re-resolves them on theme
 * change.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useLayoutEffect, useRef } from "react";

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
  type EngineGraph,
  type EngineNode,
} from "@/features/graph/graph-engine";
import {
  nodeColor,
  truncateLabel,
  type GraphColors,
  type GroupVisibility,
  type ViewLink,
  type ViewNode,
} from "@/features/graph/graph-model";

export interface GraphSettings {
  related: boolean;
  labels: boolean;
  spin: boolean;
  rep: number;
  link: number;
  grav: number;
}

export interface GraphCanvasProps {
  nodes: ViewNode[];
  links: ViewLink[];
  colors: GraphColors;
  groups: GroupVisibility;
  /** Timeline scrubber position (0..TIME_STEPS). */
  t: number;
  /** Live (undebounced) search text: non-matching nodes dim on canvas. */
  searchQuery: string;
  selectedId: string | null;
  settings: GraphSettings;
  /** Increment to re-raise alpha and reset the camera pan/zoom. */
  reheatNonce: number;
  /** Set to center + zoom the camera onto a node (match-list click). */
  focusRequest: { id: string; nonce: number } | null;
  onNodeSelect: (id: string) => void;
  onHoverChange?: (label: string | null) => void;
}

export default function GraphCanvas(props: GraphCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Latest-props ref so the single RAF loop reads fresh values without being
  // torn down per render. Written in a layout effect (never during render) so
  // concurrent renders cannot leak an uncommitted props object into the loop.
  const propsRef = useRef(props);
  // Repaint request for the idle short-circuit: anything that changes visual
  // state marks dirty; when in doubt, mark dirty (a missed repaint is worse
  // than a wasted frame).
  const dirtyRef = useRef(true);
  useLayoutEffect(() => {
    propsRef.current = props;
    dirtyRef.current = true;
  });

  const graphRef = useRef<EngineGraph | null>(null);
  const camRef = useRef(createCamera());
  const alphaRef = useRef(1);
  const userZoomRef = useRef(false);
  const followRef = useRef<string | null>(null);
  const distTargetRef = useRef<number | null>(null);

  // Rebuild the engine graph when the data changes, preserving positions for
  // nodes that already exist (expand/search accretion does not re-scramble).
  useEffect(() => {
    graphRef.current = buildEngineGraph(props.nodes, props.links, graphRef.current ?? undefined);
    alphaRef.current = Math.max(alphaRef.current, 0.7);
  }, [props.nodes, props.links]);

  // Reheat: re-raise alpha, release follow/zoom overrides, recenter the pan.
  useEffect(() => {
    if (props.reheatNonce === 0) return;
    alphaRef.current = 1;
    userZoomRef.current = false;
    followRef.current = null;
    distTargetRef.current = null;
    camRef.current.tx = 0;
    camRef.current.ty = 0;
  }, [props.reheatNonce]);

  // Focus request: follow the node and glide the zoom in.
  useEffect(() => {
    if (!props.focusRequest) return;
    followRef.current = props.focusRequest.id;
    userZoomRef.current = true;
    distTargetRef.current = Math.min(camRef.current.dist, 640);
    alphaRef.current = Math.max(alphaRef.current, 0.4);
  }, [props.focusRequest]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const cam = camRef.current;

    let raf = 0;
    let time = 0;
    let frame = 0;
    let drag: { node: EngineNode; x: number; y: number } | null = null;
    let pan: { x: number; y: number; tx: number; ty: number } | null = null;
    let orbit: { x: number; y: number; yaw: number; pitch: number } | null = null;
    let hoverId: string | null = null;

    const pickAt = (e: MouseEvent): EngineNode | null => {
      const g = graphRef.current;
      if (!g) return null;
      const r = cv.getBoundingClientRect();
      return pickNode(g, e.clientX - r.left, e.clientY - r.top);
    };

    const onMouseDown = (e: MouseEvent) => {
      dirtyRef.current = true;
      const n = pickAt(e);
      followRef.current = null;
      distTargetRef.current = null;
      if (n) {
        drag = { node: n, x: e.clientX, y: e.clientY };
        alphaRef.current = Math.max(alphaRef.current, 0.45);
        propsRef.current.onNodeSelect(n.id);
      } else if (e.shiftKey || e.metaKey || e.button === 1) {
        pan = { x: e.clientX, y: e.clientY, tx: cam.tx, ty: cam.ty };
      } else {
        orbit = { x: e.clientX, y: e.clientY, yaw: cam.yaw, pitch: cam.pitch };
      }
      cv.style.cursor = "grabbing";
    };

    const onWindowMove = (e: MouseEvent) => {
      if (drag || orbit || pan) dirtyRef.current = true;
      if (drag) {
        const n = drag.node;
        const w = screenToWorldDelta(cam, e.clientX - drag.x, e.clientY - drag.y, n.pz);
        n.x += w.x;
        n.y += w.y;
        n.z += w.z;
        drag.x = e.clientX;
        drag.y = e.clientY;
        alphaRef.current = Math.max(alphaRef.current, 0.35);
        return;
      }
      if (orbit) {
        cam.yaw = orbit.yaw + (e.clientX - orbit.x) * 0.006;
        cam.pitch = Math.max(-1.25, Math.min(1.25, orbit.pitch + (e.clientY - orbit.y) * 0.005));
        return;
      }
      if (pan) {
        cam.tx = pan.tx + (e.clientX - pan.x);
        cam.ty = pan.ty + (e.clientY - pan.y);
      }
    };

    const onWindowUp = () => {
      dirtyRef.current = true;
      drag = null;
      pan = null;
      orbit = null;
      cv.style.cursor = "grab";
    };

    const onCanvasMove = (e: MouseEvent) => {
      if (drag || pan || orbit) return;
      const n = pickAt(e);
      const id = n ? n.id : null;
      if (id !== hoverId) {
        hoverId = id;
        dirtyRef.current = true;
        cv.style.cursor = n ? "pointer" : "grab";
        propsRef.current.onHoverChange?.(n ? n.label : null);
      }
    };

    const onMouseLeave = () => {
      hoverId = null;
      dirtyRef.current = true;
      propsRef.current.onHoverChange?.(null);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      dirtyRef.current = true;
      distTargetRef.current = null;
      userZoomRef.current = true;
      cam.dist = Math.min(4200, Math.max(160, cam.dist * Math.exp(e.deltaY * 0.0012)));
    };

    cv.addEventListener("mousedown", onMouseDown);
    cv.addEventListener("mousemove", onCanvasMove);
    cv.addEventListener("mouseleave", onMouseLeave);
    cv.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("mousemove", onWindowMove);
    window.addEventListener("mouseup", onWindowUp);

    // A resize changes the backing-store size check inside draw; observe it so
    // an idle scene still repaints promptly on layout changes.
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        dirtyRef.current = true;
      });
      resizeObserver.observe(cv);
    }

    const draw = (dt60: number) => {
      const g = graphRef.current;
      const { colors, groups, t, searchQuery, selectedId, settings } = propsRef.current;
      if (!g) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      if (!w || !h) return;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      const ctx = cv.getContext("2d");
      if (!ctx) return;

      if (settings.spin && !orbit && !drag) cam.yaw += 0.0013;
      if (distTargetRef.current !== null) {
        cam.dist += (distTargetRef.current - cam.dist) * 0.07;
        if (Math.abs(distTargetRef.current - cam.dist) < 3) distTargetRef.current = null;
      }

      const { visible, spawned } = updateVisibility(g, groups, t, time);
      if (spawned) alphaRef.current = Math.max(alphaRef.current, 0.5);
      alphaRef.current = physicsStep(
        g,
        visible,
        { rep: settings.rep, link: settings.link, grav: settings.grav, related: settings.related },
        alphaRef.current,
        frame,
        drag?.node ?? null,
        dt60,
      );

      if (followRef.current !== null) {
        const fi = g.indexOf.get(followRef.current);
        const fn = fi !== undefined ? g.nodes[fi] : undefined;
        if (fn && fn.on && fn.projected) {
          cam.tx += (w / 2 - fn.px) * 0.09;
          cam.ty += (h / 2 - fn.py) * 0.09;
        }
      }

      if (!userZoomRef.current && visible.length) {
        cam.dist += (autoFitDistance(visible, w, h) - cam.dist) * 0.05;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      for (const n of visible) project(n, cam, w, h);

      const q = searchQuery.trim().toLowerCase();
      const hoverIdx = hoverId !== null ? g.indexOf.get(hoverId) : undefined;
      const selIdx = selectedId !== null ? g.indexOf.get(selectedId) : undefined;
      const focus = selIdx ?? hoverIdx ?? null;
      const near = new Set<number>();
      if (focus !== null) {
        near.add(focus);
        for (const li of g.nb[focus] ?? []) {
          const l = g.links[li];
          near.add(l.a);
          near.add(l.b);
        }
      }
      const dim = (n: EngineNode, i: number): number => {
        if (focus !== null && !near.has(i)) return 0.1;
        if (q && !n.label.toLowerCase().includes(q)) return 0.12;
        return 1;
      };
      const idxOf = (n: EngineNode): number => g.indexOf.get(n.id) ?? -1;

      // Links.
      for (const l of g.links) {
        const p = g.nodes[l.a];
        const r = g.nodes[l.b];
        if (!p.on || !r.on || !p.projected || !r.projected) continue;
        if (l.kind === "related" && !settings.related) continue;
        const hot = focus !== null && (l.a === focus || l.b === focus);
        const o =
          Math.min(dim(p, l.a), dim(r, l.b)) *
          Math.min(depthFactor(p, cam), depthFactor(r, cam)) *
          Math.min(p.s, r.s);
        let alpha = l.kind === "derived" ? 0.15 : 0.06;
        if (hot) alpha = l.kind === "derived" ? 0.8 : 0.38;
        ctx.lineWidth = hot ? 1.3 : 0.9;
        ctx.globalAlpha = hot ? alpha : alpha * o;
        ctx.strokeStyle = hot ? colors.linkHot : colors.link;
        if (l.kind === "related") ctx.setLineDash([2, 3]);
        else ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(r.px, r.py);
        ctx.stroke();
        if (hot && l.kind === "derived") {
          const u = (time * 0.32 + (l.a % 7) * 0.14) % 1;
          ctx.setLineDash([]);
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = colors.particle;
          ctx.beginPath();
          ctx.arc(p.px + (r.px - p.px) * u, p.py + (r.py - p.py) * u, 1.9, 0, 6.2832);
          ctx.fill();
        }
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      // Nodes, painter-sorted far-to-near.
      const order = visible.filter((n) => n.projected).sort((a, b) => b.pz - a.pz);
      for (const n of order) {
        const i = idxOf(n);
        const dz = depthFactor(n, cam);
        const r = Math.max(1, nodeRadius(n) * n.pf * (0.4 + 0.6 * n.s));
        const o = dim(n, i) * dz;
        const c = nodeColor(n.group, colors);
        const age = time - n.born;
        if (age < 0.7) {
          ctx.globalAlpha = (1 - age / 0.7) * 0.5 * dim(n, i);
          ctx.strokeStyle = c;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(n.px, n.py, r + age * 26, 0, 6.2832);
          ctx.stroke();
        }
        ctx.globalAlpha = o;
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc(n.px, n.py, r, 0, 6.2832);
        ctx.fill();
        if (n.group === "source" || n.deg >= 12) {
          ctx.globalAlpha = o * 0.22;
          ctx.beginPath();
          ctx.arc(n.px, n.py, r + 6, 0, 6.2832);
          ctx.fill();
        }
        if (i === focus) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = colors.ring;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(n.px, n.py, r + 4, 0, 6.2832);
          ctx.stroke();
          ctx.globalAlpha = 0.28 + 0.18 * Math.sin(time * 3);
          ctx.strokeStyle = c;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(n.px, n.py, r + 9 + 3 * Math.sin(time * 3), 0, 6.2832);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      // Labels.
      if (settings.labels) {
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.font = "11px Geist, sans-serif";
        for (const n of order) {
          const i = idxOf(n);
          const big = n.group === "source" || n.deg >= 10;
          const show =
            i === focus || (focus !== null && near.has(i)) || (focus === null && (big || n.pf > 1.1));
          if (!show) continue;
          const o = dim(n, i) * depthFactor(n, cam) * n.s;
          if (o < 0.2) continue;
          ctx.globalAlpha = Math.min(1, o) * (i === focus ? 1 : 0.75);
          ctx.fillStyle = i === focus ? colors.labelFocus : colors.label;
          ctx.fillText(truncateLabel(n.label), n.px, n.py + Math.max(1, nodeRadius(n) * n.pf) + 4);
          ctx.globalAlpha = 1;
        }
      }
    };

    // Frame-rate independence: derive a clamped dt from the RAF timestamp
    // (identical to the old fixed step at 60Hz; clamped so a background tab
    // resume does not jump the simulation).
    let lastTs: number | null = null;
    const tick = (ts: number) => {
      const dt = lastTs === null ? 1 / 60 : Math.min(3 / 60, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;
      time += dt;
      frame += 1;
      // Idle short-circuit: skip the draw work while the scene is fully
      // static. Any continuous animation (physics above its floor, spin, zoom
      // glide, camera follow, pointer interaction, selection/hover pulses)
      // counts as animating; dirtyRef catches one-shot changes, and the
      // every-30th-frame repaint is a conservative safety net.
      const p = propsRef.current;
      const animating =
        alphaRef.current > 0.021 ||
        p.settings.spin ||
        distTargetRef.current !== null ||
        followRef.current !== null ||
        drag !== null ||
        pan !== null ||
        orbit !== null ||
        hoverId !== null ||
        p.selectedId !== null;
      if (animating || dirtyRef.current || frame % 30 === 0) {
        dirtyRef.current = false;
        draw(dt * 60);
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(raf);
      resizeObserver?.disconnect();
      cv.removeEventListener("mousedown", onMouseDown);
      cv.removeEventListener("mousemove", onCanvasMove);
      cv.removeEventListener("mouseleave", onMouseLeave);
      cv.removeEventListener("wheel", onWheel);
      window.removeEventListener("mousemove", onWindowMove);
      window.removeEventListener("mouseup", onWindowUp);
    };
  }, []);

  return (
    <div className="graph-canvas" data-testid="graph-canvas">
      <canvas ref={canvasRef} aria-label="Brain graph canvas" />
    </div>
  );
}

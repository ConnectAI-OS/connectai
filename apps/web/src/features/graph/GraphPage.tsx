/**
 * GraphPage: the Obsidian-style brain graph over GET /brain/graph, built to the
 * Brain Graph design mockup inside the existing AppShell.
 *
 * Two modes toggled by the header pill:
 *   - FULL ("Full screen"): the canvas fills the content area, with a HUD stat
 *     line, a floating selection card, a bottom "Brain as it grew" timeline bar
 *     with legend, and a right rail (Groups / Display / Forces).
 *   - EMBED ("In brain view"): an editorial column (serif display heading) with
 *     the graph in a 440px panel card, chip group filters, a footer timeline,
 *     and the selection as an inline card.
 *
 * Data: useAsync + the temporary getBrainGraph shim, debounced ~300ms on the
 * search text; every response MERGES into the accumulated graph (mergeGraphs),
 * so a search that returns no hits never blanks the canvas and clearing the
 * search does not flash. "Expand connections" is a one-shot seed fetch merged
 * the same way. The match-list dropdown under the search box is the DOM-
 * reachable affordance (canvas nodes are not DOM); as-you-type text also dims
 * non-matching nodes on canvas.
 *
 * The timeline scrubber is client-side only: nodes map onto 0..96 steps from
 * occurredAt (graph-model.assignTimes); play advances ~0.55 step per 60Hz
 * frame, dt-scaled from the RAF timestamp so playback speed is frame-rate
 * independent.
 *
 * Colors: CSS variables are resolved to concrete strings for the canvas and
 * re-resolved when the theme mode flips. PRIVACY (BINDING): only API-provided
 * label / kind / provider fields render.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useMemo, useRef, useState } from "react";

import connectaiMark from "@/assets/connectai-mark.svg";
import { Icon } from "@/components/icons";
import { useThemeMode } from "@/context/ThemeModeContext";
import { useAsync } from "@/hooks/useAsync";
import { getBrainGraph, type BrainGraph, type GraphNode } from "@/features/graph/api";
import GraphCanvas, { type GraphSettings } from "@/features/graph/GraphCanvas";
import LayerToggles from "@/features/graph/LayerToggles";
import NodeDetailPanel from "@/features/graph/NodeDetailPanel";
import {
  GROUP_BY_TYPE,
  GROUP_CSS_VAR,
  TIME_STEPS,
  buildViewGraph,
  dateForT,
  derivedNeighbors,
  groupCounts,
  mergeGraphs,
  visibleStats,
  type GraphColors,
  type Group,
  type GroupVisibility,
} from "@/features/graph/graph-model";

const EMPTY_GRAPH: BrainGraph = { nodes: [], edges: [], truncated: false };

// Dark-theme token values as fallbacks for environments where the CSS custom
// properties are not present (jsdom).
const FALLBACK_COLORS: GraphColors = {
  source: "#6f8fd6",
  doc: "#e0b860",
  entity: "#cf7350",
  fact: "#3f9b82",
  link: "#f3f1e8",
  linkHot: "#3f9b82",
  particle: "#bfe6d9",
  label: "#b7c2ba",
  labelFocus: "#fbfaf4",
  ring: "#f3f1e8",
};

function resolveGraphColors(): GraphColors {
  if (typeof document === "undefined") return FALLBACK_COLORS;
  const styles = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    source: v("--slate", FALLBACK_COLORS.source),
    doc: v("--gold", FALLBACK_COLORS.doc),
    entity: v("--clay", FALLBACK_COLORS.entity),
    fact: v("--accent", FALLBACK_COLORS.fact),
    link: v("--fg", FALLBACK_COLORS.link),
    linkHot: v("--accent", FALLBACK_COLORS.linkHot),
    particle: v("--accent-ink", FALLBACK_COLORS.particle),
    label: v("--fg-muted", FALLBACK_COLORS.label),
    labelFocus: v("--fg-strong", FALLBACK_COLORS.labelFocus),
    ring: v("--fg", FALLBACK_COLORS.ring),
  };
}

type Mode = "full" | "embed";

export default function GraphPage() {
  const { mode: themeMode } = useThemeMode();
  const [mode, setMode] = useState<Mode>("full");

  // Search: qInput is live (canvas dim + match list intent); q is the ~300ms
  // debounced value that drives the refetch.
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(qInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [qInput]);

  const fetched = useAsync(
    (signal) => getBrainGraph(q ? { q } : {}, { signal }),
    [q],
  );

  // Accumulated graph: every response merges in, so search misses never blank
  // the canvas and expands accrete.
  const [graph, setGraph] = useState<BrainGraph>(EMPTY_GRAPH);
  useEffect(() => {
    const data = fetched.data;
    if (!data) return;
    setGraph((current) => mergeGraphs(current, data));
  }, [fetched.data]);

  const view = useMemo(() => buildViewGraph(graph), [graph]);

  const [groups, setGroups] = useState<GroupVisibility>({
    source: true,
    doc: true,
    entity: true,
    fact: true,
  });
  const [related, setRelated] = useState(true);
  const [labels, setLabels] = useState(true);
  const [spin, setSpin] = useState(true);
  const [rep, setRep] = useState(1);
  const [linkStrength, setLinkStrength] = useState(1);
  const [grav, setGrav] = useState(1);
  const [reheatNonce, setReheatNonce] = useState(0);

  const [t, setT] = useState<number>(TIME_STEPS);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let lastTs: number | null = null;
    const step = (ts: number) => {
      // dt-scaled advance (identical to the old fixed step at 60Hz, clamped
      // so a background-tab resume does not jump the scrubber). The updater
      // only clamps; completion detection lives in the effect below, since
      // state updaters must stay pure.
      const dt = lastTs === null ? 1 / 60 : Math.min(3 / 60, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;
      setT((prev) => Math.min(TIME_STEPS, prev + 0.55 * dt * 60));
      raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(raf);
  }, [playing]);

  // Stop playback once the scrubber reaches the end of the timeline.
  useEffect(() => {
    if (playing && t >= TIME_STEPS) setPlaying(false);
  }, [playing, t]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverLabel, setHoverLabel] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ id: string; nonce: number } | null>(null);
  const focusNonceRef = useRef(0);

  const [expanding, setExpanding] = useState(false);
  const [noNewFor, setNoNewFor] = useState<string | null>(null);
  const [expandError, setExpandError] = useState<string | null>(null);
  // Expand outcome handoff: the seed merge runs inside the functional setGraph
  // updater (so it can never discard a concurrent debounced-search merge). The
  // updater stays pure: it only records whether the graph grew in this ref,
  // and the nonce effect applies the no-new-connections state after commit,
  // once the updater has definitely run.
  const expandOutcomeRef = useRef<{ id: string; grew: boolean } | null>(null);
  const [expandNonce, setExpandNonce] = useState(0);
  useEffect(() => {
    if (expandNonce === 0) return;
    const outcome = expandOutcomeRef.current;
    if (outcome) setNoNewFor(outcome.grew ? null : outcome.id);
  }, [expandNonce]);

  // Canvas colors, re-resolved on theme flips. The theme provider writes
  // data-theme in its OWN effect, which runs after this child effect in the
  // same flush (React runs child effects first), so the re-resolve is
  // deferred to a microtask: it then reads the CSS variables for the NEW
  // theme, still before paint. Resolving during render (or directly in the
  // effect body) would be one theme-flip behind.
  const [colors, setColors] = useState(resolveGraphColors);
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setColors(resolveGraphColors());
    });
    return () => {
      cancelled = true;
    };
  }, [themeMode]);

  const stats = useMemo(() => visibleStats(view, groups, t, related), [view, groups, t, related]);
  const counts = useMemo(() => groupCounts(view, t), [view, t]);
  const dateLabel = dateForT(view, t);

  const selected = selectedId ? (view.nodes.find((n) => n.id === selectedId) ?? null) : null;
  const neighbors = useMemo(
    () => (selected ? derivedNeighbors(view, selected.id) : []),
    [view, selected],
  );

  const matches = useMemo(() => {
    const query = q.toLowerCase();
    if (!query || !fetched.data) return [];
    const nodes = fetched.data.nodes;
    const byLabel = nodes.filter((n) => n.label.toLowerCase().includes(query));
    // Server-side q already filtered this response, so when no label matches
    // client-side the fallback to every returned node is intentional.
    const pool = byLabel.length > 0 ? byLabel : nodes;
    return pool
      .slice()
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 12);
  }, [q, fetched.data]);
  const noMatches = Boolean(q) && !fetched.loading && (fetched.data?.nodes.length ?? 0) === 0;

  const settings: GraphSettings = { related, labels, spin, rep, link: linkStrength, grav };

  const isEmpty = !fetched.loading && !fetched.error && !q && view.nodes.length === 0;
  const isLoading = fetched.loading && view.nodes.length === 0;

  const toggleGroup = (g: Group) => setGroups((cur) => ({ ...cur, [g]: !cur[g] }));

  const selectNode = (id: string) => {
    setSelectedId(id);
    setNoNewFor(null);
    setExpandError(null);
  };

  const focusNode = (id: string) => {
    selectNode(id);
    const node = view.nodes.find((n) => n.id === id);
    if (node) setT((cur) => Math.max(cur, node.t));
    focusNonceRef.current += 1;
    setFocusRequest({ id, nonce: focusNonceRef.current });
  };

  const pickMatch = (node: GraphNode) => {
    // The match is guaranteed present after the merge effect; select + center
    // it and clear the search so the canvas undims.
    focusNode(node.id);
    setQInput("");
  };

  const expand = async (id: string) => {
    setExpanding(true);
    setExpandError(null);
    try {
      const sub = await getBrainGraph({ seed: id });
      setGraph((current) => {
        const merged = mergeGraphs(current, sub);
        const grew =
          merged.nodes.length !== current.nodes.length ||
          merged.edges.length !== current.edges.length;
        expandOutcomeRef.current = { id, grew };
        return grew ? merged : current;
      });
      setExpandNonce((n) => n + 1);
    } catch (e) {
      setExpandError(e instanceof Error ? e.message : "Could not expand connections.");
    } finally {
      setExpanding(false);
    }
  };

  const togglePlay = () => {
    if (!playing && t >= TIME_STEPS) setT(0);
    setPlaying((cur) => !cur);
  };

  const detailPanel = (variant: "floating" | "inline") =>
    selected ? (
      <NodeDetailPanel
        variant={variant}
        node={selected}
        neighbors={neighbors}
        onSelectNeighbor={focusNode}
        onExpand={() => void expand(selected.id)}
        expanding={expanding}
        exhausted={noNewFor === selected.id}
        expandError={expandError}
        onClose={() => setSelectedId(null)}
      />
    ) : null;

  const canvas = (
    <GraphCanvas
      nodes={view.nodes}
      links={view.links}
      colors={colors}
      groups={groups}
      t={t}
      searchQuery={qInput}
      selectedId={selectedId}
      settings={settings}
      reheatNonce={reheatNonce}
      focusRequest={focusRequest}
      onNodeSelect={selectNode}
      onHoverChange={setHoverLabel}
    />
  );

  const timelineSlider = (
    <input
      type="range"
      min={0}
      max={TIME_STEPS}
      step={1}
      value={Math.round(t)}
      aria-label="Brain growth timeline"
      data-testid="graph-timeline"
      onChange={(e) => {
        setPlaying(false);
        setT(Number(e.target.value));
      }}
    />
  );

  return (
    <div className="graph-page" data-testid="graph-page">
      <div className="graph-toolbar">
        <div className="graph-search">
          <label className="graph-search-box" aria-label="Search the graph">
            <Icon name="search" size={15} stroke={1.8} />
            <input
              type="search"
              placeholder="Search the graph"
              value={qInput}
              data-testid="graph-search-input"
              onChange={(e) => setQInput(e.target.value)}
            />
          </label>
          {q && (matches.length > 0 || noMatches) ? (
            <div className="graph-matches" data-testid="graph-match-list" role="listbox" aria-label="Graph matches">
              {matches.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  role="option"
                  aria-selected={selectedId === n.id}
                  className="graph-match"
                  data-testid={`graph-match-${n.id}`}
                  onClick={() => pickMatch(n)}
                >
                  <span
                    className="dot"
                    style={{ background: GROUP_CSS_VAR[GROUP_BY_TYPE[n.type]] }}
                    aria-hidden="true"
                  />
                  <span className="ttl">{n.label}</span>
                  <span className="kind">{n.kind}</span>
                </button>
              ))}
              {noMatches ? (
                <div className="graph-match muted" data-testid="graph-no-matches" role="status">
                  No matches in the brain.
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="graph-toolbar-spacer" />
        <div className="graph-status" data-testid="graph-asof">
          <span className="dot" aria-hidden="true" />
          <span>{dateLabel ? `grounded as of ${dateLabel}` : "grounded live"}</span>
        </div>
        <div className="graph-mode" role="group" aria-label="Graph view mode">
          <button
            type="button"
            aria-pressed={mode === "full"}
            data-testid="graph-mode-full"
            onClick={() => setMode("full")}
          >
            Full screen
          </button>
          <button
            type="button"
            aria-pressed={mode === "embed"}
            data-testid="graph-mode-embed"
            onClick={() => setMode("embed")}
          >
            In brain view
          </button>
        </div>
      </div>

      {view.truncated ? (
        <div className="pending graph-banner" data-testid="graph-truncated-banner">
          <span className="txt">
            Showing a truncated view of the graph. Search to focus a region, or expand a node to pull
            in its connections.
          </span>
        </div>
      ) : null}
      {fetched.error && view.nodes.length === 0 ? (
        <div className="pending graph-banner" role="alert" data-testid="graph-error">
          <span className="txt">Could not load the brain graph. {fetched.error.message}</span>
          <button className="btn btn-ghost" onClick={fetched.reload} type="button">
            Retry
          </button>
        </div>
      ) : null}

      {mode === "full" ? (
        <div className="graph-full">
          <div className="graph-stage">
            {canvas}
            <div className="graph-hud">
              <div>
                {stats.nodes} nodes · {stats.links} links
              </div>
              <div>{hoverLabel ?? "drag to orbit · scroll to zoom · shift-drag to pan"}</div>
            </div>
            {isLoading ? (
              <div className="graph-center-note" data-testid="graph-loading" role="status">
                <h3>Waking the brain.</h3>
                <p>Loading the knowledge graph from your connected tools.</p>
              </div>
            ) : null}
            {isEmpty ? (
              <div className="graph-center-note" data-testid="graph-empty">
                <img className="mark" src={connectaiMark} alt="" />
                <h3>Nothing in the brain yet.</h3>
                <p>Connect a tool and ConnectAI will derive the graph of what your company knows.</p>
              </div>
            ) : null}
            {detailPanel("floating")}
            <div className="graph-timeline-bar">
              <button
                type="button"
                className="graph-play"
                aria-label={playing ? "Pause timeline" : "Play timeline"}
                data-testid="graph-play"
                onClick={togglePlay}
              >
                {playing ? "❚❚" : "▶"}
              </button>
              <div className="track">
                <div className="row">
                  <span>Brain as it grew</span>
                  <span data-testid="graph-timeline-date">{dateLabel ?? "no dated knowledge yet"}</span>
                </div>
                {timelineSlider}
              </div>
              <div className="graph-legend" aria-hidden="true">
                <span style={{ color: GROUP_CSS_VAR.source }}>sources</span>
                <span style={{ color: GROUP_CSS_VAR.doc }}>documents</span>
                <span style={{ color: GROUP_CSS_VAR.entity }}>entities</span>
                <span style={{ color: GROUP_CSS_VAR.fact }}>brain facts</span>
              </div>
            </div>
          </div>

          <aside className="graph-rail" aria-label="Graph controls">
            <LayerToggles variant="rows" groups={groups} counts={counts} onToggle={toggleGroup} />

            <div className="rail-div" />

            <section aria-label="Display options">
              <div className="rail-title">Display</div>
              <button
                type="button"
                className="graph-row"
                aria-pressed={related}
                data-testid="graph-toggle-related"
                onClick={() => setRelated((v) => !v)}
              >
                <span className="lbl">Relatedness links</span>
                <span className={`val${related ? " on" : ""}`}>{related ? "on" : "off"}</span>
              </button>
              <button
                type="button"
                className="graph-row"
                aria-pressed={spin}
                data-testid="graph-toggle-spin"
                onClick={() => setSpin((v) => !v)}
              >
                <span className="lbl">Auto-rotate</span>
                <span className={`val${spin ? " on" : ""}`}>{spin ? "on" : "off"}</span>
              </button>
              <button
                type="button"
                className="graph-row"
                aria-pressed={labels}
                data-testid="graph-toggle-labels"
                onClick={() => setLabels((v) => !v)}
              >
                <span className="lbl">Labels</span>
                <span className={`val${labels ? " on" : ""}`}>{labels ? "on" : "off"}</span>
              </button>
            </section>

            <div className="rail-div" />

            <section aria-label="Force settings">
              <div className="rail-title">Forces</div>
              <div className="graph-force">
                <div className="row">
                  <span>Repel</span>
                  <span className="val">{rep.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={2.6}
                  step={0.1}
                  value={rep}
                  aria-label="Repel force"
                  data-testid="graph-force-rep"
                  onChange={(e) => setRep(Number(e.target.value))}
                />
              </div>
              <div className="graph-force">
                <div className="row">
                  <span>Link strength</span>
                  <span className="val">{linkStrength.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={2.4}
                  step={0.1}
                  value={linkStrength}
                  aria-label="Link strength"
                  data-testid="graph-force-link"
                  onChange={(e) => setLinkStrength(Number(e.target.value))}
                />
              </div>
              <div className="graph-force">
                <div className="row">
                  <span>Centre pull</span>
                  <span className="val">{grav.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={2.4}
                  step={0.1}
                  value={grav}
                  aria-label="Centre pull"
                  data-testid="graph-force-grav"
                  onChange={(e) => setGrav(Number(e.target.value))}
                />
              </div>
              <button
                type="button"
                className="graph-reheat"
                data-testid="graph-reheat"
                onClick={() => setReheatNonce((n) => n + 1)}
              >
                Reheat simulation
              </button>
            </section>
          </aside>
        </div>
      ) : (
        <div className="graph-embed" data-testid="graph-embed">
          <div className="graph-embed-inner">
            <div className="graph-eyebrow-mono">The company brain</div>
            <h2>What your brain knows, and where it learned it.</h2>
            <p className="lede">
              Every durable fact traces back to a breadcrumb in a tool you connected. Hover a node to
              see its neighbourhood; click one to open its sources.
            </p>

            <div className="graph-embed-panel">
              <div className="graph-embed-head">
                <div className="t">Knowledge graph</div>
                <LayerToggles variant="chips" groups={groups} counts={counts} onToggle={toggleGroup} />
                <button
                  type="button"
                  className="graph-chip-expand"
                  data-testid="graph-expand-mode"
                  onClick={() => setMode("full")}
                >
                  Expand →
                </button>
              </div>
              <div className="graph-embed-stage">
                {canvas}
                <div className="graph-hud">
                  <div>
                    {stats.nodes} nodes · {stats.links} links
                  </div>
                </div>
                {isEmpty ? (
                  <div className="graph-center-note" data-testid="graph-empty">
                    <h3>Nothing in the brain yet.</h3>
                    <p>Connect a tool and ConnectAI will derive the graph of what your company knows.</p>
                  </div>
                ) : null}
              </div>
              <div className="graph-embed-foot">
                <span className="date" data-testid="graph-timeline-date">
                  {dateLabel ?? "no dated knowledge yet"}
                </span>
                {timelineSlider}
                <button type="button" className="play" data-testid="graph-play" onClick={togglePlay}>
                  {playing ? "pause" : "replay growth"}
                </button>
              </div>
            </div>

            {detailPanel("inline")}
          </div>
        </div>
      )}
    </div>
  );
}

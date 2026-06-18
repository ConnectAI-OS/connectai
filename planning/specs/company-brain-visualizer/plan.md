# Plan: Company Brain Visualizer

**Generated:** 2026-06-18 by FrontendEngineer for `CON-456`  
**Feature dir:** `planning/specs/company-brain-visualizer/`

## Scope Of This Slice
This document captures the frontend architecture, rollout posture, and staged implementation guidance for the Company Brain Visualizer refresh. It supersedes the frontend planning portions of `planning/specs/company-brain-value-map/` while preserving the approved product label `Value Map` inside `Brain`.

QA requirements from [CON-457](/CON/issues/CON-457) are merged into this packet as proof and release gates. Backend/API and security/privacy sections are merged from [CON-455](/CON/issues/CON-455) and [CON-459](/CON/issues/CON-459); this slice now includes the backend decision log for `GET /brain/value-map`.

## Grounding
- Normative execution contract: [CON-400 factory contract](/CON/issues/CON-400#document-factory-contract).
- UX refresh consumed from [planning/CON-451-company-brain-visualizer-refresh-2026-06-18.md](/home/thor/.paperclip/instances/default/projects/ca79c1b7-80d7-443d-af67-930d4238be96/49afcafe-5d15-4ec8-96ea-ca9c676b0fee/connectai/planning/CON-451-company-brain-visualizer-refresh-2026-06-18.md).
- Prior packet reused as historical input only: `planning/specs/company-brain-value-map/`.
- ConnectAI MCP was available in this heartbeat, but returned `no-grounding` for `CON-456`, the visualizer topic, and `CON-400`, so this slice is grounded in the Paperclip issue path plus the checked-in packet sources.

## TL;DR
Ship the visualizer as an isolated feature tree, not as a branch inside `QueryWorkbench`. SaaS gets a guarded lazy route at `/brain/value-map`; self-host reuses the same graph module but needs a separate shell entry because the self-host console does not currently expose a `Brain` nav. The first visible UI slice must already include semantic fallback, async states, reduced-motion posture, deterministic fixtures, and route gating. The first live-data slice must already enforce server-bounded counts, aggregation, and redaction guarantees rather than treating them as late hardening.

## Product And Shell Decisions
### SaaS surface
- Primary route: `/brain/value-map`.
- Navigation label: `Value Map` inside `Brain`.
- Existing `/brain` query-first workbench remains intact.
- The visualizer must not share component state with `QueryWorkbench`; route adjacency is acceptable, state coupling is not.

### Self-host surface
- Reuse the same shared graph feature module and graph response contract.
- The self-host console currently exposes `Ask`, not `Brain`, so the provisional implementation path is a dedicated guarded route adjacent to the ask surface rather than a new nav taxonomy in PR 1.
- Recommended first route: `/ask/value-map` or equivalent console-scoped path that preserves the existing shell and auth posture.
- UX follow-up required before implementation starts if the console sidebar or naming needs to diverge from the SaaS `Brain` IA. This slice does not silently invent a self-host visual taxonomy beyond the route placeholder.

## Frontend Architecture Decisions
### 1. Route isolation over workbench extension
- Add a dedicated feature tree rooted at `BrainValueMapPage`.
- Keep `/brain` query behavior in `QueryWorkbench` untouched.
- Lazy-load the visualizer route so the graph bundle does not inflate the default ask/query path.

This follows the frontend lenses:
- `State completeness`: async route loading, empty, error, restricted, and aggregated states can be built without leaking query-workbench assumptions.
- `Component reuse`: shared shell primitives may be reused, but graph rendering/state should be purpose-built.
- `No layout jank`: route-local loading shells can reserve graph, metrics, and inspector space immediately.

### 2. Canvas plus DOM split
- Canvas 2D owns node, edge, cluster-hull, hover halo, and trace emphasis rendering.
- DOM owns metrics, mode bar, filters, legend, inspector, live announcements, and semantic fallback.
- The semantic fallback is not optional polish. It is the keyboard and assistive-technology surface for node selection.

### 3. Serializable UI state, mutable rendering state
- React state owns `mode`, `filters`, `selectedNodeId`, `hoveredNodeId`, `viewportSnapshot`, `reducedMotion`, and server data status.
- Derived selectors own inspector sections, visible metrics, filtered nodes, and filtered edges.
- Refs own simulation ticks, hit regions, drag state, pixel ratio cache, and animation frame coordination.
- Node coordinates do not belong in React state.

### 4. Deterministic layout and fixture parity
- Use stable node ids plus a deterministic seed to compute initial positions.
- Allow only a bounded settle window, then freeze.
- Reduced-motion mode disables drift and trace pulses entirely.
- Fixtures for SaaS and self-host must share the same graph payload schema so screenshot and interaction baselines remain comparable across shells.

### 5. Real runtime flags
- Add server-controlled feature-flag support to runtime config or an equivalent server gate before the route is exposed.
- Required flags:
  - `brain_value_map_enabled`
  - `brain_value_map_live_data_enabled`
  - `brain_value_map_trace_enabled`
  - `brain_value_map_governance_overlay_enabled`
- Do not ship this behind client-only constants.

### 6. Bounded large-graph posture
- Payload target: up to 250 nodes / 500 edges by default.
- Hard caps stay server-enforced even if the client requests larger limits.
- Dense regions aggregate before transport and remain inspectable through aggregate inspector states.
- When limits trigger, the UI must show explicit `aggregated for clarity` messaging instead of appearing broken or silently incomplete.

### 7. Resilient data handling
- The client consumes one graph-shaped view model, not live joins across entities, facts, summaries, chats, and governance records.
- `GET /brain/value-map` is the canonical server contract. Any adapter path only normalizes that endpoint into UI view-models.
- Null, partial, or withheld overlay sections must render honest gap states rather than disappearing controls.

### Backend Decision Log
- Irreversible MVP decision: dedicated endpoint in `/brain/value-map` is required and will be used immediately for all live backend data.
- All visualizer data shaping (auth filtering, caps, aggregation, redaction, provenance redaction, and workspace isolation) happens server-side before the client receives payload data.
- Trace overlays are anchored by persisted assistant chat-message id and may return partial lineage explicitly.

## Accessibility And Motion Contract
- Keyboard order must remain: shell controls -> mode bar -> filters -> graph fallback list -> inspector actions -> secondary panels.
- Selection changes, redaction state, active filters, and trace gaps must be announced.
- Minimum 44x44px effective hit targets are required even for tiny rendered nodes.
- Mobile sheet dismissal restores focus to the originating node or control.
- Reduced-motion is a first-class rendering mode, not a CSS afterthought.

## SaaS And Self-host Rollout Posture
### Shared code
- One shared graph feature package or module tree should back both app shells.
- The graph payload schema, fixtures, selectors, and rendering engine should not fork by deployment model.

### Surface differences
- SaaS ships first because it already has the `Brain` IA.
- Self-host follows with the same graph module once the console route and shell language are approved.
- Self-host must continue to show the operator inference/provider context already used on `/ask`; the visualizer must not imply hosted inference or cloud-only data paths.

## Frontend Dependencies And Blockers
### Work that can proceed now
- Route isolation.
- Runtime flag plumbing contract.
- Shared graph types.
- Deterministic fixtures.
- Static shell with loading, empty, error, restricted, and aggregated states.
- Semantic fallback and selection model.
- Canvas interaction layer against fixtures.

### Work blocked on backend/API decisions
- Backend contract is confirmed as `/brain/value-map`; no additional adapter confirmation is required.
- Stage 5 can proceed only if production traffic is using backend-issued opaque provenance refs and explicit redaction states.
- Self-host live parity depends on route-entry approval for the console shell and re-use of the same graph contract.

## Observability Hooks
- Track feature-flag exposure, route-entry rate, data-load latency, aggregation-trigger frequency, trace-open rate, and render failures.
- Emit only safe structural telemetry: counts, mode names, latency buckets, and error codes.
- Never emit raw labels, breadcrumb payloads, or customer identifiers from graph interactions.

## Stage Ordering
1. Route and flag isolation.
2. Static fixture-driven shell with full state completeness.
3. Canvas and direct interaction.
4. Accessibility and mobile bottom-sheet completion.
5. Endpoint-backed live-data integration with hard caps and redaction assertions.
6. Trace, governance, and coverage overlays.
7. Release-proof observability, performance evidence, and QA gates.

## QA And Proof Gates
The visualizer is a UI/product-surface ticket under the [CON-400 factory contract](/CON/issues/CON-400#document-factory-contract). Green tests are necessary but not sufficient; user-facing proof is required at every stage that changes the surface.

### Required fixture coverage
- Small graph: baseline shell, selection, and provenance behavior.
- Medium graph: nominal interaction, fallback parity, and mode continuity.
- Dense graph: aggregation, cluster expansion, and performance posture.
- Empty graph: honest zero-data shell and recovery CTA.
- Restricted / redacted graph: withheld labels with visible governance metadata.
- Stale-source graph: freshness buckets and reconnect/resync guidance.
- Purged-object graph: honest missing-lineage and purge-impact handling.
- Query-trace graph: answer-path rendering plus explicit gap states.
- Cross-tenant leakage graph: zero foreign nodes, labels, breadcrumbs, or counts.

### Verification packet per PR
- Exact commands run.
- Fixtures exercised.
- Exact browser steps.
- Expected vs actual result.
- Screenshot or video evidence for UI-visible changes.
- Desktop/mobile coverage note where both surfaces changed.
- Reduced-motion note when motion or layout settling changed.
- Restricted-node note when payload, trace, or inspector logic changed.

### Stage-specific holds
- PR 1 route + fixtures: QA must confirm the deterministic fixture catalog exists before later interaction work.
- PR 2 static shell: UX + QA signoff required for hierarchy, async states, restricted state, and mobile sheet framing.
- PR 3 canvas interactions: QA proof required for hover/select/pan/zoom/reset plus fallback parity.
- PR 4 accessibility + mobile polish: UX + QA signoff required for bottom-sheet behavior, focus restoration, and reduced-motion posture.
- PR 5 endpoint-backed live data: QA proof plus privacy hold required for auth, label suppression, caps, aggregation, and leakage assertions.
- PR 6 trace + governance: UX + QA signoff plus privacy hold required for omission language and governance overlays.
- PR 7 release readiness: final QA signoff plus CTO privacy/security confirmation required before the implementation path can close.

### Release blockers
- Missing browser proof for a user-visible PR.
- Missing desktop/tablet/mobile screenshots for visual-state changes.
- Missing semantic fallback or broken keyboard order.
- Missing reduced-motion proof once animation or layout motion exists.
- Any raw text, raw URL, unauthorized label, or foreign-workspace leakage in payload or UI.
- Any unresolved review finding against the verification packet.

## Open Questions
- Should self-host use `/ask/value-map` first-phase routing, or is a new `Brain`/`Knowledge` nav required before PR 1?
- Which security reviewer should approve the next-stage privacy hold after endpoint-backed PRs, and what is their closure SLA?

## Success Condition For This Frontend Slice
Another engineer should be able to start PR 1 without rediscovering route shape, accessibility sequencing, reduced-motion posture, fixture requirements, large-graph limits, or the SaaS/self-host split. Any work beyond fixture rendering should clearly identify whether it is unblocked or waiting on backend/API or UX shell decisions.

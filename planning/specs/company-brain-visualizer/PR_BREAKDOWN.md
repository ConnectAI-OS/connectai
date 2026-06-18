# PR Breakdown: Company Brain Visualizer Frontend

Each slice is independently executable, has a bounded blast radius, and names the proof required before it can close. SaaS and self-host expectations are called out explicitly so neither surface becomes an implicit follow-up.

## PR 1: Route Isolation, Shared Types, And Runtime Flags
### Scope
- Add lazy SaaS route for `/brain/value-map`.
- Add provisional self-host route entry for the same shared feature module.
- Add shared graph-domain types, fixture seams, and server-controlled feature-flag plumbing.

### Proof gate
- Route tests prove `/brain` remains query-first and the visualizer bundle loads only on its own route.
- Runtime flag tests prove both shells hide the route cleanly when disabled.

### Notes
- This PR does not render the graph yet.
- Self-host shell naming remains provisional pending UX confirmation.

## PR 2: Static Shell And State Completeness
### Scope
- Build metrics strip, mode bar, filters, legend, inspector shell, and semantic fallback from deterministic fixtures.
- Implement loading, empty, error, restricted, and aggregation-threshold states for both shells.

### Proof gate
- Component tests cover all named states.
- Screenshot evidence captures SaaS desktop/mobile and self-host desktop shell parity.

### Notes
- This is the first visible UI PR, so accessibility fallback ships here, not later.

## PR 3: Canvas Rendering And Direct Interaction
### Scope
- Add Canvas 2D rendering for nodes, edges, clusters, hover halos, and selection focus.
- Implement hover, select, pan, zoom, and reset against fixtures.

### Proof gate
- Interaction tests prove selection drives the inspector and preserves state correctly.
- Dense fixture proof shows aggregation instead of runaway frame cost.

### Notes
- Coordinates, simulation state, and hit maps stay outside React state.

## PR 4: Accessibility, Reduced Motion, And Mobile Bottom Sheet
### Scope
- Add keyboard navigation, announcements, focus restoration, reduced-motion mode, and the mobile bottom-sheet contract.
- Finish tablet and mobile inspector behavior for SaaS and self-host wrappers.

### Proof gate
- Accessibility tests cover focus order, announcements, and reduced-motion behavior.
- Mobile screenshots or browser verification cover selection, dismiss, and focus restore flows.

### Notes
- This PR closes the core interaction model before any live data is introduced.

## PR 5: Endpoint-backed Live Data With Hard Caps
### Scope
- Consume `GET /brain/value-map` directly as the only MVP live-data path.
- Enforce server-bounded counts, aggregation markers, freshness, and redaction assertions.
- Wire SaaS and self-host to the same endpoint-backed graph contract.

### Proof gate
- Integration tests prove no raw labels, raw URLs, or unauthorized text leak through.
- Live proof shows bounded counts and honest empty/error/degraded states.

### Notes
- The dedicated endpoint is already the locked MVP decision; there is no separate adapter-first rollout.

## PR 6: Trace, Governance, And Coverage Overlays
### Scope
- Add query-trace entry from persisted chat context.
- Add governance and coverage overlays plus purge-impact preview summary.
- Handle partial lineage and withheld-policy states explicitly.

### Proof gate
- Tests cover full trace, partial trace, and no-trace flows.
- Governance overlay proof shows redaction survives across panels and telemetry hooks.

### Notes
- Do not ship this PR without backend confirmation of authorized overlay fields.

## PR 7: Release Evidence, Observability, And QA Handoff
### Scope
- Add performance telemetry, route/error instrumentation, and visual baselines.
- Package the QA handoff with a reproducible matrix for SaaS and self-host.

### Proof gate
- Targeted test suite, visual evidence, and QA handoff notes exist in Paperclip/GitHub.
- Release checklist explicitly covers loading, empty, error, restricted, reduced-motion, dense aggregation, and mobile focus restoration states.

### Notes
- Any implementation issue that actually writes code from this packet must be bound to `/specToProvenPR` per [CON-400](/CON/issues/CON-400#document-factory-contract).

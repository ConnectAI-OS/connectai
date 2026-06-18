# Frontend Implementation Plan: Company Brain Visualizer

## Success Condition
The frontend plan is complete when implementation can begin from a route-isolated, fixture-backed visualizer slice with explicit SaaS and self-host entry paths, real async states, accessibility fallback, reduced-motion behavior, deterministic tests, and clear blockers where backend/API or UX shell decisions are still required.

## Stage 1: Route Isolation And Runtime Gating
### Scope
- Add lazy SaaS route at `/brain/value-map`.
- Define the provisional self-host console route and shell-entry contract.
- Extend runtime config or server route gating so flags can hide the surface without client-only conditionals.
- Introduce shared graph-domain types and fixture loader seams.

### Why this stage exists
- `Spec fidelity`: isolates the new surface from `QueryWorkbench`.
- `Component reuse`: keeps shell reuse possible without state entanglement.
- `Resilient data handling`: creates one typed boundary for fixtures and later live payloads.

### Verification gate
- Route tests prove the visualizer bundle is isolated from `/brain`.
- Runtime-config or route-gate tests prove the feature disappears cleanly when disabled.
- `git diff --check` plus targeted route/unit tests are sufficient proof for this stage.

### Blockers
- None for SaaS route scaffolding.
- Self-host route naming requires UX confirmation before the console shell copy is considered final.

## Stage 2: Fixture-backed Static Shell
### Scope
- Build metrics strip, mode bar, filters, legend, inspector shell, and semantic fallback from deterministic fixtures.
- Implement loading, empty, error, restricted, and aggregation-threshold states.
- Reserve layout space to avoid canvas/inspector jumps as data changes.

### Required behaviors
- Loading uses skeleton metrics, a frozen placeholder contour, and stable panel dimensions.
- Empty state routes users to `Connections` on SaaS and the equivalent connect/setup surface on self-host.
- Error state preserves shell and retry action; no blank canvas collapse.
- Restricted nodes/clusters remain count-visible when policy allows.

### Verification gate
- Component tests cover each async state and restricted/aggregated fixture.
- Snapshot or screenshot evidence covers desktop and mobile shell states.
- Keyboard path to the semantic fallback is testable before canvas exists.

### Blockers
- None. This stage stays fixture-only by design.

## Stage 3: Canvas Interaction Layer
### Scope
- Render graph nodes, edges, aggregate hulls, and focus paths on Canvas 2D.
- Add hover, select, pan, zoom, reset, and neighbor highlighting.
- Keep simulation, hit map, and frame loop outside React render state.

### Required behaviors
- Hover previews never become the only path to metadata.
- Selection locks the inspector and preserves state across non-trace mode switches.
- Reset view clears filters, camera, and selected trace path together.

### Verification gate
- Interaction tests prove hover/select semantics against fixtures.
- Dense-graph fixture proves aggregation fallback instead of runaway rendering.
- Manual or automated evidence confirms there is no layout jump on selection and no React rerender loop per frame.

### Blockers
- None if fixtures remain the data source.

## Stage 4: Accessibility, Reduced Motion, And Mobile Completion
### Scope
- Add roving/fallback keyboard navigation, live announcements, focus restoration, and reduced-motion rendering mode.
- Implement tablet side-sheet and mobile bottom-sheet behavior from the refreshed UX handoff.
- Preserve background graph selection while sheets are open.

### Required behaviors
- Keyboard users can reach every selected node and inspector action.
- Reduced-motion disables drift and animated trace pulses.
- Mobile tabs remain ordered `Overview`, `Provenance`, `Governance`, `Trace`.

### Verification gate
- Accessibility-focused tests cover focus order, announcements, and dismiss/restore flows.
- Reduced-motion checks pass in both SaaS and self-host shells.
- Screenshot evidence covers desktop inspector and mobile bottom-sheet states.

### Blockers
- None for fixture-backed behavior.

## Stage 5: Endpoint-backed Live-data Slice
### Scope
- Consume the dedicated `/brain/value-map` response contract directly.
- Respect server-bounded node and edge counts and overlay metadata exactly as emitted.
- Surface aggregation markers, freshness, access state, and redaction semantics from the server contract.
- Preserve parity between SaaS and self-host payload handling.

### Why this stage is not earlier
- Frontend can prove the interaction model without blocking on backend shape.
- Live-data work has higher blast radius and must enter after state completeness and accessibility are already real.

### Required behaviors
- No raw joins in the browser that recreate policy-sensitive data.
- Honest degraded states when overlays or trace sections are partially unavailable.
- Cross-workspace caching is prevented or keyed safely by workspace.

### Verification gate
- Integration tests assert `/brain/value-map` response redaction, label suppression, and bounded counts.
- Contract snapshots prove no raw chunk text, raw URLs, or unauthorized labels appear.
- Small manual proof is acceptable only if it demonstrates SaaS and self-host parity against the same contract.

### Blockers
- Backend confirmation of caps, aggregation semantics, and trace/governance fields is complete.

## Stage 6: Trace, Governance, And Coverage Overlays
### Scope
- Add query-trace entry from persisted answer context.
- Add governance overlay, purge-impact preview summary, and coverage-gap states.
- Handle partial lineage honestly.

### Required behaviors
- Trace is anchored by chat-message lineage, not inferred from arbitrary answer text.
- Governance overlay shows counts and policy posture, not hidden records or mutation controls.
- Coverage gaps differentiate missing data from withheld data.

### Verification gate
- Fixture and live tests cover full trace, partial trace, and no-trace cases.
- Governance overlay tests prove restricted objects remain redacted across inspector and telemetry.

### Blockers
- Backend lineage and governance payload guarantees.

## Stage 7: Release Readiness
### Scope
- Add performance instrumentation and failure telemetry.
- Capture desktop/tablet/mobile visual baselines.
- Hand the user-facing flow to QA with a reproducible test plan.

### Verification gate
- Route tests, unit/integration tests, targeted E2E/Playwright coverage, accessibility checks, and screenshot evidence are recorded.
- QA receives a plan that explicitly covers loading, empty, error, restricted, reduced-motion, dense-graph aggregation, and mobile focus restoration states.
- Any downstream code-writing implementation issue must be bound to `/specToProvenPR` before closure.

## Implementation Notes
- Build the shared feature tree so SaaS and self-host import the same graph module and selectors.
- Keep shell-specific concerns at the route wrapper layer.
- Favor explicit placeholder copy over hidden gaps; this feature is trust-sensitive and should never imply completeness it does not have.

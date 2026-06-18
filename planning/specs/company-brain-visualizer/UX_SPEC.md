# UX Spec: Company Brain Visualizer

Supersedes where needed: `planning/specs/company-brain-value-map/UX_SPEC.md`

## Applicability
- SaaS: full `Brain` navigation, provider-rich metrics, approvals/answers lineage where available.
- Self-host: same route structure and interaction contract, but metrics and overlays may reflect a smaller provider set and deployment-specific governance labels.

## Information Architecture
- Primary nav: `Brain`
- Default visualizer tab: `Value Map`
- Persistent regions: shell header, metrics strip, graph canvas, filter/legend rail, detail inspector.
- Secondary regions: `Source coverage`, `Grounded answers`, `Governance state`, `Coverage gaps`.
- Global context always visible: workspace scope, freshness timestamp, active mode.

## Core Flows
### Executive value scan
1. Open `Brain` → `Value Map`.
2. Read metrics with explicit accessible/restricted scope.
3. Toggle `Value created`.
4. Select a high-value region.
5. Read the inspector and the grounded-answers slab for concrete outcomes.

### Trace an answer
1. Enter `Query trace` from an answer or from the visualizer.
2. Read the highlighted path from query to supporting objects.
3. Inspect omissions, withheld nodes, and permission basis.
4. Return to prior mode without losing the prior focus state.

### Inspect governance
1. Toggle `Trust / Governance`.
2. See sensitivity, visibility, retention, and purge-impact overlays.
3. Select a node or cluster.
4. Read policy state without exposing restricted content.

### Inspect coverage gaps
1. Open `Coverage gaps`.
2. Filter by provider, freshness bucket, or confidence posture.
3. Read which regions are stale, sparse, or disconnected.
4. Use the recovery CTA to move to `Connections` or the relevant admin path.

## Interaction States
- Default overview
- Hover
- Selected
- Focus path
- Filtered
- Aggregated cluster
- Restricted shell
- Dimmed by policy
- Partial trace
- Empty
- Loading
- Error

## State Rules
- Preserve camera, zoom, selection, and inspector posture across all non-trace mode changes.
- `Query trace` may remap the graph, but prior focus must remain named in the inspector.
- `Clear filters` does not clear selection.
- `Reset view` clears transform, filters, and focus path together.

## Empty, Loading, Error, And Redacted States
- Empty: explain that no eligible knowledge objects exist yet and link to `Connections`.
- Loading: show skeleton metrics, a frozen field placeholder, and named section labels.
- Error: preserve shell and freshness context; show retry without blanking the whole surface.
- Redacted: preserve node or cluster existence where policy allows; show why details are withheld.
- Partial trace: disclose missing lineage explicitly with a date or scope boundary.

## Privacy And Trust Affordances
- Always show workspace scope and `as of` timestamp.
- Distinguish accessible, restricted, withheld, stale, and missing.
- Never rely on color alone for governance state.
- Keep inferred edges visually distinct from source-backed edges.
- Show storage posture separately from current visibility posture.

## Accessibility Expectations
- Semantic fallback list/table for visible graph items.
- Keyboard access to every control, selected node equivalent, and inspector action.
- Screen-reader announcements for selection, filters, and redaction state.
- Reduced-motion mode disables drift and animated trace pulses.
- Minimum 44x44 effective hit areas.
- Mobile sheet dismissal returns focus to the originating element.

## Copy Direction
- Precise, calm, non-anthropomorphic.
- Prefer `stored`, `derived`, `retrieved`, `grounded`, `withheld`, `approved`, `purged`.
- Avoid metaphors that imply the system is sentient or improvisational.

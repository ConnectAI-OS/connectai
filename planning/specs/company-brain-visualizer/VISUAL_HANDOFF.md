# Visual Handoff: Company Brain Visualizer

Supersedes where needed: `planning/specs/company-brain-value-map/VISUAL_HANDOFF.md`

## Visual Direction
- First frame: pale paper field with dark particulate density.
- Shell: ConnectAI Atelier Dark, restrained and secondary to the field.
- Visual posture: editorial product surface, not neon network art and not a KPI wall.

## Layout And Anatomy
### Desktop
- Sidebar or shell rail remains dark.
- Graph field dominates the stage.
- Controls float lightly at top-left.
- Metrics read as annotation tiles, not dashboard cards.
- Inspector floats at right and stays product-bearing.

### Tablet
- Metrics compress to two columns.
- Inspector becomes a side sheet after selection.
- Lower slabs remain stacked and readable.

### Mobile
- Graph sits above a bottom sheet.
- Bottom sheet tabs: `Overview`, `Provenance`, `Governance`, `Trace`.
- Graph highlight remains visible behind the sheet.
- Controls collapse into tray or sheet actions; no crowded floating chrome.

## Palette And Tokens
- Field background: warm off-white / pale paper.
- Field marks: charcoal or near-black with opacity stepping.
- Accent usage:
  - `accent` for active safe focus
  - `gold` for value-created emphasis
  - `slate` for provenance/trace
  - `clay` for governance/restriction risk
- Color never carries meaning alone.

## Typography
- `Newsreader` for the top-line framing in hero mode.
- `Geist` for controls, UI labels, and section headings.
- `Geist Mono` for timestamps, counts, freshness, and policy metadata.

## Node And Edge Encodings
- Default nodes read as dots or tiny marks inside a shared mass.
- Aggregates read as density or ghosted hulls, not giant bubbles.
- Edges stay mostly hidden at rest.
- Trace or governance edges appear only on focus and stay hairline.
- Restricted nodes resolve into shells and metadata, not blank removals.

## Motion
- Short settling motion on initial load only.
- Selection transition: 120-180ms.
- Trace pulse: one guided pulse, not ambient shimmer.
- Reduced motion removes drift, pulsing, and nonessential camera animation.

## Inspector, Filters, Legend
- Inspector sections:
  - Why this region matters
  - Source coverage
  - Grounded answer trace
  - Governance state
- Filters stay quiet and chip-based.
- Legend is compact on desktop and drawer-based on smaller screens.

## SaaS And Self-Host Notes
- Self-host uses the same layout and token hierarchy.
- If a source category is unavailable in self-host, remove the metric or filter gracefully; do not invent empty chrome.
- Governance labels may vary by deployment, but the visual grammar stays shared.

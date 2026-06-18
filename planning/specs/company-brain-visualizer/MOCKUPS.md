# Mockups: Company Brain Visualizer

Supersedes where needed: `planning/specs/company-brain-value-map/MOCKUPS.md`

## Attached Supporting Asset
- Primary inspectable mockup: `planning/specs/company-brain-value-map/mockup/value-map-mockup.html`
- This mockup remains reusable for the visualizer packet because it now reflects the refreshed framing and mobile state.

## Overview Mockup
- Pale-field graph canvas inside the dark `Brain` shell.
- Floating controls and quiet metrics.
- First-frame copy explains the surface as inspectable product state, not concept art.

## Inspector Mockup
- Right-side floating panel on desktop.
- Contains:
  - cluster title and scope
  - value-created summary
  - source coverage summary
  - grounded answer trace summary
  - governance summary

## Answer Trace Mockup
- Path chips show query → retrieved chunks → supporting facts → summary → approved action.
- Missing lineage and withheld nodes are disclosed inline.

## Governance Overlay Mockup
- Uses overlay tinting plus inspector language to separate:
  - restricted visibility
  - retention posture
  - purge impact
  - inferred versus source-backed state

## Coverage Dashboard Mockup
- Lower slab shows stale regions, disconnected sources, confidence drop, and recovery CTA.
- Content must answer "what is missing and how do I fix it?" rather than restate the concept.

## Mobile Bottom-Sheet Mockup
- Graph remains visible above and behind the sheet.
- Sheet tabs: `Overview`, `Provenance`, `Governance`, `Trace`.
- Selected state persists while the sheet opens, closes, and reopens.

## What Remains Reusable From The Value Map Packet
- Core graph metaphor
- Trust/governance posture
- Metric honesty requirements
- Accessibility parity requirements

## What This Packet Intentionally Changes
- Stronger product framing for both SaaS and self-host.
- Clearer first-frame visual hierarchy.
- More explicit mobile sheet behavior.
- More explicit recovery language for stale and disconnected regions.

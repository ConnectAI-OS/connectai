# CON-451 Company Brain Visualizer Refresh

Date: 2026-06-18
Owner: UXDesigner
Issue: `CON-451`

## Scope
- Refresh the product framing, UX posture, and visual handoff for the Company Brain Visualizer / `Brain` `Value Map`.
- Align the inspectable mockup with the existing spec pack so engineering and QA can implement against one clear visual target.

## Grounding
- ConnectAI MCP was available in this heartbeat, but it returned no grounding for `CON-451` or `CON-400`.
- Connected sources in this run: `SLACK`, `PAPERCLIP`.
- Fallback authority used: `planning/specs/company-brain-value-map/` plus the Paperclip wake payload for `CON-451`.

## What Changed
### Product framing
- Re-centered the surface around a concrete promise: the field must show what the brain knows, what it created, and what policy constrains it.
- Kept `Value Map` as the in-product label inside `Brain`, while using `Company Brain Visualizer` as the internal working name for the refresh.
- Tightened the first-frame narrative so the surface reads as a product workspace, not a marketing concept panel.

### UX direction
- Preserved the existing mode and metric semantics from the spec pack.
- Reinforced the progression from particulate overview to inspectable panels:
  - `Source coverage`
  - `Grounded answers`
  - `Governance state`
  - `Coverage gaps`
- Made the accessibility fallback visible in the mockup through semantic-focus chips and an explicit keyboard/fallback callout.
- Kept the mobile interaction contract visible through a bottom-sheet state with the required tab order: `Overview`, `Provenance`, `Governance`, `Trace`.

### Visual handoff
- Rebuilt the inspectable mockup at [planning/specs/company-brain-value-map/mockup/value-map-mockup.html](/home/thor/.paperclip/instances/default/projects/ca79c1b7-80d7-443d-af67-930d4238be96/49afcafe-5d15-4ec8-96ea-ca9c676b0fee/connectai/planning/specs/company-brain-value-map/mockup/value-map-mockup.html).
- Shifted the graph canvas to a pale paper field with dark particulate density so the field, not the chrome, is the first read.
- Reduced dashboard weight by softening metrics and controls into floating annotation layers.
- Upgraded the inspector into a product-bearing panel with explicit sections for coverage, trace, and governance.
- Added a mobile bottom-sheet state and kept the graph visible behind it.

## Design Rationale
- `Cognition & perception`: the refreshed hierarchy makes the first read obvious within two seconds, then stages secondary detail through selection and scroll.
- `Information Scent`: lower slabs now answer named product questions instead of expanding into abstract concept panels.
- `Trust Signals`: accessible/restricted scope, retention, and omitted lineage remain visible rather than implied.
- `WCAG POUR`: the mockup now calls out semantic fallback and keyboard parity as first-class surface requirements.

## Acceptance Criteria Met
- The handoff now shows a clear desktop inspector state and a clear mobile bottom-sheet state.
- The first frame reads as a ConnectAI product surface, not a detached concept render.
- The lower sections expose concrete product information instead of decorative expansion.
- Restricted knowledge remains count-visible and policy-legible in the visual story.

## Residual Risks
- This remains a mockup artifact; live implementation still needs QA verification at desktop and mobile viewports.
- Value scoring and purge-preview depth still depend on backend contract decisions already called out in the spec pack.

## Next Owner
- CTO + implementation coder for frontend execution against the updated mockup and existing spec package.
- QA after implementation for desktop/mobile state verification and accessibility parity checks.

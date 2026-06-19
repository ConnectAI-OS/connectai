# selfhost-console-redesign

Re-skin the existing self-host operator console (`apps/selfhost-console`) to the refined Claude Design mockup, preserving all current behavior and wiring, and add a light/dark theme toggle.

This is a **design-fidelity redesign of an already-shipping, fully-wired app**, not a greenfield build. Every screen and every backing endpoint already exists.

## Files

- `DESIGN.md` — the spec: context, locked scope decisions, non-goals, baseline inventory, token reconciliation, screen-by-screen requirements, acceptance criteria, risks.
- `EXECUTION_PLAN.md` — staged plan for `/specToProvenPR`: 9 stages (tokens, shell+theme, wizard, login, health+connections, ask+agents re-skin, MCP one-click install backend, Agents true-one-click UI, license+settings) plus a final acceptance sweep. One PR per stage, each proven in-app and reviewed to zero findings.
- `reference/Self-Host Setup.dc.html` — the committed mockup, the design-verify baseline (Claude Design project `dd356302-5d03-444b-b2ea-b7e5eb2b464d`).

## Locked scope decisions (founder, 2026-06-19)

1. Boot / terminal "Step 0" screen: OUT (the real terminal is the operator's shell).
2. Light/dark theme toggle: IN.
3. Fidelity rule: visual re-skin, keep behavior (real provider set + existing API wiring win over mockup divergence).
4. Agents true one-click install: IN, first-class (founder decision). OAuth (no secret in link) is the default credential, leveraging the existing MCP OAuth server; PAT is the headless fallback. This is the one founder-approved backend exception to the otherwise-frontend redesign.

## How to run

`/specToProvenPR` with this directory as the approved spec. Start at Stage 1 (token reconciliation). Stages 3, 4, 5, 6, 9 depend only on Stage 2. Stage 7 (one-click backend) is independent and can run early; Stage 8 (Agents true one-click UI) depends on Stages 6 and 7. See the dependency graph in `EXECUTION_PLAN.md`.

## Related (read, do not duplicate)

- `planning/specs/oss-selfhost-console/` — the console's original product/engineering spec.
- `planning/specs/ui-redesign-handoff/` — the apps/web redesign precedent.

# Company Brain Visualizer

Planning packet for the internal `Company Brain Visualizer` and user-facing `Brain` -> `Value Map` surface. This folder is the assembled source of truth for the frontend/product planning PR.

## Read in this order

| Doc | What it covers |
|---|---|
| `README.md` | Packet index, final decisions, and review order. |
| `EPIC.md` | Problem, audience, jobs-to-be-done, principles, and MVP scope. |
| `plan.md` | Consolidated execution summary with the merged frontend, backend, QA, and UX decisions. |
| `UX_SPEC.md` | Information architecture, flows, state rules, privacy/trust affordances, and copy direction. |
| `VISUAL_HANDOFF.md` | Visual system, layout anatomy, encoding rules, and shell parity notes. |
| `MOCKUPS.md` | Inspectable mockup asset and what it now proves. |
| `API_CONTRACT.md` | Locked MVP backend contract for `GET /brain/value-map`. |
| `IMPLEMENTATION_PLAN.md` | Stage-by-stage implementation guidance and verification gates. |
| `PR_BREAKDOWN.md` | Bounded PR slices with proof requirements. |
| `TESTING_AND_VERIFICATION_PLAN.md` | Fixture matrix, browser proof, privacy gates, and signoff matrix. |

## Issue Inputs

- Supersedes: [CON-449](/CON/issues/CON-449), [CON-451](/CON/issues/CON-451), and `planning/specs/company-brain-value-map/`.
- Engineering child issues folded in: [CON-455](/CON/issues/CON-455), [CON-457](/CON/issues/CON-457), [CON-459](/CON/issues/CON-459).

## Decisions Of Record

- In-product label stays `Value Map` inside `Brain`; `Company Brain Visualizer` is the internal planning name.
- Live data is endpoint-backed from the start: `GET /brain/value-map` is the locked MVP contract.
- The surface ships as a route-isolated feature, not as a `QueryWorkbench` extension.
- SaaS and self-host share the same graph contract, selectors, fixtures, and visual grammar even if shell entry points differ.
- Semantic fallback, reduced-motion posture, and privacy-safe redaction are MVP requirements, not follow-up polish.

## Packet Assembly Notes

- UX refresh source: `planning/CON-451-company-brain-visualizer-refresh-2026-06-18.md`
- Backend/API source: `planning/CON-455-brain-value-map-backend-2026-06-18.md`
- Historical predecessor: `planning/specs/company-brain-value-map/`
- ConnectAI MCP grounding was not available in this workspace heartbeat, so this packet is grounded in the checked-in issue artifacts and packet sources.

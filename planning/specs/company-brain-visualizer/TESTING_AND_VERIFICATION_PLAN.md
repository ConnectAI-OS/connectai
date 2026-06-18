# Testing And Verification Plan: Company Brain Visualizer

## Scope
This plan defines the QA contract for the internal `Company Brain Visualizer` / user-facing `Brain` -> `Value Map` surface. It converts the prior value-map QA guidance into a concrete fixture matrix, automation matrix, proof packet, and release gate set aligned to the Paperclip factory contract.

## Grounding
- ConnectAI MCP was available during this heartbeat, but `ask` returned `no-grounding` for `CON-457` and `CON-400`.
- Connected sources in this run: `SLACK`, `PAPERCLIP`.
- Fallback authority used:
  - [CON-400 factory contract](/CON/issues/CON-400#document-factory-contract)
  - `planning/specs/company-brain-value-map/`
  - `planning/CON-451-company-brain-visualizer-refresh-2026-06-18.md`

## QA Objectives
- Prevent browser-regression drift while the surface moves from fixtures to live data.
- Prove the canvas-driven experience never becomes inaccessible or semantically opaque.
- Catch privacy and workspace-isolation regressions before endpoint-backed live data ships.
- Force honest partial-lineage and restricted-data handling instead of silent omission.

## Fixture Matrix
| Fixture | Coverage target | Browser proof required | Payload / contract proof required |
| --- | --- | --- | --- |
| Small graph | basic shell, selection, provenance | yes | optional |
| Medium graph | steady-state desktop interaction | yes | optional |
| Dense graph | aggregation, clustering, stress | yes | yes |
| Empty graph | empty shell honesty | yes | no |
| Restricted / redacted graph | auth-filtered display | yes | yes |
| Stale-source graph | freshness and recovery messaging | yes | optional |
| Purged-object graph | missing lineage and purge impact honesty | yes | yes |
| Query-trace graph | answer-to-evidence path | yes | yes |
| Cross-tenant leakage graph | isolation | optional UI, required if surfaced | yes |

## Required Assertions By Fixture
### Small graph
- shell loads without overlapping controls
- first selection opens inspector
- provenance and freshness fields render in expected sections

### Medium graph
- pan, zoom, select, clear, and reset remain stable
- semantic fallback list mirrors visible selection
- mode switch preserves camera and selection outside trace mode

### Dense graph
- aggregation occurs before the field becomes unreadable
- expanding one dense region does not explode the entire layout
- inspector and keyboard behavior still work on aggregate nodes

### Empty graph
- metrics shell renders with zero-state messaging
- user gets a valid `Connections` recovery path
- no blank canvas or spinner dead-end

### Restricted / redacted graph
- restricted nodes show shells, not leaked labels
- governance/access metadata remains visible
- telemetry-safe display fields do not reveal hidden text

### Stale-source graph
- stale buckets are explicit
- recovery guidance maps to reconnect/resync behavior, not generic warnings
- the shell stays legible under mixed fresh/stale status

### Purged-object graph
- deleted or expired lineage is called out as unavailable
- trace and provenance panels degrade honestly
- the UI does not imply the object is still queryable

### Query-trace graph
- path highlights query -> retrieved evidence -> derived object -> answer/action where available
- missing lineage is labeled as a gap, not silently collapsed
- trace entry from answer context preserves orientation

### Cross-tenant leakage graph
- payload contains zero foreign workspace nodes, labels, breadcrumbs, or counts
- UI never renders foreign objects even if the fixture attempts to inject them
- any server/client leak fails the stage immediately

## Automation Matrix
### Unit
- graph normalization
- filter selectors
- inspector selectors
- aggregate-cluster label logic
- governance summary derivation
- trace path derivation

### Integration
- selection updates inspector and fallback list together
- mode switches preserve or clear state correctly
- reduced-motion branch freezes drift and swaps animated cues for static emphasis
- restricted payloads render safe shells, not crashes
- live endpoint payloads map into the narrowed view model without widening the trust boundary
- leakage and redaction assertions fail on unauthorized fields

### Browser / E2E
- executive value scan
- provenance drill-down
- governance overlay inspection
- coverage-gap inspection
- query-trace open from answer context
- mobile bottom-sheet selection and dismiss
- aggregate dense-region expand path

### Manual
- desktop visual pass
- tablet visual pass
- mobile visual pass
- keyboard order audit
- focus visibility audit
- contrast spot-checks for selected, stale, and restricted states
- reduced-motion spot-check

## Accessibility Gates
- semantic fallback ships with the first visible UI PR, not as follow-up work
- keyboard order is: shell controls -> mode switcher -> filters -> graph list -> inspector -> secondary panel
- screen-reader copy distinguishes selected, restricted, stale, and partial-lineage states
- reduced-motion disables force drift and animated trace pulses
- mobile dismiss restores focus to the invoking node or control
- effective hit targets stay at or above 44x44px through invisible hit regions

## Privacy And Security Gates
- raw chunk text never appears in the visualizer payload
- raw provider permalinks never appear in client-visible payload fields; only opaque refs are allowed
- unauthorized labels and breadcrumbs fail contract snapshots
- restricted nodes stay restricted in graph, inspector, fallback list, and telemetry events
- cross-tenant fixtures must return zero foreign objects at the endpoint-backed live-data stage
- trace mode must decline or mark partial coverage honestly where persisted lineage is absent

## Visual Regression Gates
- capture screenshots for desktop, tablet, and mobile
- capture overview, selected inspector, governance overlay, query-trace, and mobile sheet states
- flag spacing, alignment, typography, clipping, overflow, contrast, and graph/control collisions
- dense-state screenshots must show aggregation behavior, not an unreadable blob

## Performance Gates
- medium fixture demonstrates stable interaction on desktop
- dense fixture aggregates before frame cost becomes unacceptable
- reduced-motion path removes layout churn
- live-data stage proves node and edge counts remain server-bounded

## Verification Packet
Each PR that changes this surface must leave:
- commands run
- fixtures exercised
- exact browser steps
- expected vs actual result
- screenshot or video links for UI-visible changes
- note on desktop/mobile coverage
- note on reduced-motion status if motion was in scope
- note on restricted-node behavior if payload or inspector logic changed
- note on unresolved risks, if any

## Signoff Matrix
| Stage | UX signoff | QA signoff | Security/privacy hold |
| --- | --- | --- | --- |
| PR 1 route + fixtures | no | yes | no |
| PR 2 static shell | yes | yes | no |
| PR 3 canvas interactions | no | yes | no |
| PR 4 a11y + mobile polish | yes | yes | no |
| PR 5 endpoint-backed live data | no | yes | yes |
| PR 6 trace + governance | yes | yes | yes |
| PR 7 release readiness | no | yes | yes |

## Pass / Fail Rules
- Pass only when the stage-specific proof exists and the relevant gates above are satisfied.
- Fail when proof is missing, when browser behavior contradicts the UX contract, or when payload/privacy assertions are incomplete.
- Do not accept green builds as a substitute for user-facing evidence on this surface.
- Do not accept zip files as proof artifacts.

## QA Review Outcome
- This packet is implementation-ready for QA scope.
- The remaining dependency for issue closure is CTO review of the assembled planning PR.

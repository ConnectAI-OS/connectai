# CON-455 Brain Value Map Backend

Date: 2026-06-18
Owner: BackendEngineer
Issue: `CON-455`

## Success Condition
Ship the first backend/API slice for the Company Brain Visualizer: one workspace-scoped `GET /brain/value-map` payload with server-owned redaction, bounded node/edge counts, chat-trace anchoring by persisted `ChatMessage` id, and request-scoped observability.

## Grounding
- Paperclip control-plane fetch/update was unavailable in this heartbeat because `PAPERCLIP_API_URL` resolved to `http://thor.tailnet.ts.net:3100` and the host did not resolve from the workspace.
- ConnectAI MCP grounding could not be used from this runtime.
- Fallback authority used:
  - `planning/specs/company-brain-value-map/API_CONTRACT.md`
  - `planning/specs/company-brain-value-map/BACKEND_REVIEW.md`
  - `planning/CON-451-company-brain-visualizer-refresh-2026-06-18.md`

## What Changed
- Added `GET /brain/value-map` to the API read surface.
- Added a dedicated graph-assembly service at `apps/api/src/application/services/brain/build-value-map.ts`.
- Kept the route additive: existing `/brain/entities`, `/brain/entities/:id`, and `/brain/summaries` remain unchanged.
- Added OpenAPI schemas for:
  - query params (`mode`, `seed`, caps, filters, optional trace anchor)
  - graph nodes, edges, clusters, metrics, and overlays
- Added request-scoped observability logging for the new route:
  - requested caps
  - final node/edge counts
  - aggregation flag
  - trace requested / matched / unmatched counts

## Backend Contract Decisions
- `includeTraceForChatMessageId` is the MVP trace anchor, not a generic answer id.
- Provenance is returned as opaque `breadcrumbRef` handles like `vmr:<kind>:<id>`, never raw provider permalinks.
- Non-approved durable rows render as shell labels:
  - `PROPOSED` -> `redacted`
  - `REJECTED` -> `restricted`
- Action nodes are exposed only as safe summaries (`Action success`, etc.), never from ledger body fields.
- Dedicate endpoint posture is locked: the visualizer backend uses `GET /brain/value-map` as canonical source in MVP; no client-side joins across `/brain/entities` et al. are allowed for live data.

## Backend Lenses Applied
- `Schema evolution`: additive route only; no schema migration required.
- `Observability before optimization`: emitted structured route logs before attempting deeper graph tuning.
- `N+1 and query shape`: one bounded fan-in read per durable model, then in-memory graph assembly.
- `Cost awareness`: no new embeddings or model calls on the route path.

## Verification
- `npm run typecheck -w @connectai/api`
- `npm run test -w @connectai/api -- --run test/brain/value-map.integration.test.ts`

## Proof Covered
- workspace scoping: foreign workspace entity keys do not appear in the payload
- auth/redaction: raw email, raw permalink URL, and raw chunk text do not appear in the payload JSON
- restricted node behavior: restricted rows render shell labels and omit `breadcrumbRef`
- trace honesty: persisted assistant chat trace reports `found`, `partial`, and matched/unmatched citation counts correctly

## Remaining Risks
- The route is not yet wired into generated OpenAPI/client artifacts in this heartbeat; those files already had unrelated workspace changes and were left untouched to avoid stomping concurrent work.
- The trace overlay is intentionally best-effort and statement-matched; it does not claim full durable lineage beyond what persisted chat snapshots can prove today.
- Paperclip issue-thread status/comment still need to be updated once control-plane DNS is restored.
- Backend-facing docs in `planning/specs/company-brain-visualizer/` are now added/locked:
  - `API_CONTRACT.md` (new)
  - `IMPLEMENTATION_PLAN.md` backend path decision
  - `plan.md` backend decision log and resolved open-question cleanup

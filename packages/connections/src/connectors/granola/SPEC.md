# Connector Spec: Granola (BUILT)

Full spec: `planning/specs/connector-platform/GRANOLA_CONNECTOR.md`. This is the in-tree summary for the
shipped connector. No em dashes.

## Identity
- connectorId: `granola`, provider: `GRANOLA`, status: **BUILT**
- mechanism: `API` (Granola ships a sanctioned REST API at https://public-api.granola.ai/v1; browser is
  forbidden by the never-browser-if-sanctioned-API rule)
- read kind: `meeting.transcript` -> persistence `EpisodeKind.MEETING_TRANSCRIPT`, actions: none (read-only)

## What this connector PR contains
- `ReadQuery` arm `meeting.transcript` added to `packages/connectors-core/src/types.ts` (the human-gated
  contract edit; reviewed in this PR).
- `granola-connector.ts`: the `GranolaConnector` (DI, synthesize-and-discard, single `participantsHash`).
- `granola/transport.ts`: the live `GranolaClient` over the REST API (grn_ key bearer, honors the M3
  window, returns the created-at watermark as `nextCursor`).
- `granola/server.ts`: `buildGranolaConnector`, the vault-backed live factory (reads `cred_<id>`, wires
  the transport, registers under `granola`).
- `__tests__/granola-connector.test.ts`: the golden harness, offline, proves synthesize-and-discard.
- `ExternalProvider.GRANOLA` enum value + migration; `granola` ConnectorType seed.

## Auth (key-paste)
- session kind: `OAUTH_TOKEN` row holding the static `grn_` key; `capabilities().scopes = ['api_key']`.
- New secrets/scopes beyond standard: NO (a pasted key, no OAuth client, no new vault access pattern).
- Vault custody: the grn_ key lives in the vault under `cred_<id>`; the db holds only the reference.
- healthCheck pings `GET /v1/notes?limit=1`: 200 -> HEALTHY, 401/403 -> ACTION_REQUIRED.

## Provider provisioning (HUMAN, blocks ACTIVATION not merge)
- One-time platform app registration: **N/A** (no OAuth app; key-paste).
- Per-user onboarding: the user creates a `grn_` key in the Granola desktop app (Settings -> Connectors
  -> API keys) and pastes it into ConnectAI.
- Preconditions / gating: self-service key creation requires the **Business plan**; Enterprise needs
  admin approval (may route through a separate Enterprise API). Tier is not machine-detectable pre-key;
  the first healthCheck confirms the pasted key works.
- Provisioning status: **NOT_STARTED** (onboarding endpoint is the remaining open item below).

## Open items (not in this PR)
- A paste-key onboarding endpoint (apps/api) that creates the GRANOLA `ProviderAccount` + vault
  credential. This is product/route work that overlaps the MVP UI surface; flagged for follow-up. The
  live factory and dev path are ready for it.
- The documented backfill gap: the API returns only notes that already have a summary + transcript, so
  older un-summarized meetings are invisible. The coverage indicator must reflect this.

## Data limits / gotchas
- Summary+transcript-only backfill gap (above). Business-plan gating. Rate limits: burst 25/5s,
  sustained 5/s (300/min); the transport should honor 429 backoff (transport is best-effort today).

# Database Privacy Rules: ConnectAI (binding)

> **Status: BINDING. Posture = GOVERNED-RAW DEFAULT (founder decision, 2026-06-05); MCP egress UNGATED (founder decision, 2026-06-19, section 8).**
> This supersedes the prior DERIVED-DURABLE, RAW-EPHEMERAL posture (founder decision 2026-05-29). The reversal is the deliberate, separately-approved privacy-rule change that the prior posture (section 1) always scoped as the path to governed-raw. Rationale and architecture: `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`. With zero users this is a clean design choice, not a migration. The 2026-06-19 MCP egress ungating (section 8) is an egress-only change layered on top: storage stays governed-raw exactly as sections 1-7 describe.
> This is the authoritative privacy / data-handling rule for every durable ConnectAI table. It is referenced as binding by `planning/ERD.md` (sections 2, 4.5, 4.6, 4.7, 4.16), `planning/specs/company-brain-queryable-mvp/INGESTION.md`, and `planning/SELF_IMPROVING_COMPANY_PIVOT.md` section 5; those docs are now reconciled to governed-raw (the EpisodeRaw TTL-drop and "no durable raw" language in them is superseded by this rule). No em dashes (CLAUDE.md); use commas, colons, periods, or parentheses.

## 1. The posture

ConnectAI durably stores chunked raw provider content, per-workspace, encrypted at rest in a key-separated zone, so the recall layer (hybrid retrieval + the prism re-rank/graph algorithms) runs over the full substrate rather than a lossy derived distillation. Raw is no longer dropped after synthesis. The source systems remain the systems of record; ConnectAI also keeps a governed, durable copy of the chunked raw to provide maximum recall and linking.

Governed-raw means: durable raw is encrypted at rest, isolated to the owning workspace by RLS, retained on a configurable policy, never used as training data, and purgeable on owner request. The trust claim is "encrypted, workspace-isolated, never trained on, retention you control, one-tap purgeable," not "we never hold your raw."

## 2. ALLOWED durable (governed-raw)

The following MAY persist durably, subject to the controls in sections 5 and 7:

- **Chunked raw provider content.** `Chunk.rawText`: token-windowed raw bodies (message bodies, event/notes descriptions, document bodies, transcript text), stored in the encrypted-at-rest key-separated zone. This is the retrieval substrate.
- **Embeddings over raw.** Vectors computed over raw chunk text (stored plaintext for ANN, a documented inversion surface, see section 7).
- **Full-text search over raw.** Postgres FTS indexes over `Chunk.rawText` for lexical recall (exact invoice numbers, SKUs, error codes, names).
- **Derived / synthesized text.** `Chunk.derivedText` (optional async distillation), `BrainFact.statement`, `ProceduralRecord.statement`, `EntityRelation` / `EntityEdge` claims, `Summary.summaryText` (including CLUSTER consolidation rollups). The derived layer is now an enrichment over durable raw, not the sole durable knowledge.
- **Participant handles.** `Episode.participantsHash` and resolved entity keys, opaque handles for entity resolution.
- **Participant display label (carve-out, founder decision 2026-06-04).** A person's display name and/or email address may persist as a `label` on the participant edge / identity (`EpisodeParticipant.label`, and the `personKey` merge token for person-merge), in the encrypted, key-separated derived zone (SR-10 key separation). Rationale: person-centric answers ("who emails me most") are unusable with opaque handles alone, and live re-fetch of an opaque one-way hash is non-viable (see `IDENTITY_LABELS_FOLLOWUP.md`). Under governed-raw the label is a fortiori allowed (raw is durable anyway), but the discipline stays: a display label is a derived identity token, never proof that any OTHER forbidden value (a raw body in a non-`rawText` column, a per-message id) may leak. Tracked-but-deferred ("for now"): the named answer reaches the compose model in prod and traverses logs/response, which a privacy-sensitive GA must close (route named-answer compose to the local model, add log redaction).
- **Breadcrumbs.** `{ provider, externalId, permalink }` on every durable `Episode`, `Chunk`, `BrainFact`, `EntityRelation`, `EntityEdge`, `DerivedEntity`, `Summary`, and `ProceduralRecord`, so an agent can link back to the live original. Grounding now cites the durable chunk directly; the breadcrumb is for navigation and for the upstream-deleted case (section 6).
- **ACT-R / graph metadata.** Per-row `lastAccessedAt`, `accessCount`, and per-edge `weight`, `lastReinforcedAt`, `kind` for the recency re-rank and the reinforce/decay/prune link graph.

## 3. Retention and purge

- **Configurable per-workspace retention.** A documented default (proposed: indefinite-with-purge), a sweep job that honors `expiresAt`, and `purgedAt` tombstoning.
- **Hard purge (right-to-delete).** An endpoint that removes a workspace's raw chunks, vectors, derived rows, edges, and ledger references. Right-to-delete is a product feature, not best-effort.

## 4. Action ledger

`ActionLedgerEntry` records what was done and its outcome (append-only, per-row integrity hash, attributable approver). It references the relevant `Chunk` / breadcrumb rather than duplicating raw bodies into the append-only audit (keeps the integrity hash clean and avoids a second raw copy). Comms bodies live in the governed `Chunk` zone, not inline in the ledger (ERD.md section 4.16; engineering.md SR-9).

## 5. Secrets and key separation

- **No secrets in the database.** Credential and session plaintext (OAuth tokens, browser `storageState`, session state) live only in the vault (Infisical) under the `cred_<id>` convention. DB rows hold only a vault key plus non-sensitive metadata, never plaintext, never in logs (ERD.md section 4.5; engineering.md SR-6).
- **Raw + derived zone encrypted at rest with key separation.** The governed-raw zone (raw chunks, embeddings, facts, policies, resolved entities, edges) concentrates the company's most sensitive intelligence. That zone and the vault are the two crown-jewel surfaces and require encryption at rest with key separation from other zones (engineering.md SR-10; ERD.md section 2). Column-level envelope-per-workspace encryption on `rawText` is a documented upgrade, deferred because the plaintext ANN vectors already bound what column encryption buys (section 7).

## 6. Grounding

Grounding now cites the durable chunk directly: the raw content is held, so an answer does not depend on the source still existing upstream. The breadcrumb re-fetch remains a best-effort navigation aid. When an upstream source is later deleted or changed, the durable chunk still grounds the answer; the breadcrumb surfaces a "source no longer available upstream" state rather than failing or fabricating (ERD.md section 2; engineering.md ADR-7).

## 7. Residual risks (documented, mitigated, not hand-waved)

- **Embedding-inversion.** Plaintext ANN vectors are a lossy reconstruction surface. Mitigation: the key-separated zone, RLS, access audit; column encryption on `rawText` does not remove this while vectors are plaintext, which is why it is an upgrade not a blocker.
- **Breach blast radius.** Now includes durable raw. Mitigation: encryption at rest, key separation, least-privilege, access audit on raw reads.
- **Cross-tenant isolation.** Every raw / vector / edge row is RLS-scoped to its workspace; the vector index is RLS-filtered (or per-tenant partitioned). No cross-tenant retrieval.
- **Insider access.** Access audit on raw reads, least-privilege.
- **Compliance.** DPA/subprocessor posture, lawful-basis story for processing third-party PII, GDPR Art 28/6 alignment. Pre-GA blocker.

## 8. MCP egress is ungated (posture change, founder decision 2026-06-19)

The read-only MCP tools always return the governed-raw chunk text (and per-source snippets) to the authenticated, workspace-scoped owner agent. This supersedes the prior egress-withholding posture: the per-workspace `Workspace.mcpRawEgress` toggle and the `MCP_RAW_EGRESS_PROD_ENABLED` prod gate (the old `resolveRawEgress` path, the `rawEgress=false` "raw text withheld" branch) are removed. The `mcpRawEgress` column is retained but dormant; the `McpAccessLog.rawEgress` egress-receipt column is retained and is now always true.

**This is an EGRESS change only. Storage stays governed-raw.** Sections 1-7 are unchanged: durable raw is still encrypted at rest in the key-separated zone, RLS-isolated per workspace, retention-controlled, never trained on, and one-tap purgeable. Nothing about how raw is stored, encrypted, retained, or purged changes here; only the decision to withhold raw at the MCP boundary is reversed.

**Rationale.** The MCP surface is the owner pointing their own agent (Claude, Codex, Cursor) at their own brain, RLS-scoped to their own workspace: the owner reading their own data. The query usability goal (best-effort-with-caveat, CLAUDE.md) and per-item citations both depend on the raw snippet being present at the point of use, so an agent can quote and cite the actual source line rather than a link alone. Withholding raw while still shipping plaintext ANN vectors (section 7, an acknowledged inversion surface) bought little real protection at a large usability cost. The residual risks in section 7 (breach blast radius, embedding-inversion, insider access) are unchanged by this decision, since durable raw and plaintext vectors already existed; the mitigations (encryption at rest, key separation, RLS, access audit on raw reads, the per-read `McpAccessLog` receipt) continue to apply and the receipt remains the egress audit trail.

**Scope note (lifted prod gate).** Removing `MCP_RAW_EGRESS_PROD_ENABLED` means production no longer holds raw egress behind the column-level-encryption milestone. That milestone (envelope-per-workspace encryption on `rawText`, section 5) remains a documented upgrade; this decision accepts raw egress to the owner's own agent ahead of it, consistent with raw already being durable and the vectors already being a plaintext inversion surface. (Handled like the governed-raw flip and the answer-posture changes: a deliberate, dated posture change, not a silent one.)

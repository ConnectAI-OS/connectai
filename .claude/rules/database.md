# Database Privacy Rules: ConnectAI (binding)

> **Status: BINDING. Posture = DERIVED-DURABLE, RAW-EPHEMERAL (founder decision, 2026-05-29).**
> This is the authoritative privacy / forbidden-fields rule for every durable ConnectAI table. It is referenced as binding by `planning/ERD.md` (sections 2, 4.5, 4.6, 4.7, 4.16), `planning/specs/company-brain-queryable-mvp/INGESTION.md`, and `planning/SELF_IMPROVING_COMPANY_PIVOT.md` section 5. It encodes the resolved Phase-0 privacy posture (engineering.md Q-4, SR-6, SR-9, SR-10; ERD.md section 2). No em dashes (CLAUDE.md); use commas, colons, periods, or parentheses.

## 1. The posture

ConnectAI durably stores only synthesized intelligence plus breadcrumbs. Raw provider bodies are transient during ingest (the TTL-bounded `EpisodeRaw` zone), then dropped, and re-fetched live when needed. The governed-raw alternative (a durable encrypted raw zone) is **not** adopted. Adopting governed-raw later is a deliberate, separately-approved privacy-rule change, not the current posture (pivot section 5, section 11; ERD.md section 2).

The source systems stay the systems of record. ConnectAI ingests-and-derives, keeps durable derived knowledge plus breadcrumbs, and re-fetches the original live when needed.

## 2. FORBIDDEN in any durable table

These shall never persist in any durable row, in any column, in any provider, ever:

- Raw provider message bodies.
- Subjects, snippets, and previews.
- Sender, participant, attendee, member, or speaker **display names** and **email addresses**, EXCEPT the scoped participant **display label** carve-out in section 3 (founder decision 2026-06-04): a person's display label may persist on the participant edge/identity. This carve-out is labels only; every other forbidden value below stays forbidden.
- Provider message ids (beyond the breadcrumb `externalId` for the episode unit itself; per-message provider ids are dropped).
- Raw event descriptions / notes bodies, raw document bodies, and verbatim transcript text.

These values **may** pass through the ephemeral `EpisodeRaw` zone transiently (object storage or in-process synthesize-and-discard, under a hard TTL lifecycle) and **nowhere durable**. `EpisodeRaw` is the ingestion buffer only: not durable, not a system of record, not queried by the loop after synthesis. Once synthesis completes the lifecycle policy deletes it (ERD.md section 4.7; INGESTION.md section 2 step 4).

## 3. ALLOWED durable

- **Derived / synthesized text only.** `Chunk.derivedText`, `BrainFact.statement`, `ProceduralRecord.statement`, `EntityRelation` claims, and `Summary.summaryText`. An extracted atomic statement or a summarized passage, never a verbatim raw provider body. Embeddings are vectors over derived text, never over raw bodies.
- **Stable hashed / opaque participant handles.** `Episode.participantsHash` (and the entity-resolution keys derived from it). Hashed or opaque handles for entity resolution.
- **Participant display label (carve-out, founder decision 2026-06-04).** A person's **display name and/or email address** may persist as a `label` on the participant edge / identity (`EpisodeParticipant.label`, and a merge-key when person-merge lands), in the encrypted, key-separated derived zone (SR-10 key separation). Rationale: person-centric answers ("who emails me most") are unusable with opaque handles alone, and live re-fetch resolution is non-viable (an opaque hash is one-way; see `IDENTITY_LABELS_FOLLOWUP.md`). Scope is strict: a DISPLAY LABEL only, never raw bodies, subjects, snippets, event/document bodies, transcripts, or per-message ids (those stay forbidden, section 2). Tracked-but-deferred ("for now"): the named answer reaches the compose model in prod and traverses logs/response, which a privacy-sensitive GA must close (route named-answer compose to the local model, add log redaction).
- **Breadcrumbs.** `{ provider, externalId, permalink }` on every durable `Episode`, `Chunk`, `BrainFact`, `EntityRelation`, `DerivedEntity`, `Summary`, and `ProceduralRecord`, so an agent can re-fetch the original live instead of ConnectAI storing it (ERD.md section 2; pivot section 2.2).

## 4. Action ledger redaction

`ActionLedgerEntry` records what was done and its outcome (append-only, per-row integrity hash, attributable approver). For customer-communication sends it stores a **redacted sentinel** in `bodySnapshot` / `inputSummary`, never the real body. Logging records action metadata and redacted references, never comms bodies (ERD.md section 4.16; engineering.md SR-9).

## 5. Secrets and key separation

- **No secrets in the database.** Credential and session plaintext (OAuth tokens, browser `storageState`, session state) live only in the vault (Infisical) under the `cred_<id>` convention. DB rows hold only a vault key plus non-sensitive metadata, never plaintext, never in logs (ERD.md section 4.5; engineering.md SR-6).
- **Derived zone encrypted at rest with key separation.** Because derived-durable concentrates the company's most sensitive intelligence (facts, policies, resolved entities, embeddings) into one zone, that zone and the vault are the two crown-jewel surfaces and require encryption at rest with key separation from other zones (engineering.md SR-10; ERD.md section 2).

## 6. Grounding degrades honestly

The breadcrumb re-fetch of the live original is a **best-effort** enrichment, not a precondition. The durable citation is the derived statement itself. When a re-fetch 404s, returns changed content, or is throttled, the answer surfaces a "derived; source no longer available" state (a dead breadcrumb) rather than silently failing or fabricating. ConnectAI never depends on the source still existing to keep an answer grounded (ERD.md section 2; engineering.md ADR-7).

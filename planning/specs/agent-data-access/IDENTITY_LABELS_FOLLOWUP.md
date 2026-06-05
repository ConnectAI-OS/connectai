# Identity Labels (store-at-ingest)

> Make person-centric answers usable ("who emails me most" -> "Jane Doe (jane@acme.com), 42").
> Founder decision 2026-06-04: RELAX the no-durable-names privacy guarantee for participant
> DISPLAY LABELS, so labels are stored once at ingest and rendered directly at query time. This
> supersedes the live-re-fetch design, which an adversarial review found non-viable (the opaque
> hash is a one-way function, so query-time resolution forces a full provider-directory scan for
> Slack, ~15-35s queries, silent re-hash mismatches, and the names leaked to the hosted compose
> model / logs / response body anyway, so the no-storage benefit was largely illusory).
>
> No em dashes (CLAUDE.md).

## 1. The decision and what it changes

The binding rule (`.claude/rules/database.md` section 2) forbids participant display names and
addresses in any durable table. That posture was set for RAW BODIES; person labels are a
different data class, and without them the brain cannot answer the most demo-critical question
("who contacts me most") with anything a human can read. We are making the deliberate,
separately-approved change the rule itself contemplates (section 1): a SCOPED relaxation.

**Amendment to database.md (the exact change):**
- ALLOWED durable, NEW: a participant DISPLAY LABEL (name and/or email address) on the
  per-person identity, in the encrypted, key-separated derived zone (same SR-10 key separation as
  facts/embeddings). This is the contact's human label, nothing more.
- STILL FORBIDDEN, UNCHANGED: raw provider message bodies, subjects/snippets/previews, raw event
  descriptions / transcripts / document bodies, per-message provider ids. The relaxation is
  labels only, not raw content.

This must be recorded as a founder decision in database.md (a dated section 2 carve-out) as part
of this work, so the posture stays the single source of truth.

## 2. The design (store the label at ingest, render it at query)

The connector already extracts raw participants during `read()` (From/To/Cc, organizer/attendees)
and today hashes-and-discards them. The only change: it ALSO carries a display label, which we
persist once.

1. **Connector (ingest):** `ParticipantRef` gains an optional `label?: string` (the display name,
   else the email, else null). `buildParticipantRefs` / `buildCalendarParticipantRefs` already
   parse the raw identifier; they set `label` from the same parse (the raw value is still consumed
   transiently and dropped; only the derived label persists).
2. **Storage:** persist the label on a deduplicated identity, not on every edge. Add a
   `ParticipantIdentity` row keyed by `(workspaceId, handle)` carrying `{ handle, label,
   provider, lastSeenAt }`, upserted at ingest (latest non-null label wins). `EpisodeParticipant`
   keeps only the opaque `participantHandle` (the edge stays lean; the label lives once per
   person). This is the encrypted key-separated zone the amendment names.
3. **Query (render):** the `who emails me most` ranking joins `q_participants` to the identity by
   handle and selects the label. The `structured_query` result carries the label so the citation
   reads "Jane Doe (jane@acme.com): 42" instead of "participantHandle = 53010bc6...: 42". No
   resolver service, no connector re-fetch, no live latency. The handle remains the stable join
   key and the fallback when a label is null.

This is connector-agnostic BY CONSTRUCTION: any connector that emits `{ handle, label }`
participant refs at ingest is labeled for free; the storage and the query path are generic and
never branch on provider.

## 3. Keying: handle now, entity later (the one correctness caveat)

Ranking groups by `participantHandle`, so one person with two addresses (work + personal) is two
handles = two rows = a split count. For the demo segment (solo founders / small teams, usually one
address per contact) this is fine and ships fast. The correct-at-person-level version groups by
the RESOLVED ENTITY (`participantEntityId`, and the M1 `DerivedEntity`/`entityKey` machinery that
already exists), merging a person's addresses, and labels the entity. That is a fast-follow once
entity-resolution quality is confirmed on real data; it reuses this same label storage (the label
moves from per-handle to per-entity). Ship handle-keyed for the aha moment; layer entity-keyed
merge after.

## 4. Coverage: which connectors light up

The storage + query are generic; a connector lights up when its ingest emits per-person
`ParticipantRef[]` WITH a label:
- **Gmail (demo target):** already emits per-person refs (`buildParticipantRefs`); add `label`. Done first, proves the path end to end on real prod Gmail.
- **Google Calendar:** already emits per-person refs (`buildCalendarParticipantRefs`); add `label`.
- **Slack / Granola / Notion:** today emit only the set-level hash, no per-person refs. They need per-person participant extraction at ingest FIRST (separate connector work), then a label drops in for free. Not required for the demo; tracked as the per-connector rollout.

## 5. The data is forward-only; re-sync to populate

Existing episodes were ingested without labels. Labels populate on NEW ingests. For the demo:
re-sync the connected Gmail (a fresh `read()` re-extracts participants and upserts identities) so
the existing mailbox gets labeled. A backfill job (re-derive labels for already-ingested episodes
from a single representative re-fetch) is possible but NOT needed for the demo and carries the
same re-fetch fragility we just rejected; prefer forward-only + re-sync.

## 6. Privacy items we are deliberately deferring (and must not forget)

Dropping the durable-name guarantee does NOT make these go away; the founder is deferring them
"for now," and they are real for production:
- **Names reach the hosted compose model in prod.** The composed answer now contains real
  third-party names and, in prod, dispatches to the hosted model (Vercel AI Gateway -> Anthropic),
  whose DPA / no-retention (engineering SR-8) is unresolved. Local demos use Ollama, so this does
  not bite the demo. Flag: before prod, either route named-answer compose through the local model
  or resolve SR-8.
- **Log / response leakage.** Fastify is `{ logger: true }` with no redact; the HTTP response and
  proxy/CDN logs carry the named answer. Add pino `redact` for `statement`/`label`/response body,
  and keep the label out of the citation `statement` field (label in the answer prose only) before
  prod. Not a demo blocker.
- **Third-party consent.** These are the names of people who contacted the owner, surfaced to the
  owner (who already sees them in their own inbox). Acceptable for the owner-facing surface;
  revisit if labels are ever shared beyond the owner.

## 7. What has to be built

1. Amend `.claude/rules/database.md` (the scoped labels carve-out, section 1).
2. `ParticipantRef.label?` on the connector contract; set it in `buildParticipantRefs` and
   `buildCalendarParticipantRefs` from the already-parsed raw identifier (raw still dropped).
3. `ParticipantIdentity` table `(workspaceId, handle) -> { label, provider, lastSeenAt }`,
   encrypted/key-separated zone; upsert at ingest (in the same transaction as the participant
   edges). Schema + migration + the prisma manual-views/RLS additions if it is queryable.
4. Expose the label to `structured_query`: a `q_participant_identities` view (or extend
   `q_participants`), add the label column to the compiler allowlist, and render it in the ranking
   citation statement (label-first, handle fallback).
5. Wire Gmail labels end to end; re-sync; prove on real prod Gmail.
6. Tests: identity upsert (latest-label-wins, null handling), the query render (label-first,
   handle fallback when null), and a privacy test asserting raw bodies/subjects are STILL never
   durable (the relaxation is labels only).

## 8. Verification / proof

Prove on real prod Gmail (the original context): re-sync, ask "who emails me most", observe real
names + counts render in the UI, cross-check the top contact + count against an independent query.
Capture before (handles) and after (names). A wrong name or count is a finding, not hidden.

## 9. Non-goals

- Cross-provider person merge (the same human across Gmail + Slack + Calendar) stays entity
  resolution, deferred. Labels here are per-handle (or per-entity within a provider).
- Raw content storage. The amendment is labels only; bodies/subjects/transcripts stay forbidden.
- The deferred prod privacy items in section 6 (hosted-model exfiltration, log redaction) are
  tracked, not built here, per the founder's "for now."

# Identity Labels (store-at-ingest, one PR in two build phases)

> Make person-centric answers usable ("who emails me most" -> "Jane Doe (jane@acme.com): 42").
> Founder decision 2026-06-04: RELAX the no-durable-names guarantee for participant DISPLAY
> LABELS (store the label at ingest, render it at query). Ships as ONE follow-up PR (stacked on
> #104), built in two phases for ordering: Phase 1 is the demo aha (label on the edge, ranked by
> the stable handle); Phase 2 adds person-merge. Both land in the same PR, proven together.
>
> This design absorbs a hostile engineering review that killed the prior single-PR design. Key
> corrections baked in: the label lives on the EpisodeParticipant EDGE (not a separate joined
> table the structured_query compiler cannot join to); v1 ranks by the EXISTING stable email
> handle (name-based merge regresses counts and is deferred to Stage 2); the merge key, when it
> comes, is DENORMALIZED onto the edge so the ranking stays a single-view GROUP BY (the compiler
> cannot group by a right-side join column). No em dashes (CLAUDE.md).

## 0. Privacy amendment (applies to both stages)

The binding rule (`.claude/rules/database.md` section 2) forbids participant display names/addresses
in any durable table; that posture was set for RAW BODIES. We make the scoped, separately-approved
change the rule contemplates:
- **ALLOWED durable, NEW:** a participant DISPLAY LABEL (name and/or email) on the per-person
  identity, in the encrypted key-separated derived zone.
- **STILL FORBIDDEN, UNCHANGED:** raw bodies, subjects/snippets, event descriptions/transcripts,
  document bodies, per-message provider ids. Labels only, not raw content.
Record this as a dated carve-out in database.md as part of Stage 1.

Deferred-but-tracked (founder accepted "for now", not blockers): the named answer reaches the
hosted compose model in prod (local demo uses Ollama, so clean); Fastify `{logger:true}` + the HTTP
response carry the name (add pino redact + keep label out of the citation `statement` before a
privacy-sensitive GA). See the prior review; not built here.

---

## PHASE 1: label on the edge, ranked by the stable handle

The demo aha, correct and minimal. ~4 net-new artifacts, no new table, no new view/join/RLS, no
compiler surgery.

### 1.1 Capture the label at ingest (the one real piece of work)

The raw display name IS present at the builder seam (Gmail `transientFrom/To/Cc` carry the verbatim
`Name <addr>` header; calendar attendee objects carry `displayName`) but is currently DISCARDED:
the existing `hashParticipant` -> `normalizeParticipantIdentifier` path reduces `Name <addr>` to the
lowercased email and drops the name. So this is net-new extraction, NOT free:
- `ParticipantRef` gains `label?: string` (`packages/connectors-core/src/types.ts`).
- The shared `upsertByPrecedence` kernel (`connector-helpers.ts`) takes the raw string today and only
  hashes it; extend it to ALSO parse a display label (the name token if present, else the email)
  and carry it onto the ref. The raw value is still consumed transiently and dropped; only the
  derived label persists.
- `buildParticipantRefs` (Gmail) and `buildCalendarParticipantRefs` (Calendar) pass the label
  through. For Calendar, stop `personIdentifier` collapsing to email-only when a `displayName` is
  present (capture both: email is the handle input, displayName is the label).

### 1.2 Persist the label on the edge

Add `label TEXT NULL` to `EpisodeParticipant` (`schema.prisma` + migration). The sink
`persistParticipants` (`brain-sinks.ts`) writes it alongside the existing fixed column set, in the
SAME existing delete-then-insert (idempotent on re-sync, no new transaction shape, no hot-row
upsert, no array). The edge already carries one row per (person, episode); the label rides along.

### 1.3 Render the label in the ranking

- Add `label` to the `q_participants` view SELECT (`manual-views.sql`) and to `COLUMNS.participants`
  in the compiler (`compile-structured-query.ts`). One line each. The RLS/maintenance-contract lists
  already include `q_participants`; no new relation.
- The ranking still groups by `participantHandle` (the EXISTING email-stable key; correct, no
  regression) and selects a representative `label` per handle (e.g. `max(label)`; a handle maps to
  one email, so its labels agree modulo name-form, and any non-null is fine for display).
- The router/`renderGroupedRow` renders the label-first citation: "Jane Doe (jane@acme.com): 42",
  handle as fallback when label is null. The cited id is unchanged; the faithfulness gate holds.

### 1.4 Multi-address people show as separate rows (honest, correct)

A person using two addresses appears as two handles = two rows ("Jane Doe: 31" + a bare-address row
when that address had no name). This is correct counting; merging them is Stage 2. This is vastly
better than today's opaque hash and is not wrong, only un-merged.

### 1.5 Demo-quality caveat (decide for Stage 1): bulk-sender noise

"Who emails me most" counts every non-owner ORIGINATOR, so a real founder inbox's top is dominated
by automated senders (GitHub/Linear/Stripe/Calendar/LinkedIn notifications), not human contacts. If
the demo wants HUMAN contacts, add a light suppression of bulk/no-reply senders (no-reply local-part,
`Precedence: bulk` / `List-Unsubscribe` when available, known-notification domains). RECOMMENDED for
Stage 1 because it is load-bearing for the aha; flagged as a scoped decision, not silently included.

### 1.6 Forward-only + re-sync

Labels populate on new ingests. For the demo, re-sync the connected Gmail (a fresh `read()`
re-extracts participants; the idempotent edge re-write now carries labels). Forward-only; no fragile
backfill. NOTE: a full re-sync re-runs the derive pipeline (facts/summaries), which has its own
non-idempotent fact-key churn (pre-existing); prefer a label-only re-touch if cheap, else accept the
re-derive on the demo mailbox.

### 1.7 Stage 1 build list
1. database.md carve-out (section 0).
2. `ParticipantRef.label?`; label extraction in `upsertByPrecedence` + both builders (+ the calendar
   email/displayName de-collapse).
3. `EpisodeParticipant.label` column + migration; persist in `persistParticipants`.
4. `label` in `q_participants` + `COLUMNS.participants`; label-first render in the ranking.
5. (Recommended) bulk-sender suppression for the ranking.
6. Tests: label extraction (named, bare-address->null, quoted-comma, encoded-word), persistence,
   label-first render with handle fallback, and a privacy test that raw bodies/subjects are STILL
   never durable.

### 1.8 Stage 1 proof
Re-sync real prod Gmail, ask "who emails me most", observe real names + counts in the UI,
cross-check the top contact + count against an independent query. A wrong name/count is a finding.

---

## PHASE 2 (same PR): person-merge

Merge a person's multiple addresses into one ranked row. This is a real build (the hostile panel
proved it is neither trivial nor free), stacked as its own proven PR.

### 2.1 The two hard constraints the panel established

1. **Compiler:** the ranking cannot group by a right-side join column, and there is no
   participants->identity join. So the merge key MUST be DENORMALIZED onto `EpisodeParticipant`
   (e.g. `personKey` or the existing-but-unpopulated `participantEntityId`), letting the ranking
   stay a single-view GROUP BY on `q_participants.<mergeKey>` (add the column to `COLUMNS`, exactly
   like `label` in Stage 1). NO new join, NO compiler surgery, NO separate joined identity table.
2. **Correctness:** the merge key must NOT be naive `normalize(displayName)`. The panel showed it
   over-merges (every "GitHub"/"noreply"/"Support", and two distinct "John Smith"s, collapse into one
   fabricated super-contact) and under-merges (one person's name-form variation and bare-address
   occurrences split). A defensible strategy is required.

### 2.2 The merge strategy (defensible, address-anchored)

Reuse/extend the M1 entity machinery toward PER-PERSON identity (today `deriveEntityKey` is
SET-level over `participantsHash`, and `participantEntityId` is never populated, so this is real
work). The merge key is anchored on the ADDRESS, with the name as a secondary signal, never the
name alone:
- Same email address -> same person (always; this is the stable handle, already correct).
- Two addresses merge only with a corroborating signal (identical normalized name AND not a
  bulk/role address; optionally a shared external thread). Conservative: when in doubt, do NOT merge
  (under-merge is a smaller error than a fabricated super-contact).
- Bulk/role senders (no-reply, notifications, support, mailing lists) are NEVER merge targets and
  are excluded or bucketed as non-persons.
The label for a merged person is chosen deterministically (most-recent non-null by event time, not
"whichever upsert committed last").

### 2.3 Storage + population (FORWARD-ONLY, no backfill)
- Populate the denormalized merge key (`personKey` + `isBulk`) on `EpisodeParticipant` at ingest,
  from the SAME raw identifier the label is derived from (`deriveMergeKey`). New ingests carry a real
  `personKey` ("name:..." or "handle:...") and participate in merge.
- NO BACKFILL of legacy edges. A backfill would have to recompute the key from the STORED LABEL alone
  (the raw identifier is gone, raw-ephemeral), which mis-keys named BULK senders: a "GitHub"
  notification whose stored label is just "GitHub" looks like a clean human name and would backfill as
  a merged human contact (the exact fabricated super-contact case 2.1 forbids). So legacy rows are
  NOT retro-keyed.
- Legacy edges (`personKey IS NULL`) DEGRADE GRACEFULLY AT THE VIEW instead: `q_participants` exposes
  `COALESCE("personKey", 'handle:' || "participantHandle") AS "personKey"`, so a NULL-key legacy row
  ranks under its OWN per-handle bucket. It never collapses into one shared NULL bucket and never
  falsely merges; it simply stays un-merged (the safe Phase-1 behavior) until re-ingested. This is the
  forward-only degrade: correctness for new data, honest non-merge for old data, no fragile backfill.
- If a deduplicated person row is wanted for the label, it is OPTIONAL and must not reintroduce the
  joined-table grouping the compiler cannot do; the ranking groups on the edge's denormalized key.

### 2.4 Stage 2 build list
1. Per-person merge-key derivation (address-anchored, bulk-excluded) + the entity linkage.
2. Denormalize the merge key onto `EpisodeParticipant` (column + migration + ingest population).
   NO backfill of existing edges: legacy rows (`personKey IS NULL`) degrade to a per-handle bucket
   AT THE VIEW (`COALESCE("personKey", 'handle:' || "participantHandle")` in `q_participants`), so
   they stay un-merged and never falsely merge. Forward-only; new ingests carry the key.
3. `mergeKey` in `q_participants` + `COLUMNS`; switch the ranking group-by from `participantHandle`
   to the merge key; render the merged label.
4. Tests for the panel's exact cases: name-form variation does NOT split; named-vs-bare merges;
   two distinct same-name humans do NOT merge; bulk senders never form a super-contact; counts sum
   correctly per merged person (no Cc double-count across a person's two addresses on one episode).

### 2.5 Stage 2 proof
On real prod Gmail, a contact who uses two addresses shows as ONE row with summed count and a
single name; a same-name pair of distinct people stays separate; the top is human contacts, not
robots. Capture before (Stage 1, split rows) vs after (merged).

---

## Non-goals
- Cross-PROVIDER person merge (same human across Gmail + Slack + Calendar) stays deferred entity
  resolution; both stages are within-provider.
- Raw content storage (the amendment is labels only).
- Slack/Granola/Notion person-centric answers: those connectors emit only a set-level hash today
  (no per-person edges), so they need per-person participant extraction at ingest FIRST; out of
  scope for these two stages (Gmail + Calendar only).

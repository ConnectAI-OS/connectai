# Identity Labels: verification plan (written BEFORE implementing)

> The concrete observable proof for each phase, decided before code so it shapes the seams.
> Local proof is deterministic via a label-enriched seed (the synthetic e2e seed cannot come
> from real Gmail, but it CAN carry real-looking labels + a multi-address person, which proves
> storage + render + merge exactly). The real-Gmail extraction end-to-end is the user's prod
> validation; the EXTRACTION LOGIC itself is proven by unit tests on real header strings.
> No em dashes (CLAUDE.md).

## Phase 1: label on the edge

### Observable signals
1. **Extraction (unit, deterministic):** `extractParticipantLabel("Jane Doe <jane@acme.com>") === "Jane Doe"`;
   `extractParticipantLabel("jane@acme.com") === "jane@acme.com"` (a bare address has no display-name
   slot, so the email IS the label: it renders as the label, e.g. the person-c seed and the integration
   test, NOT a handle fallback); `extractParticipantLabel('"Doe, Jane" <jane@acme.com>') === "Doe, Jane"`
   (quoted comma preserved); an RFC-2047 encoded-word name decodes or is dropped, never rendered as
   `=?UTF-8?...`.
2. **Persistence (DB cross-check):** after ingest/seed, `SELECT label FROM "EpisodeParticipant"
   WHERE participantHandle = <H>` returns the expected display name, and a privacy check confirms
   NO raw body/subject is anywhere durable (the label is the only new durable string).
3. **Render (in the running app, the headline proof):** in the real Brain -> Query UI, ask
   "who emails me most". The answer reads e.g. **"Jane Doe (jane@acme.com) sent 6 [sq_row_0]"**,
   NOT "participantHandle = 53010bc6...". A handle whose label is null still renders (handle
   fallback), not blank. Screenshot it.
4. **Independent cross-check:** the rendered count per person == an independent
   `SELECT count(*) ... GROUP BY participantHandle` on the base table; the rendered label ==
   the stored label. Numbers and names must match, not approximately.

### Expected exact answer (seeded)
Seed (extend `e2e-seed-structured-query.ts`): handle A label "Jane Doe" (jane@acme.com) on 6
ORIGINATOR episodes, B label "Bob Smith" on 4, C a bare-email label "carla@vendor.example" on 2
(the email IS the label: a bare address has no display-name slot, so it renders as the email, not a
handle). "Who emails me most" -> "Jane Doe ... 6", "Bob Smith ... 4", then "carla@vendor.example ...
2". Top = Jane Doe, 6.

## Phase 2: person-merge

### Observable signals
1. **Merge-key derivation (unit, the panel's exact cases):**
   - same address, name-form variation ("Jane", "Jane Doe") -> ALREADY one handle (email-stable),
     one bucket. No split.
   - two DIFFERENT addresses, same normalized name, non-bulk -> SAME mergeKey (merge).
   - two DIFFERENT humans, same display name -> must NOT merge without a corroborating signal
     (conservative: stay separate).
   - bulk/role sender ("noreply@", "GitHub" notifications, list address) -> excluded from being a
     merge target / never forms a super-contact.
2. **Render (in the app):** a person seeded with TWO addresses (jane@work + jane@home), both
   "Jane Doe", counts 4 + 3, renders as **ONE row "Jane Doe ... 7"**, not two rows. A distinct
   same-name pair stays two rows. Screenshot before (Phase 1, two rows) vs after (Phase 2, merged).
3. **Independent cross-check:** the merged count (7) == an independent base-table count summed
   over the person's handles; the distinct-same-name pair's counts stay separate.
4. **No regression / no over-merge:** a seeded "GitHub" notification cluster (many distinct
   addresses, display name "GitHub") does NOT collapse into one 380-count super-contact at the top
   of "who emails me most" (it is suppressed or stays per-address). This is the panel's headline
   failure case; the proof must show it does NOT happen.

### Expected exact answer (seeded)
Seed adds: Jane Doe across jane@work (4) + jane@home (3) -> merged 7; a second "Jane Doe"
(jane.d@other, distinct) stays separate at its own count; a "GitHub" cluster of 5 distinct
notification addresses that does NOT merge into one row. "Who emails me most" top = merged Jane
Doe at 7; GitHub addresses suppressed or individually low-ranked, never a merged super-contact.

## What local proof does and does not cover

COVERS (deterministic, in the running app): the label column persists; the ranking renders
label-first with handle fallback; the merge groups a multi-address person into one summed row;
the over-merge failure case does not happen; counts match an independent query.

DOES NOT COVER (user-owned prod validation): that the connector extraction pulls the right name
from a REAL Gmail From header end to end (the extraction LOGIC is unit-proven on real header
strings; the live wiring is validated by re-syncing real prod Gmail and observing real names).

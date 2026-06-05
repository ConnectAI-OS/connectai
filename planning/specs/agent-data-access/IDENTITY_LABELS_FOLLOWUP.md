# Identity-Label Resolution (agent-data-access 1c' follow-up)

> Execution-ready design for the deferred second half of Stage 1c'. The cross-source
> JOINs half shipped in PR #102. This is the harder half: turning opaque participant
> handles into display names for ranking answers, WITHOUT ever storing a name.

## The problem

`structured_query` ranking ("who emails me most", "who do I meet with most") returns rows
keyed by `participantHandle` (an opaque sha256) or `participantEntityId` (an opaque resolved
entity). The durable store has **no display names by design** (binding privacy rule section 2:
names/addresses are never durable). So the answer today is "your top correspondent sent 42
emails" with an opaque handle, not a name.

## The mechanism (best-effort live re-fetch, privacy-compliant)

Per DESIGN.md section 2c + section 6 ("grounding degrades honestly"), a name is obtained by
RE-FETCHING the live source and is shown transiently, never persisted:

1. The ranking query returns the top-N handles (cap N small, e.g. 10) + counts.
2. For each handle, find a representative breadcrumb: `EpisodeParticipant` where
   `participantHandle = X` (workspace-scoped) -> `episodeId` -> `Episode.breadcrumb`
   (`{provider, externalId, permalink}`). Pick the most recent.
3. Re-fetch the live original via the connector (a NEW targeted method, see below): the one
   thread/event named by the breadcrumb, returning its raw participants (From/To/Cc/attendees).
4. Re-hash each live raw participant with `hashParticipant` and match the target handle.
   On a match, take that person's display name (or email local-part) as the LABEL.
5. Surface the label in the composed answer ("Jane Doe sent you 42 emails this year"),
   rendered transiently, NEVER written to any durable column.
6. Degrade honestly (section 6): if the re-fetch 404s / is throttled / the content changed so
   no handle matches, the label is "a contact (source no longer available)" (a dead
   breadcrumb). The count is still correct; only the name degrades.

## What has to be built

1. **A targeted single-unit participant fetch on the connector contract.** Today connectors
   expose `read(query)` over a window; there is no "fetch the participants of ONE episode by
   externalId". Add `fetchParticipants(breadcrumb): Promise<AppResult<RawParticipant[]>>` (or
   reuse the existing thread/event fetch internals: Gmail `fetchGmailConversation`, Calendar
   the event fetch) returning the TRANSIENT raw identifiers (consumed for matching, never
   returned past the resolver). This is the bulk of the work and the privacy-sensitive seam:
   the raw names exist only inside the resolver call.
2. **A label resolver service** (apps/api): `resolveHandleLabels(workspaceId, handles[], topN)`
   -> `Map<handle, { label: string; dead: boolean }>`. Per handle: breadcrumb lookup ->
   connector `fetchParticipants` -> re-hash + match -> label, with a per-handle timeout, bounded
   parallelism, and the dead-breadcrumb fallback. Best-effort: a failure yields the dead label,
   never an error.
3. **Wire it into the structured_query answer path.** When the result is a ranking grouped by
   `participantHandle` or `participantEntityId`, the tool body (or a router post-step) calls the
   resolver for the top-N and renders labels in the citation statements. Gate it: only for
   participant-keyed groupings, only top-N, only when a connector for the breadcrumb provider is
   connected + healthy.
4. **Privacy guard:** extend the durable-write assertion / add a resolver-specific test proving
   no raw name/address from the re-fetch reaches any durable column (it must live only in the
   composed, transient answer string). The label IS shown to the owner (their own contacts), which
   is allowed in the rendered answer, but never stored.

## Proof (specToProvenPR Stage 4)
Mock-provider or fixture: seed episodes for known people (Jane, Bob), run "who emails me most",
assert the answer carries the real names (resolved via the re-fetch path) with the correct
counts; then simulate a dead breadcrumb (404) and assert the label degrades to "a contact
(source no longer available)" with the count intact; assert no name is written to any durable
table (the privacy guard).

## Why this is its own focused PR
It touches the connector contract (a new fetch method on every connector that supports it), the
live re-fetch + matching, the compose rendering, and the privacy guard, with real best-effort /
degradation semantics. It is the single most privacy-sensitive feature in the spec and warrants
dedicated care rather than being appended to the joins PR.

## Scope notes
- Start with Gmail + Calendar (the connectors with participant data). Slack/Notion/etc. add their
  own `fetchParticipants` later.
- `participantEntityId`-keyed rankings can resolve via any episode the entity appears on.
- Cap top-N and total re-fetch budget; ranking beyond top-N stays handle-only.

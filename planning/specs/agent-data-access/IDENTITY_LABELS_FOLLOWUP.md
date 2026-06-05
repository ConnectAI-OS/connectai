# Identity-Label Resolution (connector-agnostic)

> Execution-ready design for turning opaque participant handles into human display
> labels for person-centric answers ("who emails me most", "who do I meet with most",
> "who messages me most on Slack"), across EVERY connector, WITHOUT ever storing a name.
>
> Supersedes the earlier Gmail-shaped draft. The activity graph and `structured_query`
> ranking are connector-agnostic (they rank over `EpisodeParticipant` edges regardless of
> source); label resolution MUST be connector-agnostic too, or it re-introduces the
> email-centric coupling the data layer deliberately avoided.
>
> No em dashes (CLAUDE.md). Privacy posture is BINDING and UNCHANGED: derived-durable,
> raw-ephemeral (.claude/rules/database.md section 2). This design adds NO durable names.

## 1. The problem

`structured_query` ranking returns rows keyed by `participantHandle` (an opaque sha256 from
`hashParticipant`) or `participantEntityId` (an opaque resolved entity). By binding rule
section 2 the durable store has NO display names or addresses, by design. So the answer today
is "the participant with handle 53010bc6... sent you 6 emails", which is technically correct
and operationally useless.

We want "Jane Doe sent you 6 emails" without persisting "Jane Doe" anywhere durable, and it
has to work for Gmail, Calendar, Slack, Granola, Notion, and every future connector, not one.

## 2. Why a single-connector approach does not generalize

The "participant -> label" step diverges by provider. There are two shapes:

| Shape | Connectors | Where the label lives |
|-------|-----------|------------------------|
| A: label is in the unit | Gmail, Google Calendar, Granola, Zoom | re-fetch the thread/event; the name is in the headers / attendee list |
| B: label needs a directory lookup | Slack, Notion, Jira, Stripe, Intercom, HubSpot | re-fetch yields an opaque id (U0123, a Notion user id, a customer id); a SECOND lookup resolves the name |

A resolver that hard-codes "re-fetch the thread, read From/To" (Shape A) breaks for half the
roadmap. The mechanism therefore cannot live in the resolver. It must live behind a uniform
contract that each connector implements its own way.

## 3. Design principles

1. **Privacy-preserving (unchanged posture).** Raw names/addresses are obtained live and held
   only transiently inside the connector call; they are rendered into the composed answer
   string and NEVER written to any durable column. This is the section 6 "grounding degrades
   honestly" path applied to identity (DESIGN.md section 2c, section 6).
2. **Connector-agnostic.** The orchestrator never branches on provider beyond a registry
   dispatch. Every provider-specific detail (how to re-fetch, how to hash, how to label) lives
   inside the connector behind one contract method.
3. **Graceful degradation is first-class.** A connector that has not implemented the capability,
   or a re-fetch that 404s / is throttled / changed, yields the dead-breadcrumb label
   ("a contact (source no longer available)"). The COUNT is always correct; only the NAME
   degrades. The feature ships connector-by-connector with nothing broken in between.

## 4. The contract capability (the connector-agnostic seam)

Add ONE optional method to the `Connector` interface (`packages/connectors-core/src/types.ts`,
alongside `capabilities/read/act/healthCheck`):

```ts
// Resolve opaque participant handles to TRANSIENT human labels. The connector owns every
// provider-specific detail: how it recovers raw identifiers (re-fetch a unit named by a
// breadcrumb, or scan its user directory), how it hashes them (the SAME hashParticipant input
// it used at ingest, so handles match), and how it extracts a display label. The raw
// identifiers/names exist ONLY inside this call; the returned labels are derived display text
// for the owner, never persisted (database.md section 2/6). Optional: a connector that does not
// implement it signals so, and the resolver degrades those handles to a dead-breadcrumb label.
resolveParticipantLabels?(
  input: {
    // The handles the caller wants labeled (already capped to top-N by the resolver).
    handles: readonly string[];
    // Representative breadcrumbs for those handles (most-recent unit each handle appeared in),
    // for connectors that resolve via a per-unit re-fetch (Shape A). Directory-scan connectors
    // (Shape B) may ignore these and enumerate their user directory instead.
    breadcrumbs: readonly { provider: string; externalId: string; permalink?: string }[];
  },
): Promise<AppResult<ParticipantLabel[]>>;

// label is a DISPLAY string only (name, or email local-part, or "@handle"); never returned past
// the resolver into any durable sink. `handle` matches the input handles via the connector's own
// hashParticipant, so the resolver does no provider-specific hashing.
interface ParticipantLabel { handle: string; label: string }
```

Notes:
- It is OPTIONAL on the interface. `capabilities()` should advertise whether a connector supports
  it (add a `resolvesParticipantLabels: boolean` to `CapabilityDescriptor`) so the resolver can
  skip a provider cheaply.
- The connector reuses the EXISTING `hashParticipant` (`connector-helpers.ts`) so a re-hash of a
  live raw identifier matches the durable handle. This is the load-bearing invariant: same hash
  input at ingest and at resolve time.

## 5. The two resolution strategies (connector picks; contract is the same)

- **Shape A, breadcrumb re-fetch.** Gmail/Calendar reuse their existing single-unit fetch
  (`fetchGmailConversation` in `gmail/thread.ts`; the calendar event fetch) to pull the unit named
  by a representative breadcrumb, extract its raw participants (From/To/Cc, organizer/attendees),
  `hashParticipant` each, and pair the matching handle with the header display name.
- **Shape B, directory scan.** Slack/Notion ignore the breadcrumbs and make ONE directory call
  (`users.list`, Notion users) to enumerate the workspace's users, `hashParticipant` each id, and
  return handle->label for every requested handle in a single pass (more efficient than N
  re-fetches, and resilient to deleted messages).

The contract method is identical; only the body differs. The resolver does not know or care which
strategy a connector uses.

## 6. The generic resolver service

`apps/api`: `resolveHandleLabels(workspaceId, handles[], opts) -> Map<handle, { label, dead }>`.
Provider-blind beyond registry dispatch:

1. Cap the requested handles to top-N (default 10; the answer only surfaces the top ranks).
2. For each handle, find a representative breadcrumb: `EpisodeParticipant where participantHandle
   = X` (workspace-scoped, owner-side excluded) -> most-recent `episodeId` -> `Episode.breadcrumb`.
   Group handles by `breadcrumb.provider`.
3. Map `breadcrumb.provider` (e.g. "GMAIL", "GOOGLE_CALENDAR", "SLACK") to a connector-id and
   resolve the workspace's connected, healthy Connector for it from the registry (reuse the
   existing provider->id mapping in `server-connectors.ts`; centralize it as a shared map). Skip a
   provider with no connected connector or no `resolvesParticipantLabels` capability: its handles
   degrade to dead.
4. Call each provider's connector ONCE with its `{ handles, breadcrumbs }`. Bounded parallelism
   across providers; a per-provider timeout. Any thrown/failed call -> those handles degrade to
   dead, never an error (best-effort).
5. Merge into `Map<handle, { label, dead }>`. Unresolved handles get
   `{ label: "a contact (source no longer available)", dead: true }`.

The resolver depends on: the connection layer (registry + vault creds to instantiate a workspace
Connector), the query prisma (the breadcrumb lookup), and nothing provider-specific.

## 7. Where it wires into the answer

A POST-EXECUTION step in the query router (`routeAndAnswer`, `apps/api/.../query/router.ts`), NOT
inside the `structured_query` tool body. Rationale: the resolver needs the connector registry +
vault (the connection layer), which the tool-bus tool body should not depend on; the router
already orchestrates in `apps/api` and owns the compose step.

Flow: when a `structured_query` result is a ranking grouped by `participantHandle` (or
`participantEntityId`), the router extracts the top-N handles from the `sq_row_*` citations, calls
`resolveHandleLabels`, and rewrites each citation statement to lead with the label, keeping the
handle as a parenthetical fallback and the count intact:

- before: `participants where role = ORIGINATOR, ..., grouped by participantHandle = 53010bc6...: count 6`
- after:  `Jane Doe (handle 53010bc6...) sent 6` or, when dead: `a contact (source no longer available, handle 53010bc6...) sent 6`

Gate it: only for participant-keyed groupings, only top-N, only when a connector for the
breadcrumb provider is connected + healthy. The cited id (`sq_row_0`) is unchanged, so the
faithfulness gate still holds.

## 8. Per-connector rollout (architecture general from day one)

The contract + resolver + degradation ship first and make EVERY connector's handles degrade
honestly. Implementations land incrementally without breaking anything:

1. Gmail (Shape A): reuse `fetchGmailConversation`. First, validates the whole path.
2. Google Calendar (Shape A): organizer/attendee extraction.
3. Slack (Shape B): `users.list` directory scan.
4. Notion / future Shape B connectors: directory lookup.
5. Connectors with no meaningful person identity (Stripe payments, etc.): no implementation;
   their handles degrade. That is correct, not a gap.

## 9. Privacy guarantees (and the guard)

- Raw names/addresses live ONLY inside the connector `resolveParticipantLabels` call and the
  transient `ParticipantLabel.label` it returns. They are rendered into the composed answer string
  (shown to the owner, about the owner's own contacts) and written to NO durable column.
- The action ledger / logs record the resolution as metadata only (counts, dead/alive), never the
  label text (database.md section 4).
- **Guard test (required):** a resolver-level test that runs the full path with a stub connector
  returning a known label and asserts (a) the label reaches the composed answer, and (b) no durable
  write (Episode/EpisodeParticipant/BrainFact/DerivedEntity/Chunk/Summary) contains the label
  string. Extend the existing durable-write/no-PII assertions.

## 10. What has to be built

1. `CapabilityDescriptor.resolvesParticipantLabels: boolean` + optional `resolveParticipantLabels`
   on `Connector` (`packages/connectors-core`), plus `ParticipantLabel`.
2. A shared `provider -> connector-id` map (centralize the inline mapping in `server-connectors.ts`).
3. `resolveHandleLabels` resolver service (`apps/api`), provider-blind, with breadcrumb lookup,
   registry/vault dispatch, bounded parallelism, per-provider timeout, dead-breadcrumb fallback.
4. Gmail `resolveParticipantLabels` (Shape A, reuse `fetchGmailConversation` + `hashParticipant`).
5. Router post-step: detect participant-keyed `structured_query` rankings, resolve top-N, rewrite
   citation statements label-first, keep the handle fallback + the cited id.
6. The privacy guard test (section 9) + unit tests for the resolver (dispatch, degradation,
   timeout, dead-breadcrumb) and the statement rewrite.

## 11. Verification / proof plan

The synthetic e2e seed CANNOT prove labels (its handles are hashed from `person-a/b/c` with fake
`mail.example` breadcrumbs; a re-fetch 404s -> dead). Proof is therefore: build + ship the PR, then
prove against REAL prod Gmail (the original context where this surfaced): connect Gmail, ingest,
ask "who emails me most", and observe real names render in the answer, with an independent check
that the same query degrades honestly when the connector is not healthy. Capture the before
(dead/handle) and after (named) states; a misroute or a wrong name is a finding, not hidden.

## 12. Non-goals / out of scope

- **Cross-provider identity merge** (the same human as a Gmail sender AND a Slack user AND a
  Calendar attendee under one person). That is ENTITY RESOLUTION (`participantEntityId` /
  `DerivedEntity`), a separate, harder, deferred piece. Labels here are per-handle, per-provider:
  "who emails me most" ranks Gmail handles and labels them from Gmail. Unifying a person across
  providers is future work and does not block this.
- **Durable name storage / caching.** Explicitly rejected (founder decision: live re-fetch, no
  storage). Every ranking query re-resolves the top-N live; the cost is bounded to N and accepted
  as the price of never persisting a name. If latency becomes a problem, a short-TTL cache is a
  separately-approved privacy-rule change, not this design.

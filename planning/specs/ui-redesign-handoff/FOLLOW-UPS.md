# UI Redesign: Follow-up Feature Catalog

> Captured after the handoff redesign landed (PR #81). Each item is tagged
> [FE] frontend-only, [BE] needs backend, or [FE+BE]. No em dashes (CLAUDE.md).

## A. Action-specific / dynamic UI (the headline)

Today there is ONE generic insight/proposal card. Per-action behavior is minimal:
a label derived from `actionType`, and email-only inline edit (`{subject, body}`).
The substrate for more exists: the backend exposes a typed `actionType` (a
registered tool name; `draft_and_send_email` + `create_or_update_calendar_event`
are wired to real execution), a structured `draftPayload`, and a per-type
`editableDraft`. **Hard constraint: UI/agent parity** (M9) - every UI mutation
must map to the same api/tool-bus path the agent uses; no UI-only capability.

### A1. Action / insight component registry [FE+BE]

The card adapts on TWO independent axes, not one. The current single generic card
collapses both into a text blob; A1 splits them.

**Axis 1 - the ACTION (the draft panel), keyed by `actionType`.** A deterministic
registry maps each registered tool to a renderer over its `draftPayload` /
`editableDraft`. Approve runs the tool; Edit POSTs the edited `editableDraft`
(this is the thin-client-over-the-tool contract; see Constraints).

| `actionType` | Draft-panel UI | Approve verb | `editableDraft` the BE must expose |
|---|---|---|---|
| `draft_and_send_email` | subject + body composer; recipient read-only (owner mailbox, server-resolved) | Approve & send | `{ subject, body }` (EXISTS) |
| `create_or_update_calendar_event` | event editor: title, start/end (date+time), description; CREATE vs UPDATE banner | Approve & schedule | `{ operation, title, startTime, endTime, description }` (returns `{}` today) |
| Slack message *(future)* | target channel/DM (read-only or derived) + message body | Approve & post | `{ channel, body }` |
| doc / Notion *(future)* | title + body, or a comment | Approve & save | `{ title, body }` |
| policy / learning update | before -> after diff of the procedural `statement`; uses `decidePolicy` not `decideProposal` | Confirm | `{ statement }` (via `decidePolicy` EDIT) |
| connection fix (stale source) | NO draft; a single Reconnect CTA to the OAuth authorize route | Reconnect | n/a |
| read-only insight (no proposal) | NO draft panel; observation only | Dismiss | n/a |

**Axis 2 - the SOURCE (the observe panel + evidence), keyed by the breadcrumb
`provider`.** "What was noticed, and from where." This is where transcripts and
calendar differ from email.

| Source (`breadcrumb.provider`) | Observe / evidence rendering |
|---|---|
| Gmail | derived observation + a `Gmail . thread` chip -> view source |
| Calendar | observation + `Calendar . event` chip, optional date/time pill |
| Granola (meeting transcript) | the DERIVED takeaway (e.g. "in Tuesday's standup you committed to ship X") + a `Granola . meeting` breadcrumb. NEVER raw transcript text. Not a transcript viewer; a derived takeaway with a best-effort "view in Granola" link |
| Slack | `Slack . #channel` chip |
| multi-source | several breadcrumb chips |

The axes compose freely: a calendar-derived insight that proposes a calendar
action shows a Calendar chip (observe) + an event editor (draft); a transcript
insight that proposes an email shows a Granola chip (observe) + an email composer
(draft).

**Constraints (both binding):**
- **Privacy** (`database.md`, derived-durable / raw-ephemeral): every panel renders
  derived statements + breadcrumbs only. No raw bodies, no raw transcript text, no
  addresses. The transcript renderer is the sharpest test.
- **UI/agent parity** (M9): each renderer is a thin client over the same tool-bus
  path the agent calls. Approve == `decideProposal(APPROVE)`; Edit ==
  `decideProposal(EDIT, editedPayload)` with the per-type `editableDraft`. No
  UI-only capability.

**FE shape:** `Record<actionType, ActionRenderer>` where
`ActionRenderer({ draftPayload, editableDraft, onApprove, onEdit, onReject })`.
Unknown `actionType` falls back to the current generic text renderer (graceful
degradation as new tools are added before their renderer ships).

**BE work:** expose a per-action `editableDraft` (the `editableDraftFrom` projection
in `proposals.controller.ts` only handles email today). Ideally publish a declared
input schema per registered tool so the FE can render fields generically and stay
in sync as tools are added. Keep the recipient/target server-resolved and
non-editable (no arbitrary-recipient send), and keep every exposed field DERIVED.
- **A2. Generative (model-emitted) UI [FE+BE, research].** The loop returns a UI
  spec/schema the FE renders, rather than a fixed registry. Much larger and
  riskier; must still respect agent parity + the privacy posture (derived text +
  breadcrumbs only). Flag as research, not near-term.

## B. Backend gaps (new fields / endpoints; cannot be made real from current data)

- **B1. Insight business pillar [BE].** `Insight` has `insightType` (free string)
  but no Sales/Ops/Finance/Marketing pillar. The badge is currently a FE keyword
  heuristic. Add a `pillar`/category to insights.
- **B2. Sensing + sync metrics [BE].** No scan/count metric exists. The topbar
  "N threads scanned" and the per-connection "1,204 threads" are not real
  (`Connections` exposes only `status` + `lastSyncedAt` + `freshness`). Add an
  episodes-ingested / threads-scanned count.
- **B3. Knowledge-bank taxonomy [BE].** `ProceduralRecord`/`Policies` has no
  category; the Voice / Policies / Playbooks split is a FE convention via a
  `procedureKey` prefix the seed sets. Add a first-class `category` to procedural
  records (or separate endpoints).
- **B4. Rich entity data in the brain list [BE].** `listBrainEntities` returns only
  the opaque `entityKey` + `kind`. The kit's descriptive entity text ("Acme Corp,
  enterprise pilot, decision by Q2, champion Dana") is not a list field. Either
  enrich the list or fold `getBrainEntity` facts into the knowledge bank.
- **B5. Revert an approved learning [BE].** No endpoint. `decidePolicy` only
  decides PROPOSED records (CONFIRM/EDIT/REJECT). The kit's per-item "revert"
  needs an undo/supersede endpoint over approved records.
- **B6. Suggested questions for Query [BE, optional].** No endpoint; the chips are
  a static sample (matches the kit). Optional: derive suggestions from the brain.

## C. Frontend wiring gaps (data already exists; cheap)

- **C1. Sidebar nav counts [FE].** `listInsights` / `listConnections` already return
  the counts; just render them on the nav items.
- **C2. Wire the knowledge-bank learning actions [FE].** The pending banner +
  per-item are display-only; `decidePolicy(CONFIRM/EDIT/REJECT)` exists. Wire the
  Review/approve (and Edit/Reject) of PROPOSED learning.
- (Confidence label is already real via `insight.confidence`; no work.)

## D. Redesign cleanup / reconciliation

- **D1. Retire the standalone Ask [FE].** `/ask` + `AskPage` + `AnswerView` are now
  duplicated by the Brain Query. Retire them and migrate `founder-loop.spec.ts` to
  the Brain Query (add a freshness-stamp testid in the Brain Query for parity).
- **D2. Finish the CSS prune [FE].** The old signal/ledger layout block (~lines
  840-1610 of `index.css`) is still dead; prune it carefully.
- **D3. Onboarding hardening [FE].** A hard reload / bookmark of `/onboarding` races
  the post-reload session restore and can bounce through `/login` to `/dashboard`.
  Decide the flow trigger (force post-signup vs show for unconnected workspaces),
  harden the race, and make it harness-capturable.
- **D4. ConnectionHealth component [FE].** No longer used by the rebuilt
  ConnectionsPage (kept for its unit test). Remove or re-integrate.

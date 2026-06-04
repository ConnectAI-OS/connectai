# A1 Backend: Per-action `editableDraft` schemas

> The backend half of A1 (FOLLOW-UPS.md). It unblocks the action UI: the FE
> renderer registry needs, per proposal, the derived editable field VALUES plus a
> declared description of WHICH fields are editable and HOW to render them, and
> the EDIT path must preserve every server-composed / PII field the owner is not
> allowed to touch. No em dashes (CLAUDE.md).

## 1. Problem

The action axis of A1 (the draft panel, keyed by `actionType`) renders a real
composer per action: subject + body for email, an event editor for calendar, and
so on. Today the backend only half-supports that:

- `editableDraftFrom` (`proposals.controller.ts:43`) is hardcoded to email and
  returns `{ subject, body }`. For `create_or_update_calendar_event` it returns
  `{}`, so the FE has nothing to render an event editor over.
- The EDIT merge in `decide.ts` (`isRecipientPinnedAction` /
  `mergeRecipientPinnedEdit`, lines 326-356) allowlists exactly `["subject",
  "body"]` and ONLY for email. A calendar EDIT stores `editedPayload` verbatim,
  and `resume.ts:132` acts on it directly, so `attendees`, `eventId`, and
  `location` from the server-composed draft are silently dropped on any calendar
  edit. This is both a correctness bug (lost attendees) and a latent privacy
  surface (the FE would have to round-trip attendee addresses to preserve them).
- The FE has no declared description of the editable surface, so InsightCard
  hardcodes "email == `{subject, body}`" and only enables Edit for email
  (`InsightCard.tsx:112`). Every new action needs an FE code change in lockstep.

The fields the backend already declares (`inputSchema` in `tool-bus`
`tools/actions.ts`) are the natural source of truth: `decide.ts:303` already
validates an edit against `z.object(meta.inputSchema)`. What is missing is a
declared, narrower **editable surface** (a subset of `inputSchema`) that is safe
to project to the owner, safe to render generically, and safe to use as the EDIT
merge allowlist.

## 2. Binding constraints

- **Privacy (`.claude/rules/database.md`).** Every value the backend projects
  into `editableDraft` is DERIVED text or scheduling scalars: email
  subject/body, calendar title/description/start/end/operation. No recipient
  addresses, no attendee addresses, no raw provider bodies. The PII fields
  (`to`, `cc`, `bcc`, `attendees`) stay in the server-composed `draftPayload`,
  are merged back on EDIT, and are redacted in the ledger (already true via each
  tool's `persistence.input`). The descriptor surfaced to the FE is static field
  metadata (key, label, control), never data.
- **UI/agent parity (M9).** The editable surface is a property of the ACTION
  (the tool), not of the UI. It lives next to the tool's `inputSchema` and
  `persistence` in the tool-bus so the same contract governs the agent path and
  the SPA path. Approve == `decideProposal(APPROVE)`; Edit ==
  `decideProposal(EDIT, editedPayload)`. No UI-only field becomes editable.

## 3. Design: one declared editable-field registry (source of truth)

Add an optional `editableDraft` descriptor to the tool `ToolView` in the tool-bus,
co-located with `inputSchema` / `persistence` (a domain property of the action,
like its redactors). It is the single source that drives all three consumers:
projection, the FE schema surface, and the EDIT merge allowlist.

### 3.1 Shape (tool-bus `registry.ts`)

```ts
/** How the SPA renders an editable field. Presentation hint only; no data. */
export type EditableControl = "text" | "textarea" | "datetime" | "enum";

export interface EditableFieldDescriptor {
  /** Must be a key of this tool's inputSchema (asserted at registration). */
  readonly key: string;
  /** FE label, e.g. "Subject", "Start". */
  readonly label: string;
  readonly control: EditableControl;
  /** Allowed values for control: "enum" (e.g. ["CREATE","UPDATE"]). */
  readonly enumOptions?: readonly string[];
  /** Long-form text (renders a multiline composer). Defaults false. */
  readonly multiline?: boolean;
}

export interface EditableDraftDescriptor {
  /** The ordered editable fields. Their union is the EDIT merge allowlist. */
  readonly fields: readonly EditableFieldDescriptor[];
}
```

Added to `ToolView`:

```ts
  /**
   * The owner-editable subset of this action's input, projected on PENDING and
   * used as the EDIT merge allowlist. A strict subset of inputSchema keys;
   * every other input field (recipients, attendees, ids) is server-composed and
   * preserved from the stored draftPayload on EDIT. Absent => no editable
   * surface (Approve-only); the FE renders a read-only derived summary.
   */
  readonly editableDraft?: EditableDraftDescriptor;
```

### 3.2 The two MVP-0 actions declare it

`draft_and_send_email`:

```ts
editableDraft: {
  fields: [
    { key: "subject", label: "Subject", control: "text" },
    { key: "body", label: "Message", control: "textarea", multiline: true },
  ],
},
```

`create_or_update_calendar_event`:

```ts
editableDraft: {
  fields: [
    { key: "operation", label: "Operation", control: "enum",
      enumOptions: ["CREATE", "UPDATE"] },
    { key: "title", label: "Title", control: "text" },
    { key: "startTime", label: "Start", control: "datetime" },
    { key: "endTime", label: "End", control: "datetime" },
    { key: "description", label: "Description", control: "textarea",
      multiline: true },
  ],
},
```

`attendees`, `location`, `eventId`, `inReplyToEpisodeId`, `to`/`cc`/`bcc` are
deliberately NOT editable: addresses are PII (privacy), `eventId` /
`inReplyToEpisodeId` are server-resolved identifiers, and `location` is omitted
from MVP-0 to keep the editable surface to the derived essentials. They all
survive an EDIT untouched (section 3.4).

### 3.3 Registration-time guards (tool-bus `validateRegistration`)

Fail-closed at registration so the editable surface can never drift from the
schema or leak a forbidden field:

1. **Subset guard.** Every `editableDraft.fields[].key` MUST be a key of
   `inputSchema`. A key with no schema entry throws
   `EditableFieldNotInSchemaError` (an edit to it could never validate, and the
   FE would render a phantom field).
2. **No-PII guard.** No editable key may be in a `NON_EDITABLE_FIELDS` denylist
   (`to`, `cc`, `bcc`, `attendees`, `recipients`). Throws
   `ForbiddenEditableFieldError`. This is the structural backstop for the
   recipient/attendee privacy invariant: it can no longer be defeated by a future
   tool mistakenly listing `to` as editable.
3. **Enum guard.** `control: "enum"` requires non-empty `enumOptions`.

These mirror the existing `assertSchemaShapeSafe` posture (structural, not
convention).

### 3.4 EDIT merge generalized (`decide.ts`)

Replace the email-only `isRecipientPinnedAction` / `mergeRecipientPinnedEdit`
with a general, descriptor-driven merge that applies to EVERY action with an
`editableDraft`:

```ts
// Start from the stored server-composed draftPayload (carries recipients,
// attendees, ids), then overlay ONLY the descriptor's editable keys the client
// supplied. Any client-supplied non-editable field (a foreign `to`, swapped
// attendees) is ignored: it is never read from editedPayload.
function mergeEditableFields(actionType, draftPayload, editedPayload): Record<string, unknown>
```

Flow change in `decideProposal`:

- For ANY action that declares `editableDraft` (not just email), on EDIT read the
  stored `draftPayload` and compute `pinnedEditedPayload =
  mergeEditableFields(...)`. Persist that as `editedPayload`. This now protects
  calendar `attendees` / `eventId` / `location` exactly as it protected email
  recipients.
- An action with NO `editableDraft` declared keeps today's behavior (editedPayload
  stored verbatim, validated against inputSchema). There are none in MVP-0; this
  is the graceful path for a future action that ships before its descriptor.
- `validateEditedPayload` is unchanged: it still validates the MERGED payload
  against the full `inputSchema` before the CAS, so the merged result is a
  complete, valid tool input.
- The `connector-act-port.ts` recipient re-pin (the fs-3 defense-in-depth second
  guard for email self-send) STAYS. Generalizing the merge does not remove the
  independent act-boundary guard.

This subsumes the fs-3 recipient-pinning behavior (email still cannot retarget
`to`) and extends the same guarantee to every action, from one declared list.

### 3.5 Projection (`proposals.controller.ts`)

Replace the hardcoded `editableDraftFrom` with a descriptor-driven projection:

```ts
function editableDraftFrom(actionType, draftPayload): Record<string, unknown> {
  const desc = getToolMetadata(actionType)?.editableDraft;
  if (!desc) return {};
  const p = (draftPayload ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of desc.fields) out[f.key] = p[f.key] ?? defaultFor(f);
  return out;
}
```

So calendar now returns `{ operation, title, startTime, endTime, description }`
from its `draftPayload`, and email is unchanged (`{ subject, body }`).

### 3.6 FE schema surface (the proposals list contract)

The FE renderer registry needs the descriptor to render generically and to
degrade for an unknown action. Surface it per proposal on `GET /proposals`.

Extend `ProposalItemSchema` (`openapi/registry.ts:853`) with a static field
describing the editable surface:

```ts
editableSchema: z
  .array(
    z.object({
      key: z.string(),
      label: z.string(),
      control: z.enum(["text", "textarea", "datetime", "enum"]),
      enumOptions: z.array(z.string()).optional(),
      multiline: z.boolean().optional(),
    }),
  )
  .nullable(), // null => no editable surface (Approve-only)
```

The controller fills it from `getToolMetadata(actionType)?.editableDraft?.fields
?? null`. `editableDraft` (the VALUES) and `editableSchema` (the SHAPE) travel
together: the FE renders one control per `editableSchema[i]` bound to
`editableDraft[key]`. An unknown action returns `editableSchema: null` and the FE
falls back to the generic derived-summary renderer (graceful degradation,
FOLLOW-UPS A1 "FE shape").

Why surface the schema rather than a fixed FE map: it keeps the FE in sync as
tools are added (a new action with a descriptor renders with zero FE change) and
keeps the contract aligned with agent parity (the same per-action surface the
tool declares).

## 4. Files to change

| File | Change |
|---|---|
| `packages/tool-bus/src/registry.ts` | Add `EditableControl`, `EditableFieldDescriptor`, `EditableDraftDescriptor`; add `editableDraft?` to `ToolView`; add the 3 registration guards + 2 error classes; export the types. |
| `packages/tool-bus/src/tools/actions.ts` | Add the `editableDraft` descriptor to both tools. |
| `apps/api/src/application/approval/decide.ts` | Replace `isRecipientPinnedAction` / `mergeRecipientPinnedEdit` with `mergeEditableFields` (descriptor-driven); apply on EDIT for any action with a descriptor. |
| `apps/api/src/controllers/proposals.controller.ts` | Descriptor-driven `editableDraftFrom`; add `editableSchema` to each list item. |
| `apps/api/src/openapi/registry.ts` | Add `editableSchema` to `ProposalItemSchema`. |
| `apps/web/src/services/generated/api-types.ts` + `api-client.ts` | Regenerate from the OpenAPI doc (existing codegen step). |

## 5. Tests

- **tool-bus registry:** registering a tool whose `editableDraft.key` is not in
  `inputSchema` throws; a `to`/`attendees` editable key throws; an `enum` field
  with no `enumOptions` throws; the two real tools register cleanly.
- **decide.ts merge:** a calendar EDIT that omits `attendees` preserves the
  draft's attendees in the persisted `editedPayload`; a calendar EDIT cannot
  inject a new `attendees` (the client value is ignored); an email EDIT still
  cannot retarget `to` (existing fs-3 assertions keep passing, now via the
  general path).
- **proposals.controller:** calendar list item returns a populated
  `editableDraft` + a 5-field `editableSchema`; email returns `{ subject, body }`
  + a 2-field schema; an unknown action returns `{}` + `editableSchema: null`.
- **Live gate:** `founder-loop.spec.ts` stays green (email approve + edit path
  unchanged end to end).

## 6. Out of scope (tracked elsewhere)

- The FE renderer registry itself (A1 frontend; this spec only unblocks it).
- Slack / Notion / policy-diff action renderers (future actions; they declare an
  `editableDraft` when their tool lands).
- A2 generative UI (research).
- The SOURCE axis / observe panel + transcript privacy test: driven by
  `insight.observation` + breadcrumb, not the action draft; handled in the A1
  frontend, not here.

## 7. Decision taken

The editable-field registry lives in the **tool-bus** next to `inputSchema`, not
as a map in the API layer, so the EDIT validation, the EDIT merge allowlist, the
projection, and the FE schema surface all derive from one declared per-tool
source and cannot drift. This is the agent-parity-correct home: the editable
surface is a property of the action the agent and the SPA share.

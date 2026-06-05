/**
 * A1: the action / insight component registry.
 *
 * The insight card adapts on TWO independent axes (FOLLOW-UPS.md A1):
 *
 *  - the ACTION axis (the draft panel), keyed by `actionType`: a deterministic
 *    registry maps each registered tool to a renderer over its derived
 *    `editableDraft` values + the declared `editableSchema` (the per-field
 *    shape the backend publishes). Email gets a subject/body composer; calendar
 *    gets an event editor with a CREATE/UPDATE banner. An unknown action falls
 *    back to a schema-driven generic renderer, or (when no schema) the legacy
 *    single derived-summary block. This is the graceful-degradation path as new
 *    tools ship before their bespoke renderer.
 *
 *  - the SOURCE axis (the observe panel evidence), keyed by the breadcrumb
 *    `provider`: "what was noticed, and from where". Gmail thread, Calendar
 *    event, Granola meeting, Slack channel.
 *
 * BINDING CONSTRAINTS:
 *  - Privacy (database.md): every field rendered here is DERIVED (the reply
 *    subject/body ConnectAI drafted, the event title/description, scheduling
 *    scalars) or a breadcrumb label. NEVER a raw inbound body, transcript text,
 *    or an address. Recipients/attendees are not in `editableDraft` at all (the
 *    backend excludes them); they never reach this layer.
 *  - UI/agent parity (M9): editing only mutates the declared editable fields and
 *    POSTs them via decideProposal(EDIT); the card never invents a capability.
 *
 * No em dashes (CLAUDE.md).
 */

import { Icon, type IconName } from "@/components/icons";
import { providerLabel } from "@/hooks/useFreshness";
import type { Proposals } from "@/services/generated/api-types";

type Proposal = Proposals["proposals"][number];
type EditableField = NonNullable<Proposal["editableSchema"]>[number];
export type DraftValues = Record<string, unknown>;

/** Props every draft-panel body receives. The card owns the edit state. */
export interface DraftBodyProps {
  proposal: Proposal;
  /** The current (possibly edited) editableDraft values. */
  values: DraftValues;
  editing: boolean;
  onChange: (key: string, value: string) => void;
}

export interface ActionRenderer {
  /** Draft-panel header kicker, e.g. "I'd send this in your voice". */
  kicker: string;
  /** Approve button verb, e.g. "Approve and send". */
  approveVerb: string;
  /** The past-tense result word for the recorded state ("Sent", "Scheduled",
   *  "Done"). A structured field so the success copy is not reverse-engineered
   *  from the display verb. */
  resultVerb: string;
  /** The right-column draft body. */
  DraftBody: (props: DraftBodyProps) => React.ReactElement;
}

// ---------------------------------------------------------------------------
// Field controls (schema-driven). Read-only display when not editing; the right
// input when editing. Every value is derived text or a scheduling scalar.
// ---------------------------------------------------------------------------

function strVal(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  // Every editable field is a derived scalar per the backend contract; an object
  // here would be a contract violation, so render empty rather than the useless
  // "[object Object]".
  if (typeof value === "object") return "";
  return String(value);
}

function formatDateTime(value: string): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  return new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// Convert a parseable datetime to the value a <input type="datetime-local">
// expects ("YYYY-MM-DDTHH:mm", in local time). Returns "" when unparseable so the
// control degrades to empty rather than showing "Invalid Date".
function toLocalInput(value: string): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Convert a datetime-local input value (local time) back to a UTC ISO string, so
// an edited start/end time is always a well-formed scalar (not free text). An
// empty/invalid input passes through as "" rather than emitting "Invalid Date".
function fromLocalInput(value: string): string {
  if (!value) return "";
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toISOString();
}

function FieldControl({
  field,
  value,
  editing,
  onChange,
}: {
  field: EditableField;
  value: string;
  editing: boolean;
  onChange: (value: string) => void;
}) {
  const testid = `draft-field-${field.key}`;

  if (!editing) {
    const display =
      field.control === "datetime" ? formatDateTime(value) : value || "(empty)";
    return (
      <div className={`df df-${field.control}`}>
        <span className="df-label">{field.label}</span>
        <span className="df-value" data-testid={testid}>
          {display}
        </span>
      </div>
    );
  }

  return (
    <label className={`df df-edit df-${field.control}`}>
      <span className="df-label">{field.label}</span>
      {field.control === "enum" ? (
        <select
          className="df-input"
          value={value}
          data-testid={testid}
          onChange={(e) => onChange(e.target.value)}
        >
          {(field.enumOptions ?? []).map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      ) : field.control === "textarea" ? (
        <textarea
          className="df-input df-textarea"
          value={value}
          rows={5}
          data-testid={testid}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : field.control === "datetime" ? (
        // A datetime picker (not free text), so an edited time is always a
        // well-formed scalar. Untouched values never fire onChange, so the
        // original ISO string round-trips unchanged.
        <input
          className="df-input"
          type="datetime-local"
          value={toLocalInput(value)}
          data-testid={testid}
          onChange={(e) => onChange(fromLocalInput(e.target.value))}
        />
      ) : (
        <input
          className="df-input"
          type="text"
          value={value}
          data-testid={testid}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </label>
  );
}

/** Render one control per declared editable field, in schema order. */
function SchemaFields({
  schema,
  values,
  editing,
  onChange,
  skip,
}: DraftBodyProps & { schema: EditableField[]; skip?: Set<string> }) {
  return (
    <div className="draft-fields">
      {schema
        .filter((f) => !skip?.has(f.key))
        .map((field) => (
          <FieldControl
            key={field.key}
            field={field}
            value={strVal(values[field.key])}
            editing={editing}
            onChange={(v) => onChange(field.key, v)}
          />
        ))}
    </div>
  );
}

/**
 * The legacy single derived-summary block. Used when an action declares no
 * editable schema. It is DISPLAY ONLY (Approve-only): without a declared
 * editableDraft surface the backend fails an EDIT closed (EDIT_NOT_SUPPORTED, the
 * #82 guard), so there is no field to edit and no key to guess. The card hides the
 * Edit affordance for such actions (InsightCard `editable`), so editing never
 * routes through here.
 */
function LegacyDraftBody({ proposal }: DraftBodyProps) {
  return (
    <div className="editable" data-testid="draft-legacy">
      {proposal.draftSummary}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The registry.
// ---------------------------------------------------------------------------

function schemaOf(proposal: Proposal): EditableField[] | null {
  return proposal.editableSchema ?? null;
}

/** Generic schema-driven body (also the fallback for unknown known-schema actions). */
function GenericDraftBody(props: DraftBodyProps) {
  const schema = schemaOf(props.proposal);
  if (!schema || schema.length === 0) return <LegacyDraftBody {...props} />;
  return <SchemaFields {...props} schema={schema} />;
}

const EMAIL_RENDERER: ActionRenderer = {
  kicker: "I'd send this in your voice",
  approveVerb: "Approve and send",
  resultVerb: "Sent",
  // The email body is purely schema-driven, so it IS the generic body (no bespoke
  // rendering beyond the kicker/verbs).
  DraftBody: GenericDraftBody,
};

const CALENDAR_RENDERER: ActionRenderer = {
  kicker: "I'd put this on your calendar",
  approveVerb: "Approve and schedule",
  resultVerb: "Scheduled",
  DraftBody: (props) => {
    const schema = schemaOf(props.proposal);
    if (!schema || schema.length === 0) return <LegacyDraftBody {...props} />;
    const operation = strVal(props.values["operation"]) || "CREATE";
    return (
      <>
        <div className={`evt-banner ${operation.toLowerCase()}`} data-testid="evt-banner">
          <Icon name="calendar" size={13} stroke={1.8} />
          {operation === "UPDATE" ? "Updates an existing event" : "Creates a new event"}
        </div>
        {/* operation drives the banner; it is not a free-edit text field. */}
        <SchemaFields {...props} schema={schema} skip={new Set(["operation"])} />
      </>
    );
  },
};

const REGISTRY: Record<string, ActionRenderer> = {
  draft_and_send_email: EMAIL_RENDERER,
  create_or_update_calendar_event: CALENDAR_RENDERER,
};

const FALLBACK_RENDERER: ActionRenderer = {
  kicker: "I'd do this in your voice",
  approveVerb: "Approve",
  resultVerb: "Done",
  DraftBody: GenericDraftBody,
};

/** Resolve the renderer for an action, degrading gracefully for unknown types. */
export function rendererFor(actionType: string): ActionRenderer {
  return REGISTRY[actionType] ?? FALLBACK_RENDERER;
}

// ---------------------------------------------------------------------------
// The SOURCE axis: derive an evidence chip from the breadcrumb. Renders the
// provider + unit label + a best-effort "view source" link. NEVER raw content.
// ---------------------------------------------------------------------------

const PROVIDER_UNIT: Record<string, { unit: string; icon: IconName }> = {
  GMAIL: { unit: "thread", icon: "arrow" },
  GOOGLE_CALENDAR: { unit: "event", icon: "calendar" },
  GRANOLA: { unit: "meeting", icon: "file" },
  SLACK: { unit: "channel", icon: "file" },
  NOTION: { unit: "doc", icon: "file" },
};

interface SourceChip {
  label: string;
  unit: string;
  icon: IconName;
  permalink: string | null;
}

/**
 * Derive the first source chip from an insight breadcrumb. The breadcrumb is the
 * privacy-safe `{ provider, externalId, permalink }` (database.md section 3): we
 * surface only the provider label, the unit word, and a best-effort permalink.
 */
export function sourceChipFrom(breadcrumb: unknown): SourceChip | null {
  const arr = Array.isArray(breadcrumb) ? breadcrumb : breadcrumb ? [breadcrumb] : [];
  for (const b of arr) {
    if (b && typeof b === "object") {
      const rec = b as Record<string, unknown>;
      const provider = typeof rec["provider"] === "string" ? rec["provider"] : null;
      if (provider) {
        const key = provider.toUpperCase();
        const meta = PROVIDER_UNIT[key] ?? { unit: "source", icon: "arrow" as IconName };
        const permalink =
          typeof rec["permalink"] === "string" && rec["permalink"] ? rec["permalink"] : null;
        return {
          label: providerLabel(key),
          unit: meta.unit,
          icon: meta.icon,
          permalink,
        };
      }
    }
  }
  return null;
}

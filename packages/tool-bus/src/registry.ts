// connectai tool registry (lifted from Stafr's tools/registry.ts, re-pointed).
//
// A Map-backed, in-process registry keyed by tool name. Each internal
// `ToolMetadata` carries everything the dispatch pipeline needs to drive a
// tool: the zod `inputSchema` (model-visible args), the capability
// `requirements`, the `audit` classifier, the `persistence` redactors, the
// `requiresApproval` decision, and the `execute` body.
//
// NO-BYPASS EXPORT BOUNDARY (tb-0): the callable `execute` body is internal.
// The registry NEVER hands a consumer a callable `execute`. Public readers
// (`getToolMetadata`, `listRegisteredTools`) return a `ToolView`: everything
// EXCEPT `execute`. The only legal ways to run a tool body are
// `dispatchToolCall` and the compiled toolset (which itself routes through
// `dispatchToolCall`). Registration (`registerTool` / `defineTool`) is the
// trusted boundary that accepts the full metadata.
//
// Adaptations from Stafr:
//   - `pillar` / `pillarsAllowed` -> a flat `kind: 'QUERY' | 'ACTION'`
//     discriminator (connectai has no pillar concept).
//   - The hot-path `credentials: ToolCredentialRequirement` is dropped. No
//     credential enters the dispatch path; an action that needs one declares
//     an optional `vault` hint and resolves on demand in its body via the
//     CredentialPort.
//   - Prisma enum imports (ModuleKind / AuditVerb / Pillar) are replaced by
//     connectai-native string-literal unions. connectai's ActionLedgerEntry
//     (F7) does not define an AuditVerb DB enum, so `AuditVerb` is a string
//     literal union here per spec R5; tighten when F7 lands the vocabulary.

import { z } from "zod";
import type { AppResult } from "@connectai/result";
import type { AccessLevel, RunContext } from "./run-context.js";
import type { ToolCallEnvelope } from "./pipeline.js";

/** Whether a tool reads the brain (no mutation) or proposes a write. */
export type ToolKind = "QUERY" | "ACTION";

/**
 * How the SPA renders an owner-editable field of an action draft. A
 * presentation hint only; it carries no data and no PII (A1 backend spec).
 */
export type EditableControl = "text" | "textarea" | "datetime" | "enum";

/**
 * One owner-editable field of an action's draft. `key` MUST be a key of the
 * tool's `inputSchema` (asserted at registration) so an edit to it can validate
 * and the FE never renders a phantom field.
 */
export interface EditableFieldDescriptor {
  readonly key: string;
  /** FE label, e.g. "Subject", "Start". */
  readonly label: string;
  readonly control: EditableControl;
  /** Allowed values for `control: "enum"` (required for enum, else empty). */
  readonly enumOptions?: readonly string[];
  /** Long-form text (renders a multiline composer). Defaults false. */
  readonly multiline?: boolean;
}

/**
 * The owner-editable subset of an action's input. The union of its field `key`s
 * is the EDIT merge allowlist (decide.ts): every OTHER input field (recipients,
 * attendees, ids) is server-composed and preserved from the stored draftPayload
 * on EDIT. A strict, declared subset of `inputSchema`; the structural backstop
 * for the recipient/attendee privacy invariant (A1 backend spec section 3).
 */
export interface EditableDraftDescriptor {
  readonly fields: readonly EditableFieldDescriptor[];
}

/**
 * Field names (LOWERCASED) that may NEVER be owner-editable: they are PII
 * (addresses / display names) or server-resolved recipients. An action that lists
 * one of these as editable is rejected at registration (fail-closed). This is the
 * structural guard for the derived-durable / no-arbitrary-recipient posture
 * (database.md section 2/4). The merge allowlist (the tool's declared
 * editableDraft.fields) is the load-bearing guarantee; this denylist is the
 * belt-and-suspenders backstop. The match is case-insensitive (review-82: widened
 * + normalized so variants like `toEmail` / `attendeeEmails` are also caught).
 */
const NON_EDITABLE_FIELDS = new Set([
  "to",
  "cc",
  "bcc",
  "recipient",
  "recipients",
  "toemail",
  "ccemail",
  "bccemail",
  "attendee",
  "attendees",
  "attendeeemails",
  "participant",
  "participants",
  "member",
  "members",
  "speaker",
  "speakers",
  "guest",
  "guests",
  "invitee",
  "invitees",
  "inviteemails",
]);

/**
 * The ledger verb a tool call records. String-literal union (not a Prisma
 * enum) per spec R5: connectai's ActionLedgerEntry does not define an
 * AuditVerb DB enum, so the bus carries its own vocabulary and F7 tightens.
 */
export type AuditVerb =
  | "QUERY"
  | "CREATE"
  | "UPDATE"
  | "SEND"
  | "DELETE"
  | "INVOKE";

export interface ToolRequirements {
  /** Capability the caller must hold (checked via meetsAccess). */
  readonly capability?: string;
  /** Minimum access level on that capability. Defaults to READ when a capability is named. */
  readonly access?: AccessLevel;
}

export interface ToolAuditClassifier {
  /** External system label written to the ledger row. NULL for purely internal tools. */
  readonly externalSystem: string | null;
  /** Returns the AuditVerb for a given tool input shape. */
  readonly verbInferrer: (input: unknown) => AuditVerb;
  /** Returns an external entity id from a tool output (post-execute), or null. */
  readonly entityIdInferrer: (output: unknown) => string | null;
}

/**
 * Context passed to a tool's `execute` body by the dispatch pipeline. The
 * connectai re-key of Stafr's ToolExecuteContext: `runId`/`workerId` dropped,
 * `workspaceId`/`proposedActionId` added. A body that needs a credential
 * resolves it on demand via the CredentialPort using this `workspaceId` and
 * the tool's `vault` hint; the context never carries credentials.
 */
export interface ToolExecuteContext {
  readonly runCtx: RunContext;
  readonly workspaceId: string;
  readonly proposedActionId: string | null;
  readonly toolCallId: string;
  readonly approvedByProposedActionId?: string;
  readonly abortSignal: AbortSignal;
}

/**
 * A tool's executable body. Returns AppResult; the dispatch pipeline wraps a
 * throw. `Input` defaults to `unknown`; `defineTool` narrows it to the type
 * inferred from the declared `inputSchema`.
 */
export type ToolExecuteFn<Input = unknown> = (
  input: Input,
  ctx: ToolExecuteContext,
) => Promise<AppResult<unknown>>;

/**
 * Per-call approval decision. Evaluated by `withApprovalGate` against the
 * active envelope so the predicate can read `input` / `runCtx` before
 * deciding. Static `requiresApproval: true` remains valid.
 */
export type ApprovalDecider = (
  envelope: ToolCallEnvelope,
) => Promise<boolean> | boolean;

/**
 * The PUBLIC, non-callable view of a registered tool. Everything a consumer
 * legitimately needs to describe/route a tool, MINUS the callable `execute`
 * body. `getToolMetadata` / `listRegisteredTools` return this so a consumer
 * cannot bypass auth/approval/audit by calling `.execute` directly. The only
 * execute paths are `dispatchToolCall` and the compiled toolset.
 */
export interface ToolView {
  readonly name: string;
  /** QUERY (read-side) or ACTION (proposed write). */
  readonly kind: ToolKind;
  readonly requirements?: ToolRequirements;
  /**
   * Optional vault hint for an ACTION that needs a credential. The action
   * body resolves it on demand via the CredentialPort; it never enters the
   * envelope or extras. `connectionRef` is the credential label (the
   * `cred_<id>` convention is applied inside @connectai/vault).
   */
  readonly vault?: { readonly connectionRef: string };
  readonly audit: ToolAuditClassifier;
  /**
   * Whether this tool requires owner approval before execution.
   * - `true` / `false`: static decision.
   * - `ApprovalDecider`: per-call predicate evaluated at dispatch time.
   * Any approval-reachable tool MUST declare `renderApprovalPrompt`
   * (enforced at registration by MissingApprovalRendererError).
   */
  readonly requiresApproval: boolean | ApprovalDecider;
  /** Required when an approval path is reachable. */
  readonly renderApprovalPrompt?: (input: unknown) => {
    summary: string;
    details: string;
  };
  /**
   * Tool-specific durability redaction. The raw input/output still reaches
   * the tool body and the model; persistence chokepoints (ledger hashes,
   * proposal payloads) use these shapes. BINDING: the audit stage applies
   * these BEFORE any hash or ledger write so a comms body never lands in the
   * ledger (.claude/rules/database.md section 4).
   */
  readonly persistence?: {
    readonly input?: (input: unknown) => unknown;
    readonly output?: (output: unknown) => unknown;
  };
  /** Model-facing description (the compiled tool's `description`). */
  readonly description?: string;
  /**
   * Zod-raw-shape input schema (model-visible args). Required to surface the
   * tool to the model: `compile.ts` wraps it via `z.object(...)`. When
   * absent, the tool is excluded from the compiled toolset rather than
   * surfaced unconstrained.
   *
   * INVARIANT: `workspaceId` and the `as_of` clock are server/session-bound
   * and MUST NOT appear here (recursively). They are not model args (SR-1).
   */
  readonly inputSchema?: Record<string, z.ZodTypeAny>;
  /**
   * The owner-editable subset of this action's input (A1). Drives the proposal
   * `editableDraft` projection, the FE `editableSchema` surface, and the EDIT
   * merge allowlist. Every field `key` MUST be in `inputSchema` and MUST NOT be
   * a {@link NON_EDITABLE_FIELDS} member (both asserted at registration).
   * Absent => the action is Approve-only (no editable surface).
   */
  readonly editableDraft?: EditableDraftDescriptor;
}

/**
 * The INTERNAL full metadata: a `ToolView` plus the callable `execute` body.
 * Used only inside the registry / dispatch / compile. NEVER returned to a
 * package consumer (the no-bypass boundary, tb-0). `registerTool` /
 * `defineTool` accept this (registration is trusted).
 */
export interface ToolMetadata extends ToolView {
  /** Tool body. When absent, withToolExecution returns TOOL_NOT_YET_IMPLEMENTED. */
  readonly execute?: ToolExecuteFn;
}

const REGISTRY = new Map<string, ToolMetadata>();

export class DuplicateToolRegistrationError extends Error {
  override readonly name = "DuplicateToolRegistrationError";
  constructor(toolName: string) {
    super(`tool already registered: ${toolName}`);
  }
}

export class MissingApprovalRendererError extends Error {
  override readonly name = "MissingApprovalRendererError";
  constructor(toolName: string) {
    super(
      `tool ${toolName} declares requiresApproval but did not provide renderApprovalPrompt`,
    );
  }
}

/**
 * Guard: a model-settable `workspaceId` (or `as_of`) ANYWHERE in a tool's
 * schema is a tenancy/structural violation (SR-1). These are server-bound,
 * never model args. Reject at registration so the no-model-settable-scope
 * invariant is enforced structurally, not just by convention. The scan
 * recurses into nested `z.object` shapes (a forbidden field nested under an
 * object is just as dangerous as a top-level one).
 */
export class ForbiddenSchemaFieldError extends Error {
  override readonly name = "ForbiddenSchemaFieldError";
  constructor(toolName: string, field: string) {
    super(
      `tool ${toolName} exposes forbidden server-bound field "${field}" as a model argument; ` +
        `workspaceId and the as_of clock are bound out-of-band and must not appear in inputSchema`,
    );
  }
}

/**
 * Guard: an open-ended top-level schema (`.passthrough()`, `.catchall(...)`,
 * or a top-level `z.record(...)`) would let the model attach arbitrary keys,
 * defeating the forbidden-field scan AND the schema-strip (tb-2). Reject it
 * at registration; a tool's model surface must be a closed allow-list of
 * declared fields. Fail-closed.
 */
export class OpenSchemaError extends Error {
  override readonly name = "OpenSchemaError";
  constructor(toolName: string, reason: string) {
    super(
      `tool ${toolName} declares an open-ended input schema (${reason}); ` +
        `the model surface must be a closed allow-list so arbitrary keys cannot pass through`,
    );
  }
}

/**
 * Guard: an `editableDraft` field whose `key` is not a key of the tool's
 * `inputSchema`. An edit to it could never validate (decide.ts validates the
 * merged payload against `z.object(inputSchema)`) and the FE would render a
 * phantom field, so reject at registration. Fail-closed.
 */
export class EditableFieldNotInSchemaError extends Error {
  override readonly name = "EditableFieldNotInSchemaError";
  constructor(toolName: string, field: string) {
    super(
      `tool ${toolName} marks "${field}" editable but it is not a key of inputSchema; ` +
        `an editable field must be a declared model input`,
    );
  }
}

/**
 * Guard: an `editableDraft` field that names a PII / server-resolved-recipient
 * key (see {@link NON_EDITABLE_FIELDS}). These must stay server-composed and be
 * merged back from the stored draftPayload on EDIT, never round-tripped through
 * the client. Reject at registration; the structural backstop for the
 * no-arbitrary-recipient / no-PII posture (database.md). Fail-closed.
 */
export class ForbiddenEditableFieldError extends Error {
  override readonly name = "ForbiddenEditableFieldError";
  constructor(toolName: string, field: string) {
    super(
      `tool ${toolName} marks server-bound/PII field "${field}" editable; ` +
        `recipients and addresses are never owner-editable (they are merged from the stored draft)`,
    );
  }
}

/**
 * Guard: an `editableDraft` enum field with no (or empty) `enumOptions`. The FE
 * cannot render a choice control without the options, so reject at registration.
 */
export class MissingEnumOptionsError extends Error {
  override readonly name = "MissingEnumOptionsError";
  constructor(toolName: string, field: string) {
    super(
      `tool ${toolName} editable field "${field}" declares control "enum" but no enumOptions`,
    );
  }
}

const FORBIDDEN_SCHEMA_FIELDS = new Set([
  "workspaceId",
  "workspace_id",
  "workspace",
  "tenantId",
  "tenant_id",
  "as_of",
  "asOfClock",
]);

/**
 * Unwrap zod modifier wrappers (optional / nullable / default / etc.) down to
 * the inner concrete schema so the structural scan sees the real shape.
 */
function unwrapZod(schema: z.ZodTypeAny): z.ZodTypeAny {
  let cur: unknown = schema;
  // Walk the `._def.innerType` chain (optional / nullable / default / etc.)
  // until we reach the concrete inner schema. Bounded to avoid a cycle hang.
  for (let i = 0; i < 16; i++) {
    const inner = (cur as { _def?: { innerType?: unknown } })?._def?.innerType;
    if (inner && typeof inner === "object" && "_def" in (inner as object)) {
      cur = inner;
      continue;
    }
    break;
  }
  return cur as z.ZodTypeAny;
}

/**
 * Recursively reject forbidden server-bound fields and open-ended (key-leaky)
 * schemas. `seen` guards against cyclic schema references. Fail-closed: any
 * forbidden field at any depth, or any passthrough/catchall/record at the top
 * level, throws.
 */
function assertSchemaShapeSafe(
  toolName: string,
  shape: Record<string, z.ZodTypeAny>,
  seen: WeakSet<object> = new WeakSet(),
): void {
  for (const [field, raw] of Object.entries(shape)) {
    if (FORBIDDEN_SCHEMA_FIELDS.has(field)) {
      throw new ForbiddenSchemaFieldError(toolName, field);
    }
    const inner = unwrapZod(raw);
    if (inner && typeof inner === "object") {
      if (seen.has(inner)) continue;
      seen.add(inner);
    }
    // Recurse into nested objects.
    if (inner instanceof z.ZodObject) {
      assertNestedObjectSafe(toolName, inner, field, seen);
    }
    // A nested z.record(...) is a key-leak at depth: its keys are arbitrary.
    if (inner instanceof z.ZodRecord) {
      throw new OpenSchemaError(
        toolName,
        `field "${field}" is a z.record(...) (arbitrary keys)`,
      );
    }
  }
}

function assertNestedObjectSafe(
  toolName: string,
  obj: z.ZodObject,
  path: string,
  seen: WeakSet<object>,
): void {
  // Reject a nested passthrough/catchall object too: it re-opens the surface.
  assertObjectNotOpen(toolName, obj, path);
  const nestedShape = obj.shape as Record<string, z.ZodTypeAny>;
  assertSchemaShapeSafe(toolName, nestedShape, seen);
}

/**
 * Reject a `z.object(...)` that has been opened with `.passthrough()` or
 * `.catchall(...)` (both of which let arbitrary keys through). In zod 4 a
 * closed (strict-by-default) object has NO `_def.catchall`; `.passthrough()`
 * sets it to a `ZodUnknown` and `.catchall(s)` to the provided schema. So any
 * present, non-`ZodNever` catchall means the object is open. (A `ZodNever`
 * catchall would itself reject unknown keys, so it is treated as closed.)
 */
function assertObjectNotOpen(
  toolName: string,
  obj: z.ZodObject,
  path: string,
): void {
  const def = (obj as unknown as { _def?: { catchall?: unknown } })._def;
  const catchall = def?.catchall;
  const where = path ? `nested object "${path}"` : "top-level object";
  if (
    catchall &&
    typeof catchall === "object" &&
    !(catchall instanceof z.ZodNever)
  ) {
    throw new OpenSchemaError(
      toolName,
      `${where} uses .passthrough()/.catchall(...)`,
    );
  }
}

/**
 * A1: assert the declared editable surface is a strict, PII-free subset of the
 * tool's `inputSchema`. Fail-closed on the first violation:
 *   1. every field `key` is a key of `inputSchema` (else phantom/unvalidatable);
 *   2. no field `key` is a {@link NON_EDITABLE_FIELDS} member (PII / recipient);
 *   3. an `enum` control declares non-empty `enumOptions`.
 */
function assertEditableDraftSafe(
  toolName: string,
  editableDraft: EditableDraftDescriptor,
  inputSchema: Record<string, z.ZodTypeAny> | undefined,
): void {
  const schemaKeys = new Set(Object.keys(inputSchema ?? {}));
  for (const field of editableDraft.fields) {
    // Case-insensitive: NON_EDITABLE_FIELDS is lowercased so `toEmail`,
    // `AttendeeEmails`, etc. are caught regardless of casing (review-82).
    if (NON_EDITABLE_FIELDS.has(field.key.toLowerCase())) {
      throw new ForbiddenEditableFieldError(toolName, field.key);
    }
    if (!schemaKeys.has(field.key)) {
      throw new EditableFieldNotInSchemaError(toolName, field.key);
    }
    if (
      field.control === "enum" &&
      (!field.enumOptions || field.enumOptions.length === 0)
    ) {
      throw new MissingEnumOptionsError(toolName, field.key);
    }
  }
}

function validateRegistration(meta: ToolMetadata): void {
  const needsRenderer =
    meta.requiresApproval === true ||
    typeof meta.requiresApproval === "function";
  if (needsRenderer && !meta.renderApprovalPrompt) {
    throw new MissingApprovalRendererError(meta.name);
  }
  if (meta.inputSchema) {
    // tb-1: reject a top-level open schema (a raw shape passed to
    // z.object(...) elsewhere; here we additionally guard against a forbidden
    // field or a key-leaky nested shape, recursively).
    assertSchemaShapeSafe(meta.name, meta.inputSchema);
  }
  if (meta.editableDraft) {
    // A1: the editable surface must be a strict, PII-free subset of inputSchema.
    assertEditableDraftSafe(meta.name, meta.editableDraft, meta.inputSchema);
  }
  if (REGISTRY.has(meta.name)) {
    throw new DuplicateToolRegistrationError(meta.name);
  }
}

export function registerTool(meta: ToolMetadata): void {
  validateRegistration(meta);
  REGISTRY.set(meta.name, meta);
}

/** Idempotent variant for the boot path (tests, hot reload). */
export function registerToolIfAbsent(meta: ToolMetadata): void {
  if (REGISTRY.has(meta.name)) return;
  registerTool(meta);
}

/**
 * tt-1: typed tool factory. Infers the `execute` body's `input` as
 * `z.infer<z.ZodObject<S>>` from the declared `inputSchema`, so a tool body
 * gets a typed input instead of `unknown` + hand-casts. Erases to the
 * internal `ToolMetadata` at registration (the registry stores the erased
 * form; the model surface and dispatch are schema-driven regardless).
 *
 * `defineTool` does not register; it returns the metadata so the caller can
 * collect a catalog and register via `registerAllTools` / `registerTool`.
 */
export function defineTool<S extends Record<string, z.ZodTypeAny>>(
  meta: Omit<ToolView, "inputSchema"> & {
    readonly inputSchema: S;
    readonly execute?: ToolExecuteFn<z.infer<z.ZodObject<S>>>;
  },
): ToolMetadata {
  // The typed execute erases to ToolExecuteFn<unknown>: dispatch validates +
  // strips the input against the schema before the body sees it (tb-2), so
  // the runtime input matches the inferred type the body was written against.
  return meta as unknown as ToolMetadata;
}

/**
 * PUBLIC reader: returns the non-callable `ToolView` (no `execute`). A
 * consumer cannot reach the tool body through this. Internal stages that need
 * the callable body call {@link getInternalToolMetadata}.
 */
export function getToolMetadata(toolName: string): ToolView | undefined {
  const meta = REGISTRY.get(toolName);
  return meta ? toView(meta) : undefined;
}

/** PUBLIC reader: every registered tool as a non-callable `ToolView`. */
export function listRegisteredTools(): readonly ToolView[] {
  return Array.from(REGISTRY.values(), toView);
}

/**
 * INTERNAL: the full metadata including the callable `execute`. Used only by
 * the dispatch pipeline (auth/approval/audit/execute) and compile. NOT
 * exported from the package barrel, so a consumer cannot obtain the callable
 * body. This is the load-bearing half of the no-bypass boundary (tb-0).
 */
export function getInternalToolMetadata(
  toolName: string,
): ToolMetadata | undefined {
  return REGISTRY.get(toolName);
}

/** INTERNAL: full metadata for every registered tool (compile path). */
export function listInternalTools(): readonly ToolMetadata[] {
  return Array.from(REGISTRY.values());
}

/** Strip the callable `execute` so a consumer never receives a runnable body. */
function toView(meta: ToolMetadata): ToolView {
  // Omit `execute` explicitly; everything else is the public surface.
  const { execute: _execute, ...view } = meta;
  void _execute;
  return view;
}

export function isToolRegistered(toolName: string): boolean {
  return REGISTRY.has(toolName);
}

/**
 * Sentinel returned by {@link redactToolInputForPersistence} when the named
 * tool is unregistered or declares no `persistence.input` redactor. It is a
 * HARD sentinel: callers writing the ledger MUST treat it as "no redactor
 * available" and REFUSE to persist (cc-0), never hash/store the raw payload.
 * Failing CLOSED here means no caller can accidentally fail open.
 */
export const REDACTION_UNAVAILABLE = Symbol.for(
  "cobrain.toolbus.redaction.unavailable",
);

/**
 * Redact a tool input for durable persistence (ledger / proposal). FAIL CLOSED
 * (cc-0): if the tool is unregistered or has no `persistence.input` redactor,
 * return {@link REDACTION_UNAVAILABLE} rather than the RAW input, so a caller
 * cannot hash/store an un-redacted comms body. The previous `?? input` fallback
 * failed OPEN and is the bug this fixes.
 */
export function redactToolInputForPersistence(
  toolName: string,
  input: unknown,
): unknown {
  const redactor = REGISTRY.get(toolName)?.persistence?.input;
  if (!redactor) return REDACTION_UNAVAILABLE;
  return redactor(input);
}

/** True iff a redactor exists for the tool (the persistence redactor is present). */
export function hasPersistenceInputRedactor(toolName: string): boolean {
  return Boolean(REGISTRY.get(toolName)?.persistence?.input);
}

export function redactToolOutputForPersistence(
  toolName: string,
  output: unknown,
): unknown {
  return REGISTRY.get(toolName)?.persistence?.output?.(output) ?? output;
}

/** Test-only reset of the module-level singleton registry. */
export function __resetRegistryForTests(): void {
  REGISTRY.clear();
}

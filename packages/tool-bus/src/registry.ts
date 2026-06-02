// cobrain tool registry (lifted from Stafr's tools/registry.ts, re-pointed).
//
// A Map-backed, in-process registry keyed by tool name. Each `ToolMetadata`
// carries everything the dispatch pipeline needs to drive a tool: the zod
// `inputSchema` (model-visible args), the capability `requirements`, the
// `audit` classifier, the `persistence` redactors, the `requiresApproval`
// decision, and the `execute` body.
//
// Adaptations from Stafr:
//   - `pillar` / `pillarsAllowed` -> a flat `kind: 'QUERY' | 'ACTION'`
//     discriminator (cobrain has no pillar concept).
//   - The hot-path `credentials: ToolCredentialRequirement` is dropped. No
//     credential enters the dispatch path; an action that needs one declares
//     an optional `vault` hint and resolves on demand in its body via the
//     CredentialPort.
//   - Prisma enum imports (ModuleKind / AuditVerb / Pillar) are replaced by
//     cobrain-native string-literal unions. cobrain's ActionLedgerEntry
//     (F7) does not define an AuditVerb DB enum, so `AuditVerb` is a string
//     literal union here per spec R5; tighten when F7 lands the vocabulary.

import type { z } from "zod";
import type { AppResult } from "@cobrain/result";
import type { AccessLevel, RunContext } from "./run-context.js";
import type { ToolCallEnvelope } from "./pipeline.js";

/** Whether a tool reads the brain (no mutation) or proposes a write. */
export type ToolKind = "QUERY" | "ACTION";

/**
 * The ledger verb a tool call records. String-literal union (not a Prisma
 * enum) per spec R5: cobrain's ActionLedgerEntry does not define an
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
 * cobrain re-key of Stafr's ToolExecuteContext: `runId`/`workerId` dropped,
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

/** A tool's executable body. Returns AppResult; the dispatch pipeline wraps a throw. */
export type ToolExecuteFn = (
  input: unknown,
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

export interface ToolMetadata {
  readonly name: string;
  /** QUERY (read-side) or ACTION (proposed write). */
  readonly kind: ToolKind;
  readonly requirements?: ToolRequirements;
  /**
   * Optional vault hint for an ACTION that needs a credential. The action
   * body resolves it on demand via the CredentialPort; it never enters the
   * envelope or extras. `connectionRef` is the credential label (the
   * `cred_<id>` convention is applied inside @cobrain/vault).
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
   * and MUST NOT appear here. They are not model args (spec; SR-1).
   */
  readonly inputSchema?: Record<string, z.ZodTypeAny>;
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
 * Guard: a model-settable `workspaceId` (or `as_of`) in a tool's schema is a
 * tenancy/structural violation (SR-1). These are server-bound, never model
 * args. Reject at registration so the no-model-settable-scope invariant is
 * enforced structurally, not just by convention.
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

const FORBIDDEN_SCHEMA_FIELDS = new Set([
  "workspaceId",
  "workspace_id",
  "workspace",
  "tenantId",
  "tenant_id",
  "as_of",
  "asOfClock",
]);

export function registerTool(meta: ToolMetadata): void {
  const needsRenderer =
    meta.requiresApproval === true ||
    typeof meta.requiresApproval === "function";
  if (needsRenderer && !meta.renderApprovalPrompt) {
    throw new MissingApprovalRendererError(meta.name);
  }
  if (meta.inputSchema) {
    for (const field of Object.keys(meta.inputSchema)) {
      if (FORBIDDEN_SCHEMA_FIELDS.has(field)) {
        throw new ForbiddenSchemaFieldError(meta.name, field);
      }
    }
  }
  if (REGISTRY.has(meta.name)) throw new DuplicateToolRegistrationError(meta.name);
  REGISTRY.set(meta.name, meta);
}

/** Idempotent variant for the boot path (tests, hot reload). */
export function registerToolIfAbsent(meta: ToolMetadata): void {
  if (REGISTRY.has(meta.name)) return;
  registerTool(meta);
}

export function getToolMetadata(toolName: string): ToolMetadata | undefined {
  return REGISTRY.get(toolName);
}

export function listRegisteredTools(): readonly ToolMetadata[] {
  return Array.from(REGISTRY.values());
}

export function isToolRegistered(toolName: string): boolean {
  return REGISTRY.has(toolName);
}

export function redactToolInputForPersistence(
  toolName: string,
  input: unknown,
): unknown {
  return REGISTRY.get(toolName)?.persistence?.input?.(input) ?? input;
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

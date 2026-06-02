// @cobrain/tool-bus public barrel.
//
// The single legal path for every tool/query call in cobrain. Consumers:
//   - the query layer / loop call `dispatchToolCall` directly (single-tool
//     intent) or hand `compileTools().aiSdkTools` to the model loop
//     (composite intent);
//   - `registerAllTools()` wires the MVP-0 surface at boot.
//
// F7 seams (typed, not stringly-typed TODOs):
//   - `LedgerPort` (+ `setLedgerPort`) is where F7 binds the hashed
//     ActionLedgerEntry writer.
//   - `withApprovalGate` is a fail-closed stub; F7 replaces its
//     requiresApproval branch with the ProposedAction gate. The reserved
//     codes (AWAITING_APPROVAL / APPROVAL_REJECTED) are exported.

// Dispatch chokepoint + the F7 ledger-port seam.
export {
  dispatchToolCall,
  setLedgerPort,
  getLedgerPort,
  RUNTIME_ERROR_DISPATCH_INFRA,
} from "./dispatch.js";

// Compile (the no-bypass core) + the model toolset adapter shapes.
export {
  compileTools,
  buildAiSdkToolSet,
  type CompileArgs,
  type CompiledToolSet,
} from "./compile.js";
export type {
  ToolSet,
  CompiledTool,
  ToolExecOptions,
} from "./toolset.js";

// Pipeline primitives + the re-keyed envelope.
export {
  pipeline,
  type ToolCallEnvelope,
  type ToolCallExtras,
  type ToolHandler,
  type ToolMiddleware,
} from "./pipeline.js";

// Registry.
export {
  registerTool,
  registerToolIfAbsent,
  getToolMetadata,
  listRegisteredTools,
  isToolRegistered,
  redactToolInputForPersistence,
  redactToolOutputForPersistence,
  __resetRegistryForTests,
  DuplicateToolRegistrationError,
  MissingApprovalRendererError,
  ForbiddenSchemaFieldError,
  type ToolMetadata,
  type ToolKind,
  type ToolRequirements,
  type ToolAuditClassifier,
  type ToolExecuteContext,
  type ToolExecuteFn,
  type ApprovalDecider,
  type AuditVerb,
} from "./registry.js";

// Run context + tenancy primitives.
export {
  freezeRunContext,
  deepFreeze,
  assertSameWorkspace,
  meetsAccess,
  CrossWorkspaceError,
  InitiatorType,
  AccessLevel,
  type RunContext,
  type MutableRunContext,
} from "./run-context.js";

// Stages (exported so F7 / tests can reference them + their error codes).
export {
  withWorkspaceAuth,
  RUNTIME_ERROR_INSUFFICIENT_PERMISSIONS,
  RUNTIME_ERROR_TOOL_NOT_REGISTERED,
  RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
} from "./stages/auth.js";
export {
  withApprovalGate,
  RUNTIME_ERROR_AWAITING_APPROVAL,
  RUNTIME_ERROR_APPROVAL_REJECTED,
} from "./stages/approval.js";
export {
  makeWithAudit,
  canonicalize,
  sha256,
  RUNTIME_ERROR_AUDIT_INFRA,
} from "./stages/audit.js";
export {
  withToolExecution,
  RUNTIME_ERROR_TOOL_NOT_YET_IMPLEMENTED,
  RUNTIME_ERROR_TOOL_EXECUTION_THREW,
} from "./stages/execute.js";

// Ports (the F7 ledger seam + the vault credential port).
export {
  InMemoryLedgerPort,
  type LedgerPort,
  type LedgerPendingEntry,
  type LedgerFinalizeEntry,
  type InMemoryLedgerRow,
} from "./ports/ledger.js";
export {
  VaultCredentialPort,
  defaultCredentialPort,
  CREDENTIAL_NOT_CONFIGURED,
  type CredentialPort,
  type ResolvedCredential,
} from "./ports/vault.js";

// MVP-0 tool surface.
export { registerAllTools } from "./tools/register.js";
export { QUERY_TOOLS } from "./tools/queries.js";
export { ACTION_TOOLS } from "./tools/actions.js";
export {
  QUERY_NOT_YET_IMPLEMENTED,
  ACTION_PROPOSE_NOT_YET_IMPLEMENTED,
} from "./tools/common.js";

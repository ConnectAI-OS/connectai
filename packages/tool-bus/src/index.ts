// @connectai/tool-bus public barrel.
//
// The single legal path for every tool/query call in connectai. Consumers:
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
  RUNTIME_ERROR_INVALID_TOOL_INPUT,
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
//
// NO-BYPASS EXPORT BOUNDARY (tb-0): `getToolMetadata` / `listRegisteredTools`
// return the PUBLIC `ToolView` (no callable `execute`). The internal full
// `ToolMetadata` (with `execute`) and the internal getters
// (getInternalToolMetadata / listInternalTools) are NOT exported: a consumer
// cannot obtain a runnable tool body. The only execute paths are
// `dispatchToolCall` and the compiled toolset (which routes through it).
// `registerTool` / `defineTool` accept the full metadata (registration is the
// trusted boundary).
export {
  registerTool,
  registerToolIfAbsent,
  defineTool,
  getToolMetadata,
  listRegisteredTools,
  isToolRegistered,
  redactToolInputForPersistence,
  redactToolOutputForPersistence,
  hasPersistenceInputRedactor,
  REDACTION_UNAVAILABLE,
  __resetRegistryForTests,
  DuplicateToolRegistrationError,
  MissingApprovalRendererError,
  ForbiddenSchemaFieldError,
  OpenSchemaError,
  EditableFieldNotInSchemaError,
  ForbiddenEditableFieldError,
  MissingEnumOptionsError,
  type ToolView,
  type ToolMetadata,
  type EditableControl,
  type EditableFieldDescriptor,
  type EditableDraftDescriptor,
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
  type LedgerAppendEntry,
  type LedgerOutcome,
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
//
// `QUERY_TOOLS` / `ACTION_TOOLS` are NOT exported from the barrel: they are
// arrays of the internal full `ToolMetadata` (with callable `execute`), so
// exposing them would leak a runnable body and bypass the bus (tb-0). They
// are registered at boot via `registerAllTools`; a consumer inspects the
// surface through `listRegisteredTools()` (which returns non-callable views).
export { registerAllTools, registerActionTools } from "./tools/register.js";
export {
  QUERY_NOT_YET_IMPLEMENTED,
  ACTION_PROPOSE_NOT_YET_IMPLEMENTED,
} from "./tools/common.js";

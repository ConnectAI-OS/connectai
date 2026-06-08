// withWorkspaceAuth: first stage of the dispatch pipeline.
//
// Lifted from predecessor's dispatch/auth.ts (withRunContextAuth), re-pointed:
//   1. Registry lookup. An unregistered tool returns TOOL_NOT_REGISTERED.
//   2. The mandatory cross-workspace boundary assertion: the envelope's
//      session-bound `workspaceId` MUST equal `runCtx.workspaceId`. A
//      mismatch fails here, BEFORE audit/execute, with CROSS_WORKSPACE_DENIED
//      (the assertion throws; the dispatch try/catch would otherwise convert
//      it, but we surface a precise 403 code).
//   3. The capability `requirements` gate via meetsAccess. A tool whose
//      requirement exceeds the caller's permissions returns
//      INSUFFICIENT_PERMISSIONS (403) before any state is touched.

import { err, type AppResult } from "@connectai/result";
import {
  AccessLevel,
  CrossWorkspaceError,
  assertSameWorkspace,
  meetsAccess,
} from "../run-context.js";
import { getToolMetadata } from "../registry.js";
import type { ToolHandler, ToolMiddleware } from "../pipeline.js";

export const RUNTIME_ERROR_INSUFFICIENT_PERMISSIONS =
  "INSUFFICIENT_PERMISSIONS";
export const RUNTIME_ERROR_TOOL_NOT_REGISTERED = "TOOL_NOT_REGISTERED";
export const RUNTIME_ERROR_CROSS_WORKSPACE_DENIED = "CROSS_WORKSPACE_DENIED";

export const withWorkspaceAuth: ToolMiddleware = <T>(
  next: ToolHandler<T>,
): ToolHandler<T> => {
  return async (envelope) => {
    const meta = getToolMetadata(envelope.toolName);
    if (!meta) {
      return err({
        code: RUNTIME_ERROR_TOOL_NOT_REGISTERED,
        message: `tool ${envelope.toolName} not registered`,
        statusHint: 500,
      }) as AppResult<T>;
    }

    // Mandatory cross-workspace boundary assertion (rev6 / Q31). Surface a
    // precise 403 rather than letting the throw bubble to the dispatch
    // try/catch as a generic DISPATCH_INFRA_FAILURE.
    try {
      assertSameWorkspace(envelope.runCtx.workspaceId, envelope.workspaceId);
    } catch (e) {
      if (e instanceof CrossWorkspaceError) {
        return err({
          code: RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
          message: e.message,
          statusHint: 403,
        }) as AppResult<T>;
      }
      throw e;
    }

    const req = meta.requirements;
    if (req?.capability) {
      // A tool that names a capability gets a READ floor by default so the
      // gate fires whenever a capability is named (mirrors predecessor corr-2).
      const required = req.access ?? AccessLevel.READ;
      if (!meetsAccess(envelope.runCtx.permissions, req.capability, required)) {
        return err({
          code: RUNTIME_ERROR_INSUFFICIENT_PERMISSIONS,
          message: `insufficient ${req.capability} access; required=${required}`,
          statusHint: 403,
        }) as AppResult<T>;
      }
    }

    return next(envelope);
  };
};

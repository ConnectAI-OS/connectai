// Raw-egress resolution for the MCP search tool (M4).
//
// Whether the remote `search` tool returns RAW chunk text to the owner's external
// agent is governed by the per-workspace Workspace.mcpRawEgress toggle (default
// true, the founder's raw-default decision). In PRODUCTION the effective value is
// additionally gated on the encryption-at-rest milestone: database.md section 5
// makes encryption at rest a prod precondition for durable raw, so prod stays
// derived-only until MCP_RAW_EGRESS_PROD_ENABLED is explicitly set (spec section
// 7/8.2). In dev/test the workspace toggle alone decides. No em dashes (CLAUDE.md).

import { isNonProdEnv } from "../../lib/env-mode.js";

/** True when prod raw-egress has been explicitly enabled (the encryption-at-rest gate). */
export function isMcpRawEgressProdEnabled(): boolean {
  return process.env["MCP_RAW_EGRESS_PROD_ENABLED"] === "true";
}

/**
 * The EFFECTIVE raw-egress for a request: the workspace toggle, AND (in prod) the
 * explicit prod gate. In dev/test the workspace toggle alone applies.
 */
export function resolveRawEgress(workspaceToggle: boolean): boolean {
  if (!workspaceToggle) return false;
  if (isNonProdEnv()) return true;
  return isMcpRawEgressProdEnabled();
}

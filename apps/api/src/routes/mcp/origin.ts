// Origin validation for the remote MCP endpoint (DNS-rebinding defense).
//
// The MCP spec requires a Streamable HTTP server to validate the Origin header to
// prevent DNS-rebinding attacks (a malicious web page resolving a victim host to
// 127.0.0.1 and POSTing to a local MCP server). We enforce this as external
// middleware in the route handler (the SDK's built-in allowedOrigins option is
// marked deprecated in favor of exactly this) and return 403 on a disallowed
// Origin.
//
// A NATIVE MCP client (Claude Desktop, a CLI agent) sends NO Origin header: there
// is no browser origin to forge. So a MISSING Origin is allowed; only a PRESENT
// Origin that is not on the allowlist is rejected. The allowlist is the same
// WEB_ORIGIN allowlist CORS uses (webOrigins()), plus loopback origins in a dev
// environment (the MCP Inspector and local browser tools run on localhost). No em
// dashes (CLAUDE.md).

import { webOrigins } from "../oauth/request-origin.js";
import { isNonProdEnv } from "../../lib/env-mode.js";

const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/**
 * True iff the request Origin is acceptable for the MCP endpoint.
 *   - undefined/empty Origin (a native, non-browser client): allowed.
 *   - an Origin on the WEB_ORIGIN allowlist: allowed.
 *   - in a dev environment, a loopback Origin (localhost / 127.0.0.1): allowed.
 *   - anything else: rejected (the caller returns 403).
 */
export function isMcpOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  if (webOrigins().includes(origin)) return true;
  if (isNonProdEnv() && LOOPBACK_ORIGIN.test(origin)) return true;
  return false;
}

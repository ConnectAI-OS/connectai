// Shared reply helpers for the Firebase-authed MCP management routes (the
// /access-tokens and /connected-agents app surfaces, NOT the MCP-protocol
// endpoint). Keeps the 401 envelope identical across both modules. No em dashes
// (CLAUDE.md).

import type { FastifyReply } from "fastify";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../../constants.js";

/** Send the canonical 401 envelope used by the MCP app-management routes. */
export function replyUnauthorized(reply: FastifyReply): void {
  void reply
    .code(STATUS.unauthorized)
    .send({ ok: false, error: { code: ERROR_CODE.unauthorized, message: ERROR_MESSAGE.unauthorized } });
}

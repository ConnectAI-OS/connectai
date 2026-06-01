// Ported-adapted from FairShareEstate functions/src/transport/rest/context.ts.
// Maps a validated transport ApiRequest into the application-layer AppContext passed to
// services. The actor's { userId, workspaceId } are read off the ApiRequest where the auth
// hook stashed them (resolved from the verified session, never from request input, SR-1).
// The AppContext interface lives in application/context.ts.

import type { ApiRequest } from "./types.js";
import type { AppContext } from "../application/context.js";

export type { AppContext };

export function toAppContext(req: ApiRequest): AppContext {
  return {
    requestId: req.requestId,
    actor: { userId: req.userId, workspaceId: req.workspaceId },
    now: new Date(),
    logger: req.logger,
  };
}

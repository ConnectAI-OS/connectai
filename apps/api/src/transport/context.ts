// Ported (trimmed) from FairShareEstate functions/src/transport/rest/context.ts.
// Maps a validated transport ApiRequest into the application-layer AppContext
// passed to services. Trimmed to requestId / actor / now (the cobrain MVP surface).

import type { ApiRequest } from "./types.js";

export interface AppContext {
  requestId: string;
  actor: { userId: string };
  now: Date;
}

export function toAppContext(req: ApiRequest): AppContext {
  return {
    requestId: req.requestId,
    actor: { userId: req.userId },
    now: new Date(),
  };
}

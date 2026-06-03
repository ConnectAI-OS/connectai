// Application-layer request context. Ported-adapted from FairShareEstate
// functions/src/application/context.ts. FS's actor is { userId, email? }; the connectai actor
// is { userId, workspaceId }: the tenant is resolved server-side from the verified session
// (D1: 1 user = 1 workspace) and carried here so services never read workspaceId from input
// (SR-1). The { userId, workspaceId } shape hides D1 so a future membership model is a single
// swap point.

// Minimal structured-logger shape (a subset of pino/Fastify's request.log). Optional on the
// context so unit tests can omit it; services that need to log an internal error at the boundary
// (sec-0: never serialize internal error text into a 5xx envelope) use it, falling back to
// console.error when absent.
export interface AppLogger {
  error: (obj: unknown, msg?: string) => void;
}

export interface AppContext {
  requestId: string;
  actor: { userId: string; workspaceId: string };
  now: Date;
  logger?: AppLogger;
}

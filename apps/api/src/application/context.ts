// Application-layer request context. Ported-adapted from FairShareEstate
// functions/src/application/context.ts. FS's actor is { userId, email? }; the cobrain actor
// is { userId, workspaceId }: the tenant is resolved server-side from the verified session
// (D1: 1 user = 1 workspace) and carried here so services never read workspaceId from input
// (SR-1). The { userId, workspaceId } shape hides D1 so a future membership model is a single
// swap point.

export interface AppContext {
  requestId: string;
  actor: { userId: string; workspaceId: string };
  now: Date;
}

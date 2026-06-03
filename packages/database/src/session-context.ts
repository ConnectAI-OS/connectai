// Per-request tenant context carried out-of-band via AsyncLocalStorage (NET-NEW; neither
// reference repo has this). The auth hook resolves { workspaceId } from the verified session
// and runs the request continuation inside runWithWorkspace(workspaceId, ...). Every Prisma
// call made downstream of that hook then sees the active tenant via getWorkspaceContext(),
// which the client $extends (src/index.ts) reads to assert default-deny scoping (SR-1 / SR-2).
//
// Gate on "context present": the pre-auth User-by-authSubjectId lookup and the global
// ConnectorType catalog run with NO context, so the $extends exempts them. A tenant-model
// query with a context present that forgets `where.workspaceId` (or carries the wrong one)
// fails loudly instead of leaking.

import { AsyncLocalStorage } from "node:async_hooks";

export interface WorkspaceContext {
  workspaceId: string;
}

const storage = new AsyncLocalStorage<WorkspaceContext>();

/**
 * Run `fn` with the given workspace bound as the ambient tenant context. All Prisma calls
 * made synchronously or asynchronously inside `fn` (including awaited continuations) observe
 * this workspaceId via getWorkspaceContext().
 */
export function runWithWorkspace<T>(workspaceId: string, fn: () => T): T {
  return storage.run({ workspaceId }, fn);
}

/**
 * Returns the ambient workspace context, or undefined when none is bound (e.g. the pre-auth
 * user lookup, the global connector catalog, seeds, and tests that do not establish one).
 */
export function getWorkspaceContext(): WorkspaceContext | undefined {
  return storage.getStore();
}

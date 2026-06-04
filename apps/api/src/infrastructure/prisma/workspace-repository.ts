// Prisma adapter for WorkspaceRepository. Lifted-adapted from FairShareEstate
// functions/src/data/firestore/estate-repository.ts: the Firestore "fetch then guard
// parsed.data.userId !== userId -> null" no-leak primitive becomes a Prisma default-deny
// filter pushed INTO the query. We use findFirst({ where: { ... } }), NEVER
// findUnique({ where: { id } }) then check (the scaffold anti-pattern). A wrong-tenant id
// matches no row -> null -> the service returns 404.
//
// Note on the Workspace tenant root: Workspace has no `workspaceId` column (its own id IS the
// workspaceId). So the scoped lookup requires the requested id to equal the caller's
// workspaceId: findFirst({ where: { id, AND: { id: workspaceId } } }). A caller asking for any
// other workspace's id matches nothing -> null (no existence leak). For a true tenant-CHILD
// table (id !== workspaceId, e.g. User/Connection) the filter is the canonical
// { id, workspaceId }; writes use count-checked updateMany/deleteMany.

import type { PrismaClient } from "@connectai/database";
import type {
  CreateWorkspaceInput,
  WorkspaceRepository,
  WorkspaceView,
} from "../../application/ports/workspace-repository.js";

export class PrismaWorkspaceRepository implements WorkspaceRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getById(workspaceId: string, id: string): Promise<WorkspaceView | null> {
    // Default-deny: the row is returned only when its id matches AND it is the caller's own
    // workspace (id === workspaceId for the tenant root). findFirst (not findUnique) so the
    // tenant predicate is part of the query and a foreign id simply misses.
    const workspace = await this.prisma.workspace.findFirst({
      where: { id, AND: { id: workspaceId } },
      select: { id: true, name: true, createdAt: true },
    });
    return workspace ?? null;
  }

  async create(
    workspaceId: string,
    input: CreateWorkspaceInput,
  ): Promise<WorkspaceView> {
    // SR-1 injection: the tenant key is the session-bound first argument, never read from the
    // caller-supplied `input`. For the Workspace tenant ROOT, id IS the workspaceId, so the
    // injected key is the new row's id. (A true tenant-CHILD would instead set
    // `data: { ...input, workspaceId }`.)
    const created = await this.prisma.workspace.create({
      data: { id: workspaceId, name: input.name },
      select: { id: true, name: true, createdAt: true },
    });
    return created;
  }
}

// Scoped repository port for the worked Workspace resource. Lifted-adapted from
// FairShareEstate functions/src/application/ports/estate-repository.ts. The core adaptation is
// userId-first -> workspaceId-first: every method takes the tenant key (workspaceId) as its
// first argument, so the data layer is default-deny by construction (SR-2). A wrong-tenant id
// resolves to null at the query, never a post-fetch check.
//
// SR-1 technique: write inputs are Omit<_, "workspaceId"> at the service boundary so a caller
// cannot pass the tenant key; the use-case injects ctx.actor.workspaceId. (F1 only needs the
// read path for the worked example; CreateWorkspaceInput is defined to demonstrate the Omit
// boundary the later stages reuse.)

export interface WorkspaceView {
  id: string;
  name: string;
  createdAt: Date;
}

// ts-1: the full row a tenant-child create would persist. The tenant key (workspaceId) is part
// of the persisted shape but is NEVER a caller-settable field, so the *input* type Omits it.
interface TenantChildRow {
  workspaceId: string;
  name: string;
}

// SR-1 boundary demonstrated concretely: a caller cannot pass workspaceId. The use-case injects
// it via the create(workspaceId, input) signature below, so the tenant key is session-bound.
// (F1 only exercises the read path; this is the Omit boundary the later stages reuse.)
export type CreateWorkspaceInput = Omit<TenantChildRow, "workspaceId">;

export interface WorkspaceRepository {
  /**
   * Fetch a workspace-scoped resource by id, default-deny: returns null when the id does not
   * exist OR belongs to a different workspace (no existence leak). For the Workspace tenant
   * root, id === workspaceId; for a true tenant-child the filter is { id, workspaceId }.
   */
  getById(workspaceId: string, id: string): Promise<WorkspaceView | null>;

  /**
   * SR-1 write boundary: the tenant key is the FIRST argument (session-injected by the use-case
   * from ctx.actor.workspaceId), the caller-supplied `input` is workspaceId-free. The repo merges
   * the two so a caller can never write into another tenant. (Defined to anchor the boundary the
   * later stages reuse; F1's worked surface is read-only.)
   */
  create(workspaceId: string, input: CreateWorkspaceInput): Promise<WorkspaceView>;
}

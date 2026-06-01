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

export interface CreateWorkspaceInput {
  workspaceId: string;
  name: string;
}

export interface WorkspaceRepository {
  /**
   * Fetch a workspace-scoped resource by id, default-deny: returns null when the id does not
   * exist OR belongs to a different workspace (no existence leak). For the Workspace tenant
   * root, id === workspaceId; for a true tenant-child the filter is { id, workspaceId }.
   */
  getById(workspaceId: string, id: string): Promise<WorkspaceView | null>;
}

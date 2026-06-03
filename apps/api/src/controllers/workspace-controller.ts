// Workspace controller (the worked authed + scoped resource). Converted in F1 from the
// scaffold's unscoped prisma.workspace.findUnique({ where: { id } }) "SCAFFOLD DEMO ONLY"
// block to the scoped use-case pattern: build the AppContext from the request (which carries
// the session-bound { userId, workspaceId } the auth hook resolved), call getWorkspace, and
// map the AppResult to the ApiResponse. workspaceId is sourced ONLY from ctx.actor, never from
// request input (SR-1); a cross-tenant id resolves to 404 with no existence leak (SR-2).

import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { toAppContext } from "../transport/context.js";
import { appErr } from "../transport/result.js";
import type { WorkspaceRepository } from "../application/ports/workspace-repository.js";
import { getWorkspace } from "../application/services/workspaces/get-workspace.js";
import type { GetWorkspaceSchema } from "../openapi/registry.js";

export function createWorkspaceController(
  workspaceRepository: WorkspaceRepository,
) {
  return {
    async getWorkspace(
      req: ApiRequest<GetWorkspaceSchema>,
    ): Promise<ApiResponse<GetWorkspaceSchema>> {
      const ctx = toAppContext(req);
      const result = await getWorkspace(
        ctx,
        { id: req.params.id },
        { workspaceRepository },
      );

      if (!result.ok) {
        return appErr(result.error);
      }

      return {
        ok: true,
        data: {
          id: result.data.id,
          name: result.data.name,
          createdAt: result.data.createdAt.toISOString(),
        },
      };
    },
  };
}

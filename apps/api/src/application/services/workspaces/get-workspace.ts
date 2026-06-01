// getWorkspace use-case. Lifted-adapted from FairShareEstate
// functions/src/application/services/estates/get-estate.ts. The tenant key is injected from
// the context, never the input: repo.getById(ctx.actor.workspaceId, input.id). A repo miss
// (id absent OR cross-tenant) maps to 404 with no existence leak (SR-2); a thrown error maps
// to 500. The input type is { id } only: workspaceId is never a caller-settable field (SR-1).

import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../../constants.js";
import type { AppContext } from "../../context.js";
import type {
  WorkspaceRepository,
  WorkspaceView,
} from "../../ports/workspace-repository.js";
import { err, ok, type AppResult } from "../../result.js";

export interface GetWorkspaceDependencies {
  workspaceRepository: WorkspaceRepository;
}

export async function getWorkspace(
  ctx: AppContext,
  input: { id: string },
  deps: GetWorkspaceDependencies,
): Promise<AppResult<WorkspaceView>> {
  try {
    const workspace = await deps.workspaceRepository.getById(
      ctx.actor.workspaceId,
      input.id,
    );
    if (!workspace) {
      return err({
        code: ERROR_CODE.notFound,
        message: ERROR_MESSAGE.notFound,
        statusHint: STATUS.notFound,
      });
    }
    return ok(workspace);
  } catch (error) {
    return err({
      code: ERROR_CODE.internal,
      message: ERROR_MESSAGE.internal,
      statusHint: STATUS.internal,
      details: error instanceof Error ? { message: error.message } : undefined,
    });
  }
}

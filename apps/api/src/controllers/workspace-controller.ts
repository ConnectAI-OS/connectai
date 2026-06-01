// Workspace controller (the one sample resource). Mirrors the FairShareEstate
// createXController(service) shape: a service dependency (the Prisma client) is
// injected, the handler validates+returns an ApiResponse, and not-found maps to an
// AppError-shaped error with statusHint 404 (consumed by the adapter, not serialized).

import type { PrismaClient } from "@cobrain/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { appErr } from "../transport/result.js";
import { ERROR_CODE, STATUS } from "../constants.js";
import type { GetWorkspaceSchema } from "../openapi/registry.js";

export function createWorkspaceController(prisma: PrismaClient) {
  return {
    async getWorkspace(
      req: ApiRequest<GetWorkspaceSchema>,
    ): Promise<ApiResponse<GetWorkspaceSchema>> {
      const workspace = await prisma.workspace.findUnique({
        where: { id: req.params.id },
        select: { id: true, name: true, createdAt: true },
      });

      if (!workspace) {
        return appErr({
          code: ERROR_CODE.notFound,
          message: `Workspace '${req.params.id}' not found.`,
          statusHint: STATUS.notFound,
        });
      }

      return {
        ok: true,
        data: {
          id: workspace.id,
          name: workspace.name,
          createdAt: workspace.createdAt.toISOString(),
        },
      };
    },
  };
}

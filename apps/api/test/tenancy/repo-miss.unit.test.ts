// Unit: the scoped getWorkspace use-case. Lifted-adapted from FairShareEstate
// functions/test/unit/estate-by-id.services.test.ts. Stubs the WorkspaceRepository port and
// asserts: (1) a repo miss (getById -> null) returns ok:false with statusHint 404 (SR-2: a
// cross-tenant or absent id is a 404, never a leak); (2) the service passes ctx.actor.workspaceId
// (NOT any input-derived value) as the first argument to repo.getById (SR-1: the tenant key is
// session-bound, injected from context).

import { describe, expect, it, vi } from "vitest";
import { STATUS } from "../../src/constants.js";
import { getWorkspace } from "../../src/application/services/workspaces/get-workspace.js";
import type {
  WorkspaceRepository,
  WorkspaceView,
} from "../../src/application/ports/workspace-repository.js";
import type { AppContext } from "../../src/application/context.js";

const appContext: AppContext = {
  requestId: "req-1",
  actor: { userId: "user-1", workspaceId: "wsp-A" },
  now: new Date(),
};

function createWorkspaceRepositoryStub(
  overrides: Partial<WorkspaceRepository>,
): WorkspaceRepository {
  return {
    getById: vi.fn(),
    create: vi.fn(),
    ...overrides,
  };
}

describe("getWorkspace use-case (tenancy)", () => {
  it("returns 404 (not found, no leak) when the repo misses", async () => {
    const repo = createWorkspaceRepositoryStub({
      getById: vi.fn().mockResolvedValue(null),
    });

    const result = await getWorkspace(
      appContext,
      { id: "wsp-A" },
      { workspaceRepository: repo },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.statusHint).toBe(STATUS.notFound);
  });

  it("passes ctx.actor.workspaceId (session-bound) to repo.getById, not an input value", async () => {
    const getById = vi.fn().mockResolvedValue(null);
    const repo = createWorkspaceRepositoryStub({ getById });

    // The requested id differs from the tenant key on purpose: the service must scope by the
    // context's workspaceId regardless of the input id.
    await getWorkspace(appContext, { id: "wsp-B" }, { workspaceRepository: repo });

    expect(getById).toHaveBeenCalledWith("wsp-A", "wsp-B");
  });

  it("returns the workspace on a scoped hit", async () => {
    const hit: WorkspaceView = {
      id: "wsp-A",
      name: "Workspace A",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const repo = createWorkspaceRepositoryStub({
      getById: vi.fn().mockResolvedValue(hit),
    });

    const result = await getWorkspace(
      appContext,
      { id: "wsp-A" },
      { workspaceRepository: repo },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.id).toBe("wsp-A");
  });
});

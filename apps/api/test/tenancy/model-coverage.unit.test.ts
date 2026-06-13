// Unit: model-coverage guard (ts-3). Enumerate every model in the Prisma datamodel and assert
// each one EITHER carries a `workspaceId` field OR is explicitly listed as a non-tenant model.
// Adding a new tenant table without scoping it (no workspaceId, not exempted) becomes a FAILING
// test here, so the tenancy backstop can never silently miss a table.
//
// The exempt set MUST stay in sync with NON_TENANT_MODELS in @connectai/database/src/index.ts
// (Workspace: id IS the workspaceId; ConnectorType: global catalog; ConnectionSession: scoped
// via its parent connectionId). If that set changes, update this list too.

import { describe, expect, it } from "vitest";
import { Prisma } from "@connectai/database";

// Mirror of NON_TENANT_MODELS (kept here so the test fails loudly if a model is added to the
// schema without a deliberate decision about its tenancy).
const NON_TENANT_MODELS = new Set<string>([
  "Workspace",
  "ConnectorType",
  "ConnectionSession",
  "ToolRequest", // public marketing lead-capture; no workspaceId (mirrors the source set)
  "McpOAuthClient", // M2 OAuth client registry; global (registered pre-login, no workspaceId)
  "LocalCredential", // S1 self-host: account-identity keyed to User; no workspaceId (mirrors source)
  "SelfHostLicense", // CON-34: deployment-scoped license (one per instance), control-plane only, no workspaceId
]);

describe("model-coverage guard (ts-3)", () => {
  const models = Prisma.dmmf.datamodel.models;

  it("enumerates a non-empty datamodel", () => {
    expect(models.length).toBeGreaterThan(0);
  });

  it("every model is either workspaceId-scoped or an explicit non-tenant model", () => {
    const violations: string[] = [];
    for (const model of models) {
      const hasWorkspaceId = model.fields.some((f) => f.name === "workspaceId");
      const exempt = NON_TENANT_MODELS.has(model.name);
      // A model must be exactly one of: tenant-scoped (has workspaceId) or exempt.
      if (!hasWorkspaceId && !exempt) {
        violations.push(
          `${model.name}: no workspaceId field and not in NON_TENANT_MODELS`,
        );
      }
      if (hasWorkspaceId && exempt) {
        violations.push(
          `${model.name}: has a workspaceId field but is listed as a non-tenant model`,
        );
      }
    }
    expect(violations).toEqual([]);
  });
});

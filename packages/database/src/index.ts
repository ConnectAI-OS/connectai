// @cobrain/database public surface.
// Re-exports the generated Prisma client (types + enums) and a process-wide singleton.
//
// The exported `prisma` is wrapped with a $extends client extension (query component) that
// enforces tenant scoping as a belt-and-suspenders backstop to SR-1 / SR-2: when a request
// has an ambient workspace context (set by the API auth hook via runWithWorkspace), every
// operation on a tenant-scoped model MUST carry a `where.workspaceId` matching that context,
// or the call throws before reaching the database. A query that forgets the filter (or carries
// a foreign workspaceId) fails loudly instead of leaking another tenant's rows.
//
// Exemptions (do NOT assert):
//   - No ambient context present: the pre-auth `User`-by-authSubjectId lookup runs before any
//     tenant is known (the auth hook itself), and seeds/tests run without a context. Gate on
//     "context present" so those paths are unaffected.
//   - Global, non-tenant models: `ConnectorType` (a global connector catalog), `Workspace`
//     (its own id IS the workspaceId; it carries no workspaceId column), and `ConnectionSession`
//     (scoped via its parent connectionId, no workspaceId column).
//
// Caveat (documented, out of F1's worked surface): the $extends `query` component does NOT
// intercept `$queryRaw` / `$executeRaw`. The pgvector/embedding raw paths must hand-scope
// `workspaceId` in their SQL; this extension is not a backstop for raw SQL.

export * from "./generated/prisma/index.js";
export {
  runWithWorkspace,
  getWorkspaceContext,
  type WorkspaceContext,
} from "./session-context.js";

import { PrismaClient } from "./generated/prisma/index.js";
import { getWorkspaceContext } from "./session-context.js";

// Models that do NOT carry a denormalized `workspaceId` column and are therefore exempt from
// the workspaceId assertion. Everything else with a `workspaceId` is a tenant model and is
// asserted when an ambient context is present.
const NON_TENANT_MODELS = new Set<string>([
  "Workspace", // tenant root: its own id is the workspaceId
  "ConnectorType", // global connector catalog
  "ConnectionSession", // scoped via parent connectionId, no workspaceId column
]);

// Operations that accept a `where` filter and read/write existing rows. `create` and
// `createMany` provide `data` (the workspaceId rides the data payload, enforced by FK + the
// service layer), so they are not part of the where-based assertion.
const WHERE_SCOPED_OPERATIONS = new Set<string>([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
  "count",
  "aggregate",
  "groupBy",
]);

function extractWhereWorkspaceId(where: unknown): string | undefined {
  if (!where || typeof where !== "object") return undefined;
  const value = (where as Record<string, unknown>)["workspaceId"];
  if (typeof value === "string") return value;
  // Tolerate `{ workspaceId: { equals: "..." } }`.
  if (value && typeof value === "object") {
    const eq = (value as Record<string, unknown>)["equals"];
    if (typeof eq === "string") return eq;
  }
  return undefined;
}

function assertTenantScope(
  model: string | undefined,
  operation: string,
  args: unknown,
): void {
  const ctx = getWorkspaceContext();
  // No ambient tenant context (pre-auth lookup, seed, test, global catalog read): exempt.
  if (!ctx) return;
  if (!model || NON_TENANT_MODELS.has(model)) return;
  if (!WHERE_SCOPED_OPERATIONS.has(operation)) return;

  const where =
    args && typeof args === "object"
      ? (args as Record<string, unknown>)["where"]
      : undefined;
  // `upsert` also carries a `create`/`update`; the tenant guard is on `where`.
  const found = extractWhereWorkspaceId(where);

  if (found === undefined) {
    throw new Error(
      `Tenancy violation: ${model}.${operation} ran inside a workspace context ` +
        `(workspaceId=${ctx.workspaceId}) without a where.workspaceId filter. ` +
        `Tenant-scoped queries must filter by workspaceId (SR-2 default-deny).`,
    );
  }
  if (found !== ctx.workspaceId) {
    throw new Error(
      `Tenancy violation: ${model}.${operation} filtered by workspaceId=${found} ` +
        `but the active context is workspaceId=${ctx.workspaceId}. Cross-workspace access is denied.`,
    );
  }
}

function createPrismaClient(): PrismaClient {
  const base = new PrismaClient();
  return base.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          assertTenantScope(model, operation, args);
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
}

declare global {
  // eslint-disable-next-line no-var
  var __cobrainPrisma: PrismaClient | undefined;
}

// Singleton: reuse one client across hot reloads / module re-evaluation.
export const prisma: PrismaClient =
  globalThis.__cobrainPrisma ?? createPrismaClient();

if (process.env["NODE_ENV"] !== "production") {
  globalThis.__cobrainPrisma = prisma;
}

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
// NOTE (F6): any tenant-table raw query (e.g. the pgvector similarity search) MUST add an
// explicit `WHERE workspaceId = $ctx` predicate by hand; the backstop cannot enforce it here.

export * from "./generated/prisma/index.js";
export {
  runWithWorkspace,
  getWorkspaceContext,
  type WorkspaceContext,
} from "./session-context.js";

import { PrismaClient, Prisma } from "./generated/prisma/index.js";
import { getWorkspaceContext } from "./session-context.js";

// Models that do NOT carry a denormalized `workspaceId` column and are therefore exempt from
// the workspaceId assertion. Everything else with a `workspaceId` is a tenant model and is
// asserted when an ambient context is present.
// Typed against the Prisma model-name union (ts-3): a typo or a renamed model fails to compile,
// and the model-coverage guard test asserts every model is either tenant-scoped or listed here.
const NON_TENANT_MODELS = new Set<Prisma.ModelName>([
  "Workspace", // tenant root: its own id is the workspaceId
  "ConnectorType", // global connector catalog
  "ConnectionSession", // scoped via parent connectionId, no workspaceId column
]);

// Operations that accept a `where` filter and read/write existing rows. `create` and
// `createMany` are handled separately (the workspaceId rides the `data` payload, asserted by
// assertCreateScope below), so they are not part of the where-based assertion.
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

// Read a scalar workspaceId from a value that is either a raw string or a `{ equals: "..." }`
// filter wrapper. Returns undefined for anything else (e.g. `{ in: [...] }`, which is not a
// single-tenant scope and is treated as "not found" -> fail-closed under context).
function readWorkspaceIdValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const eq = (value as Record<string, unknown>)["equals"];
    if (typeof eq === "string") return eq;
  }
  return undefined;
}

// Recursively find a `workspaceId` scope anywhere in a Prisma `where` tree (sec-1 / ts-2).
// Handles:
//   - a top-level `where.workspaceId` (string or `{ equals }`),
//   - conjunctive nesting via `AND` / `OR` / `NOT` in BOTH object and array forms
//     (`AND: [{ id }, { workspaceId }]` and `AND: { workspaceId }`),
//   - a composite-unique `where` (findUnique) whose nested value carries workspaceId,
//     e.g. `where: { id_workspaceId: { id, workspaceId } }`.
// Without recursion a correctly-scoped nested filter would FALSE-THROW under context.
function extractWhereWorkspaceId(where: unknown, depth = 0): string | undefined {
  if (!where || typeof where !== "object") return undefined;
  // Guard against pathological/cyclic args; tenant where-trees are shallow in practice.
  if (depth > 8) return undefined;

  if (Array.isArray(where)) {
    for (const item of where) {
      const found = extractWhereWorkspaceId(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  const obj = where as Record<string, unknown>;

  // Direct hit at this level.
  const direct = readWorkspaceIdValue(obj["workspaceId"]);
  if (direct !== undefined) return direct;

  for (const [key, value] of Object.entries(obj)) {
    if (key === "workspaceId") continue; // already handled (and a non-scalar here is not a scope)
    // Recurse into conjunction operators AND any nested object (covers composite-unique
    // wrappers like `id_workspaceId: { id, workspaceId }`). OR/NOT are included so a scope
    // anywhere in the tree is honored; the cross-workspace check downstream catches a foreign id.
    if (value && typeof value === "object") {
      const found = extractWhereWorkspaceId(value, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

// Operations that write NEW rows via a `data` payload (no `where`). Under context the
// workspaceId on the data MUST equal the active tenant (sec-2): a create that omits it or
// targets another workspace is a tenancy violation. `createMany` carries an array of rows.
const CREATE_OPERATIONS = new Set<string>(["create", "createMany"]);

// Pull the workspaceId out of a single create `data` row (may be a scalar or, for relational
// connects, absent here). Returns the literal value or undefined.
function readCreateRowWorkspaceId(row: unknown): string | undefined {
  if (!row || typeof row !== "object") return undefined;
  const value = (row as Record<string, unknown>)["workspaceId"];
  return typeof value === "string" ? value : undefined;
}

// sec-2: assert create/createMany under context. Every row's `data.workspaceId` (when present)
// must equal the ALS workspaceId. A missing workspaceId is allowed ONLY when the row attaches
// the tenant via a relational `connect` (e.g. `workspace: { connect: { id } }`), which the FK
// + service layer govern; a literal foreign workspaceId always throws.
function assertCreateScope(
  ctx: { workspaceId: string },
  model: string,
  operation: string,
  args: unknown,
): void {
  const data =
    args && typeof args === "object"
      ? (args as Record<string, unknown>)["data"]
      : undefined;
  const rows = Array.isArray(data) ? data : [data];
  for (const row of rows) {
    const found = readCreateRowWorkspaceId(row);
    if (found !== undefined && found !== ctx.workspaceId) {
      throw new Error(
        `Tenancy violation: ${model}.${operation} wrote data.workspaceId=${found} ` +
          `but the active context is workspaceId=${ctx.workspaceId}. Cross-workspace writes are denied.`,
      );
    }
  }
}

function assertTenantScope(
  model: string | undefined,
  operation: string,
  args: unknown,
): void {
  const ctx = getWorkspaceContext();
  // No ambient tenant context (pre-auth lookup, seed, test, global catalog read): exempt.
  if (!ctx) return;
  if (!model || NON_TENANT_MODELS.has(model as Prisma.ModelName)) return;

  if (CREATE_OPERATIONS.has(operation)) {
    assertCreateScope(ctx, model, operation, args);
    return;
  }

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

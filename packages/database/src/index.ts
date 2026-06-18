// @connectai/database public surface.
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

// Billing entitlement: the single predicate gating both the API and the loop,
// plus the kill-switch (isBillingEnabled) that opens the whole product when off.
export { isWorkspaceEntitled, ENTITLED_STATUSES, isBillingEnabled } from "./entitlement.js";

// CON-34 self-host license layer (PR2, CON-51): the I/O seam over @connectai/license
// that both the API and the loop reach for offline-license import + degradation state.
export {
  resolveTrustBundle,
  isLicenseEnforcementArmed,
  importSelfHostLicense,
  loadSelfHostLicenseState,
  bumpClockHighWaterMark,
  loadCapacityUsage,
  evaluateCapacityForResource,
  LICENSE_TRUST_BUNDLE_ENV,
  type ImportLicenseResult,
  type LoadedLicenseState,
} from "./self-host-license.js";

// The ConnectorType catalog (reference data) + its idempotent seeder. Exposed so the seed scripts
// (prisma/seed.ts, prisma/seed-catalog.ts) and the connector-key drift guard share one source of truth.
export { CONNECTOR_CATALOG_ROWS, seedConnectorCatalog } from "./connector-catalog.js";

// F7: the hashed ActionLedgerEntry chain helpers (computeIntegrityHash,
// appendLedgerEntry under the per-workspace advisory lock, the tool-bus
// LedgerPort adapter, and verifyWorkspaceChain).
export * from "./ledger/index.js";

// M1: the raw-SQL embedding helpers (the pgvector vector column is Unsupported,
// so reads/writes go through $queryRaw/$executeRaw, each hand-scoping workspaceId).
export {
  insertEmbedding,
  semanticNeighbors,
  getEmbeddingByChunk,
  EMBEDDING_DIM,
  type InsertEmbeddingArgs,
  type SemanticNeighbor,
} from "./embeddings.js";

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
  "ToolRequest", // public marketing lead-capture; no workspaceId (not tenant-owned)
  "ConnectorRequest", // connector-factory intake; control-plane request metadata, no workspaceId
  "McpOAuthClient", // M2 OAuth client registry; global (registered pre-login, no workspaceId)
  "LocalCredential", // S1 self-host: account-identity keyed to User (itself workspace-scoped),
  // looked up pre-auth by login email exactly like the User lookup; no workspaceId column
  "SelfHostLicense", // CON-34: deployment-scoped license (one per instance), control-plane only, no workspaceId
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

// cf-0 (security): decide whether a Prisma `where` is *guaranteed* workspace-scoped to W,
// honoring boolean-operator SEMANTICS rather than "find any workspaceId anywhere".
//
// A `where` is "scoped to W" iff it GUARANTEES every matched row has `workspaceId === W`:
//   - Direct: `where.workspaceId === W` (string or `{ equals: W }`), or a composite-unique
//     wrapper like `where.id_workspaceId.workspaceId === W`.
//   - AND (object or array): scoped to W if ANY sub-clause is scoped to W (AND narrows the set,
//     so a single scoped conjunct constrains every matched row to W).
//   - OR (array): scoped to W ONLY IF EVERY element is itself scoped to W (OR is a UNION, so an
//     unscoped branch widens the result to other tenants). Any unscoped element -> NOT scoped.
//   - NOT: never contributes POSITIVE scoping. `NOT: { workspaceId: W }` is the OPPOSITE of
//     scoping (it excludes W), so the NOT subtree is not searched for positive scope at all.
//
// Returns true iff the where guarantees workspace W. The guard then fails-closed (throws) when
// this is false under an ambient context. Replaces the old "first workspaceId wins" recursion,
// which leaked: `OR: [{ workspaceId: W }, { id: 'x' }]` returned W and passed, but the second
// OR branch is unscoped and unions in another tenant's rows.
function isScopedToWorkspace(where: unknown, w: string, depth = 0): boolean {
  if (!where || typeof where !== "object") return false;
  // Guard against pathological/cyclic args; tenant where-trees are shallow in practice.
  if (depth > 8) return false;

  // An array in a positive position (e.g. an `AND`/`OR` array, or the top-level array form)
  // is handled by its parent operator; a bare array here is not a scope.
  if (Array.isArray(where)) return false;

  const obj = where as Record<string, unknown>;

  // 1. Direct workspaceId at this level (string or `{ equals }`) scoped to exactly W.
  const direct = readWorkspaceIdValue(obj["workspaceId"]);
  if (direct === w) return true;

  // 2. AND narrows: scoped if ANY conjunct is scoped to W. `AND` is either an array of clauses
  //    or a single clause object.
  const and = obj["AND"];
  if (and !== undefined) {
    const clauses = Array.isArray(and) ? and : [and];
    if (clauses.some((c) => isScopedToWorkspace(c, w, depth + 1))) return true;
  }

  // 3. OR widens (UNION): scoped ONLY IF the OR is a non-empty array AND EVERY element is itself
  //    scoped to W. An empty OR matches nothing in Prisma but we treat it conservatively as not a
  //    positive scope (fail-closed); a single unscoped branch disqualifies the whole OR.
  const or = obj["OR"];
  if (Array.isArray(or) && or.length > 0) {
    if (or.every((c) => isScopedToWorkspace(c, w, depth + 1))) return true;
  }

  // 4. NOT is deliberately NOT searched: a workspaceId under NOT is negative (it excludes rows),
  //    never positive scoping. `NOT: { workspaceId: W }` must not count as scoping to W.

  // 5. Composite-unique wrapper: a nested object whose own value carries the workspaceId scope,
  //    e.g. `id_workspaceId: { id, workspaceId: W }`. These are plain conjunctive unique keys
  //    (an AND of their fields), so a nested scope guarantees W. Skip the boolean operators
  //    (handled above) and any workspaceId key (handled at this level).
  for (const [key, value] of Object.entries(obj)) {
    if (key === "workspaceId" || key === "AND" || key === "OR" || key === "NOT") {
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (isScopedToWorkspace(value, w, depth + 1)) return true;
    }
  }

  return false;
}

// Best-effort: surface a single foreign workspaceId for a precise "cross-workspace denied"
// message. Returns a workspaceId W (W !== ctx) iff the where is unambiguously scoped to that one
// foreign workspace under the SAME boolean semantics as isScopedToWorkspace, but with W as a free
// variable. Used ONLY to choose the error wording (cross-workspace vs missing-filter); the
// security decision is isScopedToWorkspace(ctx). Returns undefined when the where carries no
// single positive scope (e.g. an unscoped OR branch, or no workspaceId at all).
function findScopedWorkspaceId(where: unknown, depth = 0): string | undefined {
  if (!where || typeof where !== "object" || Array.isArray(where)) return undefined;
  if (depth > 8) return undefined;

  const obj = where as Record<string, unknown>;

  const direct = readWorkspaceIdValue(obj["workspaceId"]);
  if (direct !== undefined) return direct;

  const and = obj["AND"];
  if (and !== undefined) {
    const clauses = Array.isArray(and) ? and : [and];
    for (const c of clauses) {
      const w = findScopedWorkspaceId(c, depth + 1);
      if (w !== undefined) return w;
    }
  }

  // OR contributes a single workspace only when every branch agrees on the same one.
  const or = obj["OR"];
  if (Array.isArray(or) && or.length > 0) {
    const branchWs = or.map((c) => findScopedWorkspaceId(c, depth + 1));
    if (branchWs.every((w) => w !== undefined && w === branchWs[0])) {
      return branchWs[0];
    }
  }

  for (const [key, value] of Object.entries(obj)) {
    if (key === "workspaceId" || key === "AND" || key === "OR" || key === "NOT") {
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const w = findScopedWorkspaceId(value, depth + 1);
      if (w !== undefined) return w;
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
  // cf-0: the where is allowed ONLY IF it GUARANTEES every matched row is in ctx.workspaceId,
  // honoring AND/OR/NOT semantics (an unscoped OR branch widens to other tenants -> denied).
  if (isScopedToWorkspace(where, ctx.workspaceId)) return;

  // Not scoped to ctx: choose a precise message. If the where is unambiguously scoped to a single
  // FOREIGN workspace, name it (cross-workspace). Otherwise it lacks a guaranteed scope (missing
  // filter, or a widening/partial OR) -> default-deny.
  const foreign = findScopedWorkspaceId(where);
  if (foreign !== undefined && foreign !== ctx.workspaceId) {
    throw new Error(
      `Tenancy violation: ${model}.${operation} filtered by workspaceId=${foreign} ` +
        `but the active context is workspaceId=${ctx.workspaceId}. Cross-workspace access is denied.`,
    );
  }
  throw new Error(
    `Tenancy violation: ${model}.${operation} ran inside a workspace context ` +
      `(workspaceId=${ctx.workspaceId}) without a where guaranteed to scope every row to ` +
      `workspaceId=${ctx.workspaceId} (SR-2 default-deny). A bare query, or an OR/NOT that ` +
      `does not constrain every matched row to the active workspace, is denied.`,
  );
}

/**
 * Build a fresh, $extends-wrapped Prisma client carrying the SAME tenancy backstop
 * (assertTenantScope) and observing the SAME runWithWorkspace ALS context.
 *
 * cf-1 (test reliability): pass `databaseUrl` to bind the client to an explicit datasource URL
 * WITHOUT touching the process-wide `globalThis.__connectaiPrisma` singleton. Integration tests
 * stand up their own throwaway container and build their own client via this factory, so two
 * test files running in one process (vitest singleFork) no longer race to bind the shared
 * singleton to whichever DATABASE_URL their beforeAll set first. The extension is identical to
 * the one on the exported `prisma`, so the guard + ALS behave exactly the same on factory clients.
 *
 * When `databaseUrl` is omitted the client uses the schema's `env("DATABASE_URL")` as usual.
 */
export function createPrismaClient(databaseUrl?: string): PrismaClient {
  const base =
    databaseUrl !== undefined
      ? new PrismaClient({ datasourceUrl: databaseUrl })
      : new PrismaClient();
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
  var __connectaiPrisma: PrismaClient | undefined;
}

// Singleton: reuse one client across hot reloads / module re-evaluation. NOTE: tests that need a
// client bound to a specific (throwaway) datasource MUST use createPrismaClient(url) instead of
// this global, so they never bind/clobber the shared singleton (cf-1).
export const prisma: PrismaClient =
  globalThis.__connectaiPrisma ?? createPrismaClient();

if (process.env["NODE_ENV"] !== "production") {
  globalThis.__connectaiPrisma = prisma;
}

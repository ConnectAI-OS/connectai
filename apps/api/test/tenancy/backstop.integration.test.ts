// Integration: prove the @connectai/database $extends tenancy backstop actually FIRES end to end
// (cor-0). The cross-workspace.integration.test only hits the Workspace model, which is exempt
// (NON_TENANT_MODELS), so the backstop is never exercised there. This test drives a TENANT model
// (User) under an ambient workspace context and asserts:
//   1. a query with NO where.workspaceId THROWS the tenancy violation (SR-2 default-deny),
//   2. a query scoped to the active workspace does NOT throw,
//   3. a query scoped to a DIFFERENT workspace throws (cross-workspace denied),
//   4. a nested AND-scoped filter does NOT throw (where-recursion, sec-1 / ts-2),
//   5. a composite-unique findUnique whose nested value carries workspaceId does NOT throw,
//   6. a create whose data.workspaceId is foreign THROWS (create-side assertion, sec-2).
//
// Runs against a real throwaway pgvector container + Prisma so the assertion runs inside the
// genuine $extends query pipeline, not a hand-rolled callback.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const CONTAINER_NAME = `connectai-f1-backstop-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55433; // distinct from the cross-workspace test's 55432
const PG_PASSWORD = "postgres";
const DB_URL = `postgresql://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let workspaceAId: string;
let workspaceBId: string;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) {
        throw new Error("Postgres did not become ready within 60s");
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=${PG_PASSWORD} -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["NODE_ENV"] = "test";

  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );

  // cf-1: build our OWN client bound to THIS test's throwaway DB via the factory, instead of the
  // process-wide singleton. Under vitest singleFork both integration files share one process; the
  // singleton would bind whichever file's beforeAll set DATABASE_URL first, leaving the other file
  // pointed at the wrong/disconnected client. The factory client carries the same $extends tenancy
  // guard + runWithWorkspace ALS, so the backstop fires identically.
  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;

  // Seed two workspaces + a user in A. These pre-auth writes run with NO ambient context, so the
  // backstop exempts them ("context present" gate).
  const wsA = await prisma.workspace.create({ data: { name: "Workspace A" } });
  const wsB = await prisma.workspace.create({ data: { name: "Workspace B" } });
  workspaceAId = wsA.id;
  workspaceBId = wsB.id;
  await prisma.user.create({
    data: { workspaceId: wsA.id, authSubjectId: "backstop-A", email: "a@example.com" },
  });
});

afterAll(async () => {
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

// Run `fn` INSIDE the ALS scope AND await it there, so the $extends query interceptor (which
// runs when the PrismaPromise is awaited) observes the ambient context. A non-awaiting
// `runWithWorkspace(ws, () => prisma...())` would build the promise inside the scope but execute
// the interceptor after the scope exited (the classic ALS-across-lazy-promise gotcha); awaiting
// inside keeps the async continuation bound to the store.
function withWs<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  return runWithWorkspace(workspaceId, async () => await fn());
}

describe("tenancy backstop fires under ambient context (cor-0)", () => {
  it("THROWS when a tenant-model query omits where.workspaceId", async () => {
    await expect(
      withWs(workspaceAId, () => prisma.user.findMany({ where: {} })),
    ).rejects.toThrow(/Tenancy violation/);
  });

  it("THROWS when a tenant-model query has no where at all", async () => {
    await expect(
      withWs(workspaceAId, () => prisma.user.findMany()),
    ).rejects.toThrow(/Tenancy violation/);
  });

  it("does NOT throw when scoped to the active workspace", async () => {
    const rows = await withWs(workspaceAId, () =>
      prisma.user.findMany({ where: { workspaceId: workspaceAId } }),
    );
    expect(rows.length).toBe(1);
  });

  it("THROWS when scoped to a DIFFERENT (cross) workspace", async () => {
    await expect(
      withWs(workspaceAId, () =>
        prisma.user.findMany({ where: { workspaceId: workspaceBId } }),
      ),
    ).rejects.toThrow(/Cross-workspace access is denied/);
  });

  it("does NOT throw for a nested AND-scoped filter (where-recursion, sec-1)", async () => {
    const rows = await withWs(workspaceAId, () =>
      prisma.user.findMany({
        where: { AND: [{ email: "a@example.com" }, { workspaceId: workspaceAId }] },
      }),
    );
    expect(rows.length).toBe(1);
  });

  it("does NOT throw for a composite-unique findUnique carrying workspaceId (sec-1)", async () => {
    const users = await withWs(workspaceAId, () =>
      prisma.user.findMany({ where: { workspaceId: workspaceAId } }),
    );
    const userId = users[0]!.id;
    const row = await withWs(workspaceAId, () =>
      prisma.user.findUnique({
        where: { id_workspaceId: { id: userId, workspaceId: workspaceAId } },
      }),
    );
    expect(row?.id).toBe(userId);
  });

  // cf-0 (security): OR is a UNION, so an unscoped OR branch widens to other tenants. The where
  // is scoped ONLY IF every branch is scoped to the active workspace.
  it("THROWS for OR with one scoped + one UNSCOPED branch (OR-union leak, cf-0)", async () => {
    await expect(
      withWs(workspaceAId, () =>
        prisma.user.findMany({
          where: { OR: [{ workspaceId: workspaceAId }, { id: "some-other-id" }] },
        }),
      ),
    ).rejects.toThrow(/Tenancy violation/);
  });

  it("does NOT throw for OR where EVERY branch is scoped to the active workspace (cf-0)", async () => {
    const rows = await withWs(workspaceAId, () =>
      prisma.user.findMany({
        where: {
          OR: [
            { workspaceId: workspaceAId, email: "a@example.com" },
            { workspaceId: workspaceAId, email: "nobody@example.com" },
          ],
        },
      }),
    );
    expect(rows.length).toBe(1);
  });

  // cf-0: a workspaceId under NOT is NEGATIVE (it excludes that tenant), never positive scoping.
  it("THROWS for NOT: { workspaceId } with no positive scope (NOT is not scoping, cf-0)", async () => {
    await expect(
      withWs(workspaceAId, () =>
        prisma.user.findMany({ where: { NOT: { workspaceId: workspaceAId } } }),
      ),
    ).rejects.toThrow(/Tenancy violation/);
  });

  it("does NOT throw for AND: [{ id }, { workspaceId }] (AND narrows, cf-0)", async () => {
    const users = await withWs(workspaceAId, () =>
      prisma.user.findMany({ where: { workspaceId: workspaceAId } }),
    );
    const userId = users[0]!.id;
    const rows = await withWs(workspaceAId, () =>
      prisma.user.findMany({
        where: { AND: [{ id: userId }, { workspaceId: workspaceAId }] },
      }),
    );
    expect(rows.length).toBe(1);
  });

  it("THROWS when a create writes a foreign data.workspaceId (create-side, sec-2)", async () => {
    await expect(
      withWs(workspaceAId, () =>
        prisma.user.create({
          data: { workspaceId: workspaceBId, authSubjectId: "x", email: "x@example.com" },
        }),
      ),
    ).rejects.toThrow(/Cross-workspace writes are denied/);
  });
});

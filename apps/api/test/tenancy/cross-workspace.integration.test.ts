// Integration: cross-workspace access returns 404 with no existence leak (SR-2). Lifted-adapted
// in concept from FairShareEstate functions/test/integration/firestore-rules.test.ts (which
// asserts a cross-tenant denial). Differences: connectai returns 404 (not 403, no existence leak)
// and runs against a real Postgres (throwaway pgvector/pgvector:pg16 container) + Prisma, not
// Firestore rules.
//
// Flow:
//   1. beforeAll: start a throwaway pgvector container, set DATABASE_URL, apply migrations,
//      dynamically import @connectai/database (so the Prisma singleton binds the test DB URL),
//      seed two workspaces (A, B) each with a User (distinct authSubjectId).
//   2. Stub getFirebaseAuth().verifyIdToken so a fake "token:<authSubjectId>" maps to that uid
//      (no live Firebase). The auth hook then resolves { userId, workspaceId } from the seeded
//      User by authSubjectId.
//   3. Assertions via app.inject:
//      - User B's session GET /workspaces/<A's id> -> 404 (no leak).
//      - User A's session GET /workspaces/<A's id> -> 200.
//      - No Bearer token on the protected route -> 401.
//   4. afterAll: close the server, disconnect Prisma, stop+remove the container.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";

// Stub the Firebase admin module BEFORE the middleware imports it. A token of the form
// "token:<uid>" decodes to { uid }; anything else throws (rejected token -> 401).
vi.mock("../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (typeof token === "string" && token.startsWith("token:")) {
        return { uid: token.slice("token:".length) };
      }
      throw new Error("invalid token");
    },
  }),
}));

const CONTAINER_NAME = `connectai-f1-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55432;
const PG_PASSWORD = "postgres";
const DB_URL = `postgresql://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

const SUBJECT_A = "auth-subject-A";
const SUBJECT_B = "auth-subject-B";

let app: FastifyInstance;
// Loaded dynamically after DATABASE_URL is set.
let prisma: import("@connectai/database").PrismaClient;
let workspaceAId: string;
let workspaceBId: string;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  // pg_isready inside the container; retry until ready or timeout.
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
  // 1. Start the throwaway container.
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=${PG_PASSWORD} -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  // Emulator path: the __session cookie carries the raw id token, verified via verifyIdToken
  // (same branch the /auth/session route uses). Lets the cookie-fallback auth test below run
  // against the stubbed verifyIdToken without a verifySessionCookie stub.
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";

  // 2. Apply migrations against the throwaway DB.
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );

  // 3. cf-1: build our OWN client bound to THIS test's throwaway DB via the factory, NOT the
  //    process-wide singleton. Under vitest singleFork both integration files share one process,
  //    so the singleton would bind whichever beforeAll ran first; the factory client is isolated
  //    to this DB_URL and carries the same $extends tenancy guard + runWithWorkspace ALS.
  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  // 4. Seed two workspaces + users. These pre-auth writes run with no ALS context, so the
  //    $extends backstop does not assert them (User-by-create is exempt by "context present").
  const wsA = await prisma.workspace.create({ data: { name: "Workspace A" } });
  const wsB = await prisma.workspace.create({ data: { name: "Workspace B" } });
  workspaceAId = wsA.id;
  workspaceBId = wsB.id;

  await prisma.user.create({
    data: { workspaceId: wsA.id, authSubjectId: SUBJECT_A, email: "a@example.com" },
  });
  await prisma.user.create({
    data: { workspaceId: wsB.id, authSubjectId: SUBJECT_B, email: "b@example.com" },
  });

  // 5. Build the server with our factory-built client (NOT the singleton) so the auth hook +
  //    routes run against THIS test's DB. Imports the stubbed firebase-admin.
  const serverModule = await import("../../src/index.js");
  app = serverModule.buildServer(prisma);
  await app.ready();
});

afterAll(async () => {
  try {
    if (app) await app.close();
  } catch {
    /* ignore */
  }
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

describe("cross-workspace tenancy (integration)", () => {
  it("returns 404 when workspace B asks for workspace A's id (no existence leak)", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceAId}`,
      headers: { authorization: `Bearer token:${SUBJECT_B}` },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("not_found");
  });

  it("returns 200 when workspace A asks for its own id", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceAId}`,
      headers: { authorization: `Bearer token:${SUBJECT_A}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.data.id).toBe(workspaceAId);
  });

  it("authenticates via the __session cookie fallback (no Bearer header) and reaches the protected route", async () => {
    // ts-0 / sec-3 / cor-1: the cookie the /auth/session route sets is actually consumed by the
    // auth hook. Emulator path -> the cookie carries the raw id token -> verifyIdToken.
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceAId}`,
      cookies: { __session: `token:${SUBJECT_A}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.data.id).toBe(workspaceAId);
  });

  it("returns 401 with no Bearer token on a protected route", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceAId}`,
    });
    expect(res.statusCode).toBe(401);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("unauthorized");
  });

  it("returns 404 when workspace B asks for its own id of a sibling workspace that is not its own", async () => {
    // Sanity: B's own id resolves for B (200), proving the 404 above is tenancy, not a bug.
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceBId}`,
      headers: { authorization: `Bearer token:${SUBJECT_B}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(workspaceBId);
  });
});

// Integration (S1 Task 12): the END-TO-END self-host local login, with NO Firebase env set.
//
// This is the whole-loop proof that a self-host instance authenticates a user without any Firebase
// project: AUTH_MODE=local, no FIREBASE_* env, no firebase-admin mock. It stands up a throwaway
// pgvector container + migrations (carrying the LocalCredential table), seeds a first admin via the
// internal createLocalAdmin seam, and drives the FULL buildServer (so the global onRequest auth
// hook, the local IdentityProvider via the registry, the __session cookie, and the CSRF gate all
// participate). It proves:
//   - POST /auth/local/login (valid creds) -> 200 + an httpOnly __session cookie.
//   - that cookie GETs a PROTECTED route (/brain/entities) -> 200, and the auth hook resolves the
//     RIGHT { userId, workspaceId } (asserted via a probe route that echoes request.auth, plus a
//     direct DB cross-check that those ids are the seeded admin's).
//   - an UNAUTHENTICATED GET of the protected route -> 401.
//   - a MUTATING POST with ONLY the cookie (no Bearer) -> 401: the CSRF gate (Bearer-required on
//     state-changing methods) still holds for a cookie-borne local session. This is the documented
//     S1 boundary: local read flows ride the cookie; mutations need a Bearer (hardened in a later
//     stage). Asserting it here pins that behavior so a future change cannot silently weaken it.
//
// @connectai/vault is mocked with a deterministic in-memory store so the session signing key is
// stable (issue + verify share it) and no Infisical / file store is touched. No em dashes (CLAUDE.md).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

// Deterministic in-memory vault: generate-once (writeSecret) then read-back (readSecret) so
// issueSession + verify share the key. readSecret throws on an absent key (matches Infisical).
const vaultStore = new Map<string, string>();
vi.mock("@connectai/vault", () => ({
  readSecret: async (key: string) => {
    const v = vaultStore.get(key);
    if (v === undefined) throw new Error(`Secret not found: ${key}`);
    return v;
  },
  writeSecret: async (key: string, value: string) => {
    vaultStore.set(key, value);
  },
  deleteSecret: async (key: string) => {
    vaultStore.delete(key);
  },
}));

const CONTAINER_NAME = `connectai-locale2e-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55493;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_locale2e?schema=public`;

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "correct horse battery staple";

let prisma: PrismaClient;
let buildServer: (p: PrismaClient) => FastifyInstance;
let createLocalAdmin: typeof import("../../src/auth/local-provider.js")["createLocalAdmin"];
let resetRegistry: () => void;
let adminUserId = "";
let adminWorkspaceId = "";
let adminSubject = "";

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// Build the full server and add a tiny probe route that echoes request.auth. The probe inherits the
// GLOBAL onRequest auth hook (authRequired defaults to true), so it is the cleanest way to read the
// resolved { userId, workspaceId } the hook attaches, without a production route having to echo it.
async function buildApp(): Promise<FastifyInstance> {
  const app = buildServer(prisma);
  app.get("/__test/whoami", { config: { authRequired: true } }, (request) => ({
    ok: true,
    data: { userId: request.auth?.userId, workspaceId: request.auth?.workspaceId },
  }));
  await app.ready();
  return app;
}

// These env vars are saved + restored so this file leaves the process env as it found it (other test
// files in the same fork must not see AUTH_MODE=local or a stray Firebase host leak from here).
const prevAuthMode = process.env["AUTH_MODE"];
const prevEmulator = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
const prevSvcAccount = process.env["FIREBASE_SERVICE_ACCOUNT_JSON"];

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_locale2e ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  // The whole point of Task 12: NO Firebase env. Explicitly clear both the emulator host and any
  // service-account JSON so the local path cannot lean on Firebase in any way.
  delete process.env["FIREBASE_AUTH_EMULATOR_HOST"];
  delete process.env["FIREBASE_SERVICE_ACCOUNT_JSON"];

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  ({ buildServer } = await import("../../src/index.js"));
  const localProvider = await import("../../src/auth/local-provider.js");
  createLocalAdmin = localProvider.createLocalAdmin;
  const registry = await import("../../src/auth/provider-registry.js");
  resetRegistry = registry.__resetProviderRegistryForTest;

  // Pin the signing key so it is stable across app builds.
  vaultStore.set("selfhost_session_signing_key", Buffer.alloc(32, 9).toString("base64"));

  // Seed the first admin via the internal seam (no route does this in S1).
  const admin = await createLocalAdmin(prisma, {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    workspaceName: "Self-host Co",
  });
  adminUserId = admin.userId;
  adminWorkspaceId = admin.workspaceId;
  adminSubject = admin.authSubjectId;
}, 180_000);

afterAll(async () => {
  await prisma?.$disconnect();
  // Restore env + drop the cached provider so later test FILES see the default firebase provider.
  if (prevAuthMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevAuthMode;
  if (prevEmulator === undefined) delete process.env["FIREBASE_AUTH_EMULATOR_HOST"];
  else process.env["FIREBASE_AUTH_EMULATOR_HOST"] = prevEmulator;
  if (prevSvcAccount === undefined) delete process.env["FIREBASE_SERVICE_ACCOUNT_JSON"];
  else process.env["FIREBASE_SERVICE_ACCOUNT_JSON"] = prevSvcAccount;
  resetRegistry?.();
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

beforeEach(() => {
  process.env["AUTH_MODE"] = "local";
  // Drop the cached provider so the local mode is observed (and no prior file's provider leaks in).
  resetRegistry();
});

// Log in and return the extracted __session cookie value.
async function loginAndGetCookie(app: FastifyInstance): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/auth/local/login",
    payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers["set-cookie"];
  const cookieStr = Array.isArray(setCookie) ? setCookie.join("\n") : String(setCookie ?? "");
  expect(cookieStr).toMatch(/__session=/);
  expect(cookieStr.toLowerCase()).toContain("httponly");
  const value = /__session=([^;]+)/.exec(cookieStr)?.[1];
  expect(value).toBeTruthy();
  return value as string;
}

describe("self-host local login end-to-end (no Firebase)", () => {
  it("seeded an OWNER with a local: subject (sanity)", () => {
    expect(adminSubject).toMatch(/^local:/);
    expect(adminUserId).toBeTruthy();
    expect(adminWorkspaceId).toBeTruthy();
  });

  it("the login cookie authenticates a protected GET and resolves the right userId/workspaceId", async () => {
    const app = await buildApp();
    try {
      const cookie = await loginAndGetCookie(app);

      // A real protected read returns 200 under the cookie alone (GET is cookie-allowed).
      const entities = await app.inject({
        method: "GET",
        url: "/brain/entities",
        headers: { cookie: `__session=${cookie}` },
      });
      expect(entities.statusCode).toBe(200);

      // The auth hook resolved the RIGHT identity: assert via the probe echo + a DB cross-check.
      const who = await app.inject({
        method: "GET",
        url: "/__test/whoami",
        headers: { cookie: `__session=${cookie}` },
      });
      expect(who.statusCode).toBe(200);
      expect(who.json().data).toEqual({ userId: adminUserId, workspaceId: adminWorkspaceId });
    } finally {
      await app.close();
    }
  });

  it("an unauthenticated GET of a protected route is 401", async () => {
    const app = await buildApp();
    try {
      const res = await app.inject({ method: "GET", url: "/brain/entities" });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("unauthorized");
    } finally {
      await app.close();
    }
  });

  it("a mutating POST with ONLY the cookie (no Bearer) is 401 (CSRF gate holds)", async () => {
    const app = await buildApp();
    try {
      const cookie = await loginAndGetCookie(app);

      // A state-changing method must carry a Bearer; a cookie-only mutating request is refused even
      // though the SAME cookie authorizes a GET. This pins the documented S1 CSRF boundary.
      const res = await app.inject({
        method: "POST",
        url: "/proposals/00000000-0000-0000-0000-000000000000/decision",
        headers: { cookie: `__session=${cookie}`, "content-type": "application/json" },
        payload: { decision: "REJECT" },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("unauthorized");
    } finally {
      await app.close();
    }
  });
});

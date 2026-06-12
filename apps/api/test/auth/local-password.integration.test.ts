// Integration: POST /auth/local/password (S9 / TASK-21), the self-host (AUTH_MODE=local) admin
// password change, the day-2 "config is not write-once" runtime proof. Stands up a throwaway
// pgvector container + migrations (carrying LocalCredential), seeds a first admin via the internal
// createLocalAdmin seam, logs in to obtain the __session cookie, and drives the route via
// app.inject against the full buildServer (so the onRequest auth hook + the local IdentityProvider
// participate end to end). Proves:
//   - authed + correct currentPassword + valid newPassword -> 200; the OLD password no longer logs
//     in (401), the NEW one does (200), and the stored hash changed (the runtime change took
//     effect without a rebuild).
//   - authed + WRONG currentPassword -> 403 current_password_incorrect (S9 review race-1/race-2: a
//     DISTINCT non-401 status so the console does not treat it as a session failure); hash unchanged.
//   - too-short newPassword (< 8) -> 400 validation_failed.
//   - unauthenticated (no cookie) -> 401 (the auth hook gates it; the ONLY 401 this route emits).
//   - AUTH_MODE=firebase -> 404 not_found (password change disabled outside local mode).
//   - repeated wrong-current attempts for the same user -> 429 (per-user throttle).
//
// @connectai/vault is mocked with a deterministic in-memory store so the session signing key is
// stable and no Infisical / file store is touched. No em dashes (CLAUDE.md).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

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

const CONTAINER_NAME = `connectai-localpw-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55494;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_localpw?schema=public`;

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "correct horse battery staple";
const NEW_PASSWORD = "a brand new much longer secret";

// The console is cookie-only, so a mutating POST authenticates via the cookie ONLY when its Origin
// is in the web-origin allowlist (the local-mode same-origin CSRF gate). webOrigins() defaults to
// http://localhost:5173 in test, so send that Origin on the password-change POSTs.
const ORIGIN = "http://localhost:5173";
const authedHeaders = (cookie: string | null) => ({
  cookie: `__session=${cookie}`,
  origin: ORIGIN,
});

let prisma: PrismaClient;
let buildServer: (p: PrismaClient) => FastifyInstance;
let createLocalAdmin: typeof import("../../src/auth/local-provider.js")["createLocalAdmin"];
let resetThrottle: () => void;
let resetRegistry: () => void;
let adminUserId = "";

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

function buildApp(): FastifyInstance {
  return buildServer(prisma);
}

// Log in with the given password and return the raw __session cookie value (or null on failure).
async function loginCookie(app: FastifyInstance, email: string, password: string): Promise<string | null> {
  const res = await app.inject({
    method: "POST",
    url: "/auth/local/login",
    payload: { email, password },
  });
  if (res.statusCode !== 200) return null;
  const setCookie = res.headers["set-cookie"];
  const cookieStr = Array.isArray(setCookie) ? setCookie.join("\n") : String(setCookie ?? "");
  return /__session=([^;]+)/.exec(cookieStr)?.[1] ?? null;
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_localpw ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  // The emulator flag makes the session cookie `secure:false` so app.inject's cookie jar can read
  // it over http.
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  ({ buildServer } = await import("../../src/index.js"));
  const localProvider = await import("../../src/auth/local-provider.js");
  createLocalAdmin = localProvider.createLocalAdmin;
  const loginRoute = await import("../../src/routes/auth/local-login.js");
  const pwRoute = await import("../../src/routes/auth/local-password.js");
  const registry = await import("../../src/auth/provider-registry.js");
  resetRegistry = registry.__resetProviderRegistryForTest;
  // Reset both throttles between tests (login + password-change share the pattern).
  resetThrottle = () => {
    loginRoute.__resetLocalLoginThrottleForTest();
    pwRoute.__resetLocalPasswordThrottleForTest();
  };

  // Pin the signing key so it is stable across app builds.
  vaultStore.set("selfhost_session_signing_key", Buffer.alloc(32, 7).toString("base64"));

  const admin = await createLocalAdmin(prisma, {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    workspaceName: "Self-host Co",
  });
  adminUserId = admin.userId;
}, 180_000);

const prevMode = process.env["AUTH_MODE"];

afterAll(async () => {
  await prisma?.$disconnect();
  if (prevMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevMode;
  resetRegistry();
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

// Re-seed the admin's password back to ADMIN_PASSWORD before each test so a test that mutates it
// (the success test) does not contaminate the others. The hash is rewritten directly.
beforeEach(async () => {
  process.env["AUTH_MODE"] = "local";
  resetThrottle();
  resetRegistry();
  const localProvider = await import("../../src/auth/local-provider.js");
  const passwordHash = await localProvider.hashPassword(ADMIN_PASSWORD);
  await prisma.localCredential.update({ where: { userId: adminUserId }, data: { passwordHash } });
});

afterEach(() => {
  vi.restoreAllMocks();
  resetThrottle();
});

function restoreMode() {
  if (prevMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevMode;
}

describe("POST /auth/local/password (AUTH_MODE=local)", () => {
  it("changes the password: old no longer logs in, new does, hash changed (runtime change)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const cookie = await loginCookie(app, ADMIN_EMAIL, ADMIN_PASSWORD);
      expect(cookie).toBeTruthy();

      const before = await prisma.localCredential.findUnique({
        where: { userId: adminUserId },
        select: { passwordHash: true },
      });

      const res = await app.inject({
        method: "POST",
        url: "/auth/local/password",
        headers: authedHeaders(cookie),
        payload: { currentPassword: ADMIN_PASSWORD, newPassword: NEW_PASSWORD },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().ok).toBe(true);

      // The stored hash changed (a real persisted runtime change).
      const after = await prisma.localCredential.findUnique({
        where: { userId: adminUserId },
        select: { passwordHash: true },
      });
      expect(after?.passwordHash).not.toBe(before?.passwordHash);

      // The OLD password no longer authenticates, the NEW one does (no rebuild needed).
      const oldLogin = await app.inject({
        method: "POST",
        url: "/auth/local/login",
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(oldLogin.statusCode).toBe(401);

      const newLogin = await app.inject({
        method: "POST",
        url: "/auth/local/login",
        payload: { email: ADMIN_EMAIL, password: NEW_PASSWORD },
      });
      expect(newLogin.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("rejects a wrong current password with a DISTINCT 403 current_password_incorrect (NOT 401); hash unchanged", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const cookie = await loginCookie(app, ADMIN_EMAIL, ADMIN_PASSWORD);
      const before = await prisma.localCredential.findUnique({
        where: { userId: adminUserId },
        select: { passwordHash: true },
      });

      const res = await app.inject({
        method: "POST",
        url: "/auth/local/password",
        headers: authedHeaders(cookie),
        payload: { currentPassword: "not the password", newPassword: NEW_PASSWORD },
      });
      // S9 review race-1/race-2: an authenticated caller with a wrong current password gets a DISTINCT
      // non-401 status so the console does NOT redirect to /login or retry (which would double the
      // argon2 verify + the throttle counter). The caller is authenticated, so learning that THEIR
      // OWN current password was wrong is not a factor leak.
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("current_password_incorrect");

      const after = await prisma.localCredential.findUnique({
        where: { userId: adminUserId },
        select: { passwordHash: true },
      });
      expect(after?.passwordHash).toBe(before?.passwordHash);
    } finally {
      await app.close();
    }
  });

  it("rejects a too-short new password with 400 validation_failed", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const cookie = await loginCookie(app, ADMIN_EMAIL, ADMIN_PASSWORD);
      const res = await app.inject({
        method: "POST",
        url: "/auth/local/password",
        headers: authedHeaders(cookie),
        payload: { currentPassword: ADMIN_PASSWORD, newPassword: "short" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("validation_failed");
    } finally {
      await app.close();
    }
  });

  it("rejects an unauthenticated request with 401 (the auth hook gates it)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/auth/local/password",
        payload: { currentPassword: ADMIN_PASSWORD, newPassword: NEW_PASSWORD },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("unauthorized");
    } finally {
      await app.close();
    }
  });

  it("throttles to 429 after repeated wrong-current attempts for the same user", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const cookie = await loginCookie(app, ADMIN_EMAIL, ADMIN_PASSWORD);
      let last = 0;
      for (let i = 0; i < 12; i++) {
        const res = await app.inject({
          method: "POST",
          url: "/auth/local/password",
          headers: authedHeaders(cookie),
          payload: { currentPassword: "wrong-current", newPassword: NEW_PASSWORD },
        });
        last = res.statusCode;
        if (res.statusCode === 429) break;
      }
      expect(last).toBe(429);
    } finally {
      await app.close();
    }
  });
});

describe("POST /auth/local/password (AUTH_MODE=firebase) is disabled", () => {
  it("returns 404 not_found in firebase mode", async () => {
    process.env["AUTH_MODE"] = "firebase";
    resetRegistry();
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/auth/local/password",
        payload: { currentPassword: ADMIN_PASSWORD, newPassword: NEW_PASSWORD },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe("not_found");
    } finally {
      await app.close();
      restoreMode();
    }
  });
});

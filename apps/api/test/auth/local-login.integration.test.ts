// Integration: POST /auth/local/login (S1 Task 8), the self-host (AUTH_MODE=local) password login.
// Stands up a throwaway pgvector container + migrations (carrying the LocalCredential table), seeds
// a first admin via the internal createLocalAdmin seam, and drives the route via app.inject against
// the full buildServer (so the onRequest auth hook, the local IdentityProvider, and the __session
// cookie all participate end to end). Proves:
//   - valid email+password -> 200 + an httpOnly __session cookie; that cookie then authenticates a
//     subsequent GET (the local session JWT verifies through the seam).
//   - wrong password -> 401 generic (no factor leak).
//   - unknown email -> 401 (same shape; a dummy argon2 verify runs to avoid a timing oracle).
//   - AUTH_MODE=firebase -> 404 not_found (local login disabled outside local mode).
//   - N failed attempts within the window -> 429 rate_limited (per-email in-memory throttle).
//
// @connectai/vault is mocked with a deterministic in-memory store so the session signing key is
// stable and no Infisical / file store is touched. No em dashes (CLAUDE.md).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

// Deterministic in-memory vault: the signing key is generated once (writeSecret) then read back
// (readSecret) so issue + verify share it. readSecret throws on an absent key (matches Infisical).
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

const CONTAINER_NAME = `connectai-locallogin-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55492;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_locallogin?schema=public`;

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "correct horse battery staple";

let prisma: PrismaClient;
let buildServer: (p: PrismaClient) => FastifyInstance;
let createLocalAdmin: typeof import("../../src/auth/local-provider.js")["createLocalAdmin"];
let resetThrottle: () => void;
let resetRegistry: () => void;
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

function buildApp(): FastifyInstance {
  return buildServer(prisma);
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_locallogin ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  // The emulator flag makes the session cookie `secure:false` (so app.inject's cookie jar can read
  // it over http) and is the same flag the local route reads for the cookie secure attribute.
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  ({ buildServer } = await import("../../src/index.js"));
  const localProvider = await import("../../src/auth/local-provider.js");
  createLocalAdmin = localProvider.createLocalAdmin;
  const loginRoute = await import("../../src/routes/auth/local-login.js");
  resetThrottle = loginRoute.__resetLocalLoginThrottleForTest;
  const registry = await import("../../src/auth/provider-registry.js");
  resetRegistry = registry.__resetProviderRegistryForTest;

  // Pin the signing key so it is stable across app builds.
  vaultStore.set("selfhost_session_signing_key", Buffer.alloc(32, 7).toString("base64"));

  // Seed the first admin via the internal seam (no route does this in S1).
  const admin = await createLocalAdmin(prisma, {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    workspaceName: "Self-host Co",
  });
  adminSubject = admin.authSubjectId;
}, 180_000);

const prevMode = process.env["AUTH_MODE"];

afterAll(async () => {
  await prisma?.$disconnect();
  // Restore AUTH_MODE + drop the cached provider so later test FILES (single-fork) see the default
  // firebase provider (and their own firebase-admin mocks), not this file's cached local provider.
  if (prevMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevMode;
  resetRegistry();
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

beforeEach(() => {
  process.env["AUTH_MODE"] = "local";
  resetThrottle();
  // Drop the cached provider so this file's mode change is observed (the firebase-mode test below
  // re-resets too), and so a provider cached by a prior file does not leak in.
  resetRegistry();
});

function restoreMode() {
  if (prevMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevMode;
}

describe("POST /auth/local/login (AUTH_MODE=local)", () => {
  it("logs in with a valid email+password and the cookie authenticates a later GET", async () => {
    const app = buildApp();
    await app.ready();
    try {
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
      expect(cookieStr.toLowerCase()).toContain("samesite=lax");

      // Extract the __session value and replay it as a cookie on a protected GET.
      const sessionValue = /__session=([^;]+)/.exec(cookieStr)?.[1];
      expect(sessionValue).toBeTruthy();

      const authed = await app.inject({
        method: "GET",
        url: "/brain/entities",
        headers: { cookie: `__session=${sessionValue}` },
      });
      expect(authed.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("rejects a wrong password with a generic 401 (no factor leak)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/auth/local/login",
        payload: { email: ADMIN_EMAIL, password: "wrong password" },
      });
      expect(res.statusCode).toBe(401);
      const body = res.json();
      expect(body.error.code).toBe("unauthorized");
      // No leak of which factor failed.
      expect(JSON.stringify(body)).not.toMatch(/password|email|unknown/i);
      expect(res.headers["set-cookie"]).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("rejects an unknown email with the same generic 401", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/auth/local/login",
        payload: { email: "nobody@example.com", password: ADMIN_PASSWORD },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("unauthorized");
      expect(res.headers["set-cookie"]).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("throttles to 429 after repeated failures for the same email", async () => {
    const app = buildApp();
    await app.ready();
    try {
      let last = 0;
      // The throttle trips after N failures; loop past it.
      for (let i = 0; i < 12; i++) {
        const res = await app.inject({
          method: "POST",
          url: "/auth/local/login",
          payload: { email: "victim@example.com", password: "nope" },
        });
        last = res.statusCode;
        if (res.statusCode === 429) break;
      }
      expect(last).toBe(429);
    } finally {
      await app.close();
    }
  });

  it("returns 400 on a malformed body", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({ method: "POST", url: "/auth/local/login", payload: {} });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("validation_failed");
    } finally {
      await app.close();
    }
  });
});

describe("POST /auth/local/login (AUTH_MODE=firebase) is disabled", () => {
  it("returns 404 not_found in firebase mode", async () => {
    process.env["AUTH_MODE"] = "firebase";
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/auth/local/login",
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe("not_found");
    } finally {
      await app.close();
      restoreMode();
    }
  });
});

// Reference adminSubject so the seeded subject is asserted to be the local namespace.
describe("seed", () => {
  it("seeded an OWNER with a local: subject", () => {
    expect(adminSubject).toMatch(/^local:/);
  });
});

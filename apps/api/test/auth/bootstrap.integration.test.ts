// Integration: the hardened first-admin bootstrap surface (S2 TASK-3 + TASK-16). Stands up a
// throwaway pgvector + migrations (carrying the User + LocalCredential tables), mocks @connectai/vault
// with a deterministic in-memory store (so the setup token is controllable and the session signing
// key is stable), and drives the routes via app.inject against the full buildServer. Proves the
// SEC-gated ADR-5 contract end to end:
//   - GET /bootstrap/status reports configured:false before setup, configured:true after.
//   - POST /bootstrap/setup with the correct token provisions the first admin (200) and the new
//     credential then logs in via POST /auth/local/login.
//   - A wrong token -> 401 generic (no detail leak), no user created.
//   - After a successful setup, a SECOND setup -> 410 Gone (the tamper-evident latch); the token is
//     CONSUMED (deleted from the vault).
//   - Deleting the setup-token vault key does NOT re-open the surface once an operator exists (the
//     latch is the User row, not the token).
//   - Repeated wrong tokens -> 429 (token brute-force throttle).
//   - Both routes return 404 in AUTH_MODE=firebase.
//
// No em dashes (CLAUDE.md).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

// Deterministic in-memory vault. readSecret throws on an absent key (matches Infisical).
const vaultStore = new Map<string, string>();
// cor-1/cor-2/sec-3: a toggle so one test can make deleteSecret throw (a real Infisical delete
// failure) and prove the token cleanup is non-fatal to a successful setup.
let deleteSecretThrows = false;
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
    if (deleteSecretThrows) throw new Error("Infisical deleteSecret failed");
    vaultStore.delete(key);
  },
}));

const CONTAINER_NAME = `connectai-bootstrap-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55493;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_bootstrap?schema=public`;

const SETUP_TOKEN_KEY = "selfhost_setup_token";
const SESSION_KEY = "selfhost_session_signing_key";
const TOKEN = "test-setup-token-deterministic";

const ADMIN_EMAIL = "owner@example.com";
const ADMIN_PASSWORD = "correct horse battery staple";

let prisma: PrismaClient;
let buildServer: (p: PrismaClient) => FastifyInstance;
let resetThrottle: () => void;
let resetRegistry: () => void;
let resetSetupToken: () => void;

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

// Wipe any provisioned rows + reset the vault token between tests so each starts unconfigured.
async function resetState(): Promise<void> {
  await prisma.localCredential.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.workspace.deleteMany({});
  vaultStore.clear();
  deleteSecretThrows = false;
  vaultStore.set(SETUP_TOKEN_KEY, TOKEN);
  vaultStore.set(SESSION_KEY, Buffer.alloc(32, 7).toString("base64"));
  resetSetupToken();
  resetThrottle();
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_bootstrap ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  ({ buildServer } = await import("../../src/index.js"));
  const bootstrapRoute = await import("../../src/routes/bootstrap.js");
  resetThrottle = bootstrapRoute.__resetBootstrapThrottleForTest;
  const setupToken = await import("../../src/auth/setup-token.js");
  resetSetupToken = setupToken.__resetSetupTokenForTest;
  const registry = await import("../../src/auth/provider-registry.js");
  resetRegistry = registry.__resetProviderRegistryForTest;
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

beforeEach(async () => {
  process.env["AUTH_MODE"] = "local";
  resetRegistry();
  await resetState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /bootstrap/status", () => {
  it("reports configured:false on an unconfigured instance", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({ method: "GET", url: "/bootstrap/status" });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.data.configured).toBe(false);
      expect(body.data.authMode).toBe("local");
      // No secret / token leaks into the status body.
      expect(JSON.stringify(body)).not.toContain(TOKEN);
    } finally {
      await app.close();
    }
  });
});

describe("POST /bootstrap/setup", () => {
  it("provisions the first admin with the correct token (200), and that credential then logs in", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: TOKEN, email: ADMIN_EMAIL, password: ADMIN_PASSWORD, workspaceName: "Acme" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.ok).toBe(true);

      // The operator now exists.
      expect(await prisma.user.count()).toBe(1);
      // The token was consumed (deleted from the vault), single-use.
      expect(vaultStore.has(SETUP_TOKEN_KEY)).toBe(false);

      // status now reports configured:true.
      const status = await app.inject({ method: "GET", url: "/bootstrap/status" });
      expect(status.json().data.configured).toBe(true);

      // The provisioned credential logs in via the local-login path.
      const login = await app.inject({
        method: "POST",
        url: "/auth/local/login",
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(login.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("rejects a wrong token with a generic 401 and creates NO user", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: "wrong-token", email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("unauthorized");
      // No detail leak: the response is the shared generic unauthorized envelope and does NOT echo
      // the submitted token, the expected token, the email, or the password.
      const bodyStr = JSON.stringify(res.json());
      expect(bodyStr).not.toContain("wrong-token");
      expect(bodyStr).not.toContain(TOKEN);
      expect(bodyStr).not.toContain(ADMIN_EMAIL);
      expect(bodyStr).not.toContain(ADMIN_PASSWORD);
      expect(await prisma.user.count()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("after a successful setup, a second setup is 410 Gone (the tamper-evident latch)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const first = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: TOKEN, email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(first.statusCode).toBe(200);

      // Even with a (re-seeded) valid token, a second setup is closed because an operator exists.
      vaultStore.set(SETUP_TOKEN_KEY, TOKEN);
      resetSetupToken();
      const second = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: TOKEN, email: "other@example.com", password: ADMIN_PASSWORD },
      });
      expect(second.statusCode).toBe(410);
      expect(second.json().error.code).toBe("already_configured");
      // Still exactly one operator (the second setup provisioned nobody).
      expect(await prisma.user.count()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("deleting the setup-token vault key does NOT re-open the surface once an operator exists", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const first = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: TOKEN, email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(first.statusCode).toBe(200);

      // Simulate "reset the flag": clear the token vault key entirely. The latch is the User row,
      // not the token, so a fresh boot generating a NEW token still cannot re-provision.
      vaultStore.delete(SETUP_TOKEN_KEY);
      resetSetupToken();
      const newToken = "a-fresh-token-after-flag-reset";
      vaultStore.set(SETUP_TOKEN_KEY, newToken);

      const replay = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: newToken, email: "attacker@example.com", password: ADMIN_PASSWORD },
      });
      expect(replay.statusCode).toBe(410);
      expect(await prisma.user.count()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("sec-1: two concurrent valid-token setups -> exactly ONE 200 and one 410, exactly ONE user", async () => {
    const app = buildApp();
    await app.ready();
    try {
      // Fire TWO setups with the SAME valid token against a fresh DB AT ONCE. Without the in-txn
      // advisory lock + re-check (sec-1), both could pass the pre-txn count()==0 latch (the TOCTOU
      // window) and each create an operator (User.email is not unique; authSubjectId is fresh per
      // call). With the fix, the second blocks on pg_advisory_xact_lock, then sees the first
      // operator inside its transaction and 410s. Exactly one 200, one 410, one User.
      const [a, b] = await Promise.all([
        app.inject({
          method: "POST",
          url: "/bootstrap/setup",
          payload: { token: TOKEN, email: ADMIN_EMAIL, password: ADMIN_PASSWORD, workspaceName: "Acme" },
        }),
        app.inject({
          method: "POST",
          url: "/bootstrap/setup",
          payload: { token: TOKEN, email: "second@example.com", password: ADMIN_PASSWORD, workspaceName: "Acme2" },
        }),
      ]);

      const codes = [a.statusCode, b.statusCode].sort((x, y) => x - y);
      expect(codes).toEqual([200, 410]);
      // The 410 carries the already_configured envelope (the race-loser mapped from
      // AlreadyConfiguredError, NOT a 500).
      const loser = a.statusCode === 410 ? a : b;
      expect(loser.json().error.code).toBe("already_configured");
      // The TOCTOU guarantee: exactly ONE operator was created, never two.
      expect(await prisma.user.count()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("throttles repeated wrong-token attempts to 429 (brute-force defense)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      let lastRes: Awaited<ReturnType<typeof app.inject>> | undefined;
      for (let i = 0; i < 12; i++) {
        const res = await app.inject({
          method: "POST",
          url: "/bootstrap/setup",
          payload: { token: "guess", email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
        });
        lastRes = res;
        if (res.statusCode === 429) break;
      }
      expect(lastRes!.statusCode).toBe(429);
      // test-5: the 429 carries the rate_limited code (symmetry with the 401 no-leak assertions),
      // and the throttle body does NOT echo the submitted token.
      expect(lastRes!.json().error.code).toBe("rate_limited");
      expect(JSON.stringify(lastRes!.json())).not.toContain("guess");
      expect(await prisma.user.count()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("test-3: on an ALREADY-CONFIGURED instance, a WRONG token still returns 410 (latch is checked BEFORE the token compare)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const first = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: TOKEN, email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(first.statusCode).toBe(200);

      // A WRONG token on a configured instance is STILL 410 (not 401): the operator-exists latch is
      // evaluated before any token comparison, so a configured surface does zero token work.
      const second = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: "definitely-the-wrong-token", email: "x@example.com", password: ADMIN_PASSWORD },
      });
      expect(second.statusCode).toBe(410);
      expect(second.json().error.code).toBe("already_configured");
      expect(await prisma.user.count()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("test-4: an over-long password (2000 chars) -> 400 validation_failed (the argon2 DoS guard)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: TOKEN, email: ADMIN_EMAIL, password: "a".repeat(2000) },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("validation_failed");
      // Rejected at the transport boundary: no operator was provisioned (argon2 never ran).
      expect(await prisma.user.count()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("cor-1/cor-2/sec-3: a deleteSecret failure during token cleanup does NOT fail a successful setup (still 200, user created)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      // Make the post-commit vault cleanup throw (as a real Infisical deleteSecret would on a
      // non-not-found error). consumeSetupToken swallows it AND the handler wraps the call in
      // try/catch, so a committed, successful provision is never turned into a 500: the user-row
      // latch is the authoritative single-use guard, not this best-effort vault delete.
      deleteSecretThrows = true;
      try {
        const res = await app.inject({
          method: "POST",
          url: "/bootstrap/setup",
          payload: { token: TOKEN, email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().data.ok).toBe(true);
        // The operator was provisioned despite the cleanup throw.
        expect(await prisma.user.count()).toBe(1);
      } finally {
        deleteSecretThrows = false;
      }
    } finally {
      await app.close();
    }
  });

  it("returns 400 on a malformed body (e.g. too-short password)", async () => {
    const app = buildApp();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: TOKEN, email: ADMIN_EMAIL, password: "short" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("validation_failed");
    } finally {
      await app.close();
    }
  });
});

describe("bootstrap surface in AUTH_MODE=firebase is disabled", () => {
  it("returns 404 for both routes in firebase mode", async () => {
    process.env["AUTH_MODE"] = "firebase";
    resetRegistry();
    const app = buildApp();
    await app.ready();
    try {
      const status = await app.inject({ method: "GET", url: "/bootstrap/status" });
      expect(status.statusCode).toBe(404);
      const setup = await app.inject({
        method: "POST",
        url: "/bootstrap/setup",
        payload: { token: TOKEN, email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(setup.statusCode).toBe(404);
    } finally {
      await app.close();
      process.env["AUTH_MODE"] = "local";
    }
  });
});

// Integration (os-0): GET /oauth/gmail/callback runs UNDER the F1 auth-hook ALS context and must
// NOT throw a tenancy violation while writing the Credential + ProviderConnection + ProviderAccount
// rows. This is the regression test that proves the ProviderAccount write is workspace-scoped (a
// scoped findFirst + update-by-id / create), NOT an upsert on the workspaceId-less
// `connectionId_kind_externalAccountId` key (which threw `Tenancy violation` AFTER the vault secret
// was written, orphaning `cred_<id>`).
//
// What this exercises that a repo-level unit test cannot:
//   - The real auth hook resolves the Bearer token, sets request.auth, and wraps the handler in
//     runWithWorkspace(workspaceId), so every Prisma call inside the callback observes the ALS
//     tenant context and is subject to the $extends backstop. Calling the repo directly would run
//     WITHOUT a context and would not catch the violation.
//
// The Google token exchange is MOCKED (no live Google): we vi.mock @connectai/connections to replace
// exchangeGoogleCode with a stub returning a fixed { refreshToken, emailAddress, scopes }, while
// keeping every other export (signOAuthState, OAUTH_STATE_COOKIE, oauthStateCookieOptions, ...) real
// so the state cookie + query are signed/verified by the production code path.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";

// Stub Firebase token verification: "token:<authSubjectId>" -> { uid: authSubjectId }.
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

// Mock ONLY exchangeGoogleCode; keep the rest of @connectai/connections real (state signing, cookie
// helpers, safeReturnTo) so the callback's CSRF + state checks run against production code.
const MOCK_EMAIL = "owner@example.com";
const MOCK_REFRESH_TOKEN = "refresh-token-mock-123";
const MOCK_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
];
const MOCK_HUBSPOT_REFRESH_TOKEN = "hubspot-refresh-token-mock-123";
const MOCK_HUBSPOT_HUB_ID = "7654321";
const MOCK_HUBSPOT_SCOPES = ["oauth", "crm.objects.deals.read"];

vi.mock("@connectai/connections", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@connectai/connections")>();
  return {
    ...actual,
    exchangeGoogleCode: vi.fn(async () => ({
      ok: true as const,
      data: {
        refreshToken: MOCK_REFRESH_TOKEN,
        accessToken: "access-token-mock",
        emailAddress: MOCK_EMAIL,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: MOCK_SCOPES,
      },
    })),
    exchangeHubSpotCode: vi.fn(async () => ({
      ok: true as const,
      data: {
        refreshToken: MOCK_HUBSPOT_REFRESH_TOKEN,
        accessToken: "hubspot-access-token-mock",
        hubId: MOCK_HUBSPOT_HUB_ID,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: MOCK_HUBSPOT_SCOPES,
      },
    })),
  };
});

const CONTAINER_NAME = `connectai-f4-callback-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55437;
const PG_PASSWORD = "postgres";
const DB_URL = `postgresql://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

const SUBJECT = "auth-subject-f4-callback";
const OAUTH_STATE_SECRET = "f4-test-oauth-state-secret";
// 32-byte hex key for the local AES-256-GCM vault fallback (no Infisical in tests).
const ENCRYPTION_SECRET = "11".repeat(32);
const PUBLIC_BASE_URL = "https://api.cobrain.test";
// The SPA origin. The post-round-trip browser redirect MUST land here (the web app), NOT on the api
// origin (PUBLIC_BASE_URL), or the founder hits a 404. This is a DIFFERENT origin from the api on
// purpose, so the assertion proves the FIX-1 web-origin resolution rather than coincidentally
// matching the api base.
const WEB_ORIGIN = "https://app.cobrain.test";

let app: FastifyInstance;
let prisma: import("@connectai/database").PrismaClient;
let workspaceId: string;
let localSecretStorePath: string;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

function localSecretStoreKeys(): string[] {
  if (!existsSync(localSecretStorePath)) return [];
  return Object.keys(JSON.parse(readFileSync(localSecretStorePath, "utf8")) as Record<string, string>).sort();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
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

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";
  process.env["OAUTH_STATE_SECRET"] = OAUTH_STATE_SECRET;
  process.env["GOOGLE_OAUTH_CLIENT_ID"] = "test-google-client-id";
  process.env["GOOGLE_OAUTH_CLIENT_SECRET"] = "test-google-client-secret";
  process.env["HUBSPOT_CLIENT_ID"] = "test-hubspot-client-id";
  process.env["HUBSPOT_CLIENT_SECRET"] = "test-hubspot-client-secret";
  // Pin the public base so the redirect_uri / redirect base are deterministic (and os-1 is satisfied
  // without trusting headers).
  process.env["PUBLIC_BASE_URL"] = PUBLIC_BASE_URL;
  // FIX-1: the callback resolves the safe returnTo PATH against WEB_ORIGIN for the final browser
  // redirect (the SPA), not against PUBLIC_BASE_URL (the api). Set it to a distinct origin so the
  // assertion below proves the founder lands on the SPA, not the api.
  process.env["WEB_ORIGIN"] = WEB_ORIGIN;
  // Local vault fallback (no Infisical): a per-run store file + an encryption key.
  process.env["ENCRYPTION_SECRET"] = ENCRYPTION_SECRET;
  delete process.env["INFISICAL_CLIENT_ID"];
  delete process.env["INFISICAL_CLIENT_SECRET"];
  delete process.env["INFISICAL_PROJECT_ID"];
  localSecretStorePath = `/tmp/connectai-f4-callback-secrets-${randomUUID().slice(0, 8)}.json`;
  process.env["LOCAL_SECRET_STORE_PATH"] = localSecretStorePath;

  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  const ws = await prisma.workspace.create({ data: { name: "F4 Callback Workspace" } });
  workspaceId = ws.id;
  await prisma.user.create({
    data: { workspaceId: ws.id, authSubjectId: SUBJECT, email: "owner@example.com" },
  });
  await prisma.connectorType.upsert({
    where: { key: "gmail" },
    update: {},
    create: {
      key: "gmail",
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "Gmail",
    },
  });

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

describe("GET /oauth/gmail/callback (integration, os-0)", () => {
  it("completes the round-trip under the ALS context WITHOUT a tenancy violation and writes Credential + ProviderConnection(READY) + ProviderAccount(READY) + the refresh-token-only vault secret", async () => {
    // Sign a valid state for THIS workspace, exactly as the authorize route would.
    const { signOAuthState, createOAuthStatePayload, OAUTH_STATE_COOKIE } = await import(
      "@connectai/connections"
    );
    const state = signOAuthState(
      createOAuthStatePayload({
        workspaceId,
        returnTo: "/connections/gmail",
        provider: "gmail",
      }),
      OAUTH_STATE_SECRET,
    );

    const res = await app.inject({
      method: "GET",
      url: `/oauth/gmail/callback?code=auth-code-mock&state=${encodeURIComponent(state)}`,
      headers: {
        authorization: `Bearer token:${SUBJECT}`,
        // Cookie must byte-equal the query state (the callback enforces this).
        cookie: `${OAUTH_STATE_COOKIE}=${state}`,
      },
    });

    // (a) It does NOT throw a tenancy violation: the handler redirects with oauth=success rather
    // than 500-ing. A tenancy throw would surface as a 500 (or oauth=error), never oauth=success.
    expect(res.statusCode).toBe(302);
    const location = res.headers["location"] as string;
    expect(location).toBeTruthy();
    const redirectUrl = new URL(location);
    // FIX-1: the founder lands on the SPA (WEB_ORIGIN), NOT on the api origin (PUBLIC_BASE_URL).
    expect(redirectUrl.origin).toBe(WEB_ORIGIN);
    expect(redirectUrl.origin).not.toBe(PUBLIC_BASE_URL);
    expect(redirectUrl.pathname).toBe("/connections/gmail");
    expect(redirectUrl.searchParams.get("oauth")).toBe("success");
    expect(redirectUrl.searchParams.get("reason")).toBeNull();

    // (b) The rows exist for the workspace, all READY.
    const credential = await prisma.credential.findFirst({
      where: { workspaceId, label: `gmail:${MOCK_EMAIL}` },
    });
    expect(credential).not.toBeNull();
    expect(credential?.type).toBe("GMAIL_OAUTH");

    const connection = await prisma.providerConnection.findFirst({
      where: { workspaceId, provider: "GMAIL" },
    });
    expect(connection).not.toBeNull();
    expect(connection?.status).toBe("READY");
    expect(connection?.credentialId).toBe(credential?.id);

    const account = await prisma.providerAccount.findFirst({
      where: { workspaceId, connectionId: connection!.id, kind: "GMAIL_MAILBOX" },
    });
    expect(account).not.toBeNull();
    expect(account?.status).toBe("READY");
    expect(account?.externalAccountId).toBe(MOCK_EMAIL);
    expect(account?.credentialId).toBe(credential?.id);

    // (c) The vault holds the refresh-token-only secret keyed cred_<id> (no access token persisted).
    const { readSecret } = await import("@connectai/vault");
    const raw = await readSecret(`cred_${credential!.id}`);
    const secret = JSON.parse(raw) as Record<string, unknown>;
    expect(secret["refreshToken"]).toBe(MOCK_REFRESH_TOKEN);
    expect(secret["emailAddress"]).toBe(MOCK_EMAIL);
    expect(secret["provider"]).toBe("gmail");
    expect(secret["scopes"]).toEqual(MOCK_SCOPES);
    // Refresh-token-only: no access token leaks into the durable secret.
    expect(secret["accessToken"]).toBeUndefined();
  });

  it("is idempotent on reconnect: a second callback re-targets the same rows (no tenancy throw, still READY) and flips the brain Connection back to READY", async () => {
    // Seed a brain Connection for the gmail connector in a STALE state
    // (ACTION_REQUIRED), the exact state a prior failed health pass would leave.
    // The reconnect callback must flip it back to READY (the brain-Connection
    // flip line in callback.ts). Asserting it here pins the "all three rows
    // READY on reconnect" guarantee with a single HTTP-driven test (FIX-3).
    const gmailConnector = await prisma.connectorType.upsert({
      where: { key: "gmail" },
      update: {},
      create: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
    });
    const brainConn = await prisma.connection.create({
      data: { workspaceId, connectorTypeId: gmailConnector.id, status: "ACTION_REQUIRED", config: {} },
    });

    const { signOAuthState, createOAuthStatePayload, OAUTH_STATE_COOKIE } = await import(
      "@connectai/connections"
    );
    const state = signOAuthState(
      createOAuthStatePayload({
        workspaceId,
        returnTo: "/connections/gmail",
        provider: "gmail",
      }),
      OAUTH_STATE_SECRET,
    );

    const res = await app.inject({
      method: "GET",
      url: `/oauth/gmail/callback?code=auth-code-mock-2&state=${encodeURIComponent(state)}`,
      headers: {
        authorization: `Bearer token:${SUBJECT}`,
        cookie: `${OAUTH_STATE_COOKIE}=${state}`,
      },
    });

    expect(res.statusCode).toBe(302);
    expect(new URL(res.headers["location"] as string).searchParams.get("oauth")).toBe("success");

    // Exactly one ProviderAccount for this (workspace, connection, kind): the update path re-targeted
    // the existing row rather than creating a duplicate or throwing.
    const accounts = await prisma.providerAccount.findMany({
      where: { workspaceId, kind: "GMAIL_MAILBOX" },
    });
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.status).toBe("READY");

    // FIX-3: the brain Connection row for the gmail connector key is now READY
    // (the reconnect cleared the stale ACTION_REQUIRED flag in the callback).
    const brain = await prisma.connection.findUnique({
      where: { id: brainConn.id },
      select: { status: true },
    });
    expect(brain?.status).toBe("READY");
  });

  it("preflights HubSpot ConnectorType before token exchange or READY provider writes", async () => {
    const connectionsModule = await import("@connectai/connections");
    const exchangeHubSpotCode = vi.mocked(connectionsModule.exchangeHubSpotCode);
    exchangeHubSpotCode.mockClear();

    const { signOAuthState, createOAuthStatePayload, OAUTH_STATE_COOKIE } = connectionsModule;
    const state = signOAuthState(
      createOAuthStatePayload({
        workspaceId,
        returnTo: "/connections/hubspot",
        provider: "hubspot",
      }),
      OAUTH_STATE_SECRET,
    );

    const res = await app.inject({
      method: "GET",
      url: `/oauth/hubspot/callback?code=hubspot-auth-code-mock&state=${encodeURIComponent(state)}`,
      headers: {
        authorization: `Bearer token:${SUBJECT}`,
        cookie: `${OAUTH_STATE_COOKIE}=${state}`,
      },
    });

    expect(res.statusCode).toBe(302);
    const redirectUrl = new URL(res.headers["location"] as string);
    expect(redirectUrl.pathname).toBe("/connections/hubspot");
    expect(redirectUrl.searchParams.get("oauth")).toBe("error");
    expect(redirectUrl.searchParams.get("reason")).toBe("CONNECTOR_TYPE_MISSING");
    expect(exchangeHubSpotCode).not.toHaveBeenCalled();

    await expect(
      prisma.providerConnection.findFirst({ where: { workspaceId, provider: "HUBSPOT" } }),
    ).resolves.toBeNull();
    await expect(
      prisma.providerAccount.findFirst({ where: { workspaceId, provider: "HUBSPOT" } }),
    ).resolves.toBeNull();
    await expect(
      prisma.credential.findFirst({
        where: { workspaceId, label: `hubspot:${MOCK_HUBSPOT_HUB_ID}` },
      }),
    ).resolves.toBeNull();
  });

  it("cleans up a new HubSpot vault secret if connection materialization fails after token exchange", async () => {
    const hubspotConnector = await prisma.connectorType.upsert({
      where: { key: "hubspot" },
      update: {},
      create: {
        key: "hubspot",
        mechanism: "API",
        capabilities: { read: ["crm_record"], act: [] },
        tosRisk: "LOW",
        displayName: "HubSpot",
      },
    });
    const connectionsModule = await import("@connectai/connections");
    const exchangeHubSpotCode = vi.mocked(connectionsModule.exchangeHubSpotCode);
    exchangeHubSpotCode.mockClear();

    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION fail_hubspot_connection_insert()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'injected connection materialization failure';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER fail_hubspot_connection_insert
      BEFORE INSERT ON "Connection"
      FOR EACH ROW
      WHEN (NEW."connectorTypeId" = '${hubspotConnector.id}')
      EXECUTE FUNCTION fail_hubspot_connection_insert();
    `);

    const beforeKeys = localSecretStoreKeys();
    const { signOAuthState, createOAuthStatePayload, OAUTH_STATE_COOKIE } = connectionsModule;
    const state = signOAuthState(
      createOAuthStatePayload({
        workspaceId,
        returnTo: "/connections/hubspot",
        provider: "hubspot",
      }),
      OAUTH_STATE_SECRET,
    );

    let res: Awaited<ReturnType<typeof app.inject>>;
    try {
      res = await app.inject({
        method: "GET",
        url: `/oauth/hubspot/callback?code=hubspot-auth-code-mock&state=${encodeURIComponent(state)}`,
        headers: {
          authorization: `Bearer token:${SUBJECT}`,
          cookie: `${OAUTH_STATE_COOKIE}=${state}`,
        },
      });
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS fail_hubspot_connection_insert ON "Connection";');
      await prisma.$executeRawUnsafe("DROP FUNCTION IF EXISTS fail_hubspot_connection_insert();");
    }

    expect(res!.statusCode).toBe(302);
    const redirectUrl = new URL(res!.headers["location"] as string);
    expect(redirectUrl.pathname).toBe("/connections/hubspot");
    expect(redirectUrl.searchParams.get("oauth")).toBe("error");
    expect(redirectUrl.searchParams.get("reason")).toBe("connection_write_failed");
    expect(exchangeHubSpotCode).toHaveBeenCalledTimes(1);

    await expect(
      prisma.providerConnection.findFirst({ where: { workspaceId, provider: "HUBSPOT" } }),
    ).resolves.toBeNull();
    await expect(
      prisma.providerAccount.findFirst({ where: { workspaceId, provider: "HUBSPOT" } }),
    ).resolves.toBeNull();
    await expect(
      prisma.credential.findFirst({
        where: { workspaceId, label: `hubspot:${MOCK_HUBSPOT_HUB_ID}` },
      }),
    ).resolves.toBeNull();
    expect(localSecretStoreKeys()).toEqual(beforeKeys);
  });

  it("creates a syncable brain Connection for a fresh HubSpot OAuth connect", async () => {
    const hubspotConnector = await prisma.connectorType.upsert({
      where: { key: "hubspot" },
      update: {},
      create: {
        key: "hubspot",
        mechanism: "API",
        capabilities: { read: ["crm_record"], act: [] },
        tosRisk: "LOW",
        displayName: "HubSpot",
      },
    });

    const { signOAuthState, createOAuthStatePayload, OAUTH_STATE_COOKIE } = await import(
      "@connectai/connections"
    );
    const state = signOAuthState(
      createOAuthStatePayload({
        workspaceId,
        returnTo: "/connections/hubspot",
        provider: "hubspot",
      }),
      OAUTH_STATE_SECRET,
    );

    const res = await app.inject({
      method: "GET",
      url: `/oauth/hubspot/callback?code=hubspot-auth-code-mock&state=${encodeURIComponent(state)}`,
      headers: {
        authorization: `Bearer token:${SUBJECT}`,
        cookie: `${OAUTH_STATE_COOKIE}=${state}`,
      },
    });

    expect(res.statusCode).toBe(302);
    const redirectUrl = new URL(res.headers["location"] as string);
    expect(redirectUrl.origin).toBe(WEB_ORIGIN);
    expect(redirectUrl.pathname).toBe("/connections/hubspot");
    expect(redirectUrl.searchParams.get("oauth")).toBe("success");

    const credential = await prisma.credential.findFirst({
      where: { workspaceId, label: `hubspot:${MOCK_HUBSPOT_HUB_ID}` },
    });
    expect(credential).not.toBeNull();
    expect(credential?.type).toBe("HUBSPOT_OAUTH");

    const providerConnection = await prisma.providerConnection.findFirst({
      where: { workspaceId, provider: "HUBSPOT" },
    });
    expect(providerConnection).not.toBeNull();
    expect(providerConnection?.status).toBe("READY");
    expect(providerConnection?.credentialId).toBe(credential?.id);

    const account = await prisma.providerAccount.findFirst({
      where: {
        workspaceId,
        connectionId: providerConnection!.id,
        kind: "HUBSPOT_CRM",
        externalAccountId: MOCK_HUBSPOT_HUB_ID,
      },
    });
    expect(account).not.toBeNull();
    expect(account?.status).toBe("READY");
    expect(account?.credentialId).toBe(credential?.id);

    const brainConnections = await prisma.connection.findMany({
      where: { workspaceId, connectorTypeId: hubspotConnector.id },
      select: { status: true, config: true },
    });
    expect(brainConnections).toHaveLength(1);
    expect(brainConnections[0]?.status).toBe("READY");
    expect(brainConnections[0]?.config).toEqual({});

    const { readSecret } = await import("@connectai/vault");
    const raw = await readSecret(`cred_${credential!.id}`);
    const secret = JSON.parse(raw) as Record<string, unknown>;
    expect(secret["provider"]).toBe("hubspot");
    expect(secret["refreshToken"]).toBe(MOCK_HUBSPOT_REFRESH_TOKEN);
    expect(secret["hubId"]).toBe(MOCK_HUBSPOT_HUB_ID);
    expect(secret["scopes"]).toEqual(MOCK_HUBSPOT_SCOPES);
    expect(secret["accessToken"]).toBeUndefined();
  });
});

// Integration: GET /oauth/gmail/authorize mints signed state, sets the oauth_state cookie, and 302s
// to the correct Google authorize URL with the right scope / redirect_uri / state. Validates the
// flow up to the Google redirect (the live exchange needs GOOGLE_OAUTH_CLIENT_ID/SECRET + a real
// Google account; see the F4 spec live-vs-mocked note).
//
// Flow mirrors the F1 cross-workspace integration test: throwaway pgvector container, migrate,
// dynamically import @connectai/database bound to the test DB, seed a workspace + user, stub Firebase
// verifyIdToken so "token:<authSubjectId>" maps to that uid, then app.inject the authorize route.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  verifyOAuthState,
  OAUTH_STATE_COOKIE,
} from "@connectai/connections";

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

const CONTAINER_NAME = `connectai-f4-authz-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55436;
const PG_PASSWORD = "postgres";
const DB_URL = `postgresql://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

const SUBJECT = "auth-subject-f4-authz";
const OAUTH_STATE_SECRET = "f4-test-oauth-state-secret";

let app: FastifyInstance;
let prisma: import("@connectai/database").PrismaClient;
let workspaceId: string;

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
  // Pin the public base so the redirect_uri is deterministic for assertions.
  process.env["PUBLIC_BASE_URL"] = "https://api.cobrain.test";

  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  const ws = await prisma.workspace.create({ data: { name: "F4 Workspace" } });
  workspaceId = ws.id;
  await prisma.user.create({
    data: { workspaceId: ws.id, authSubjectId: SUBJECT, email: "owner@example.com" },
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

describe("GET /oauth/gmail/authorize (integration)", () => {
  it("302s to Google with the correct scope / redirect_uri / state and sets the oauth_state cookie", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/oauth/gmail/authorize?returnTo=/connections/gmail",
      headers: { authorization: `Bearer token:${SUBJECT}` },
    });

    expect(res.statusCode).toBe(302);
    const location = res.headers["location"] as string;
    expect(location).toBeTruthy();

    const authUrl = new URL(location);
    expect(authUrl.origin + authUrl.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("client_id")).toBe("test-google-client-id");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      "https://api.cobrain.test/oauth/gmail/callback",
    );
    // Gmail omnichannel scopes.
    const scope = authUrl.searchParams.get("scope") ?? "";
    expect(scope).toContain("openid");
    expect(scope).toContain("email");
    expect(scope).toContain("https://www.googleapis.com/auth/gmail.modify");
    expect(scope).toContain("https://www.googleapis.com/auth/gmail.send");
    // Offline + consent so Google returns a refresh_token.
    expect(authUrl.searchParams.get("access_type")).toBe("offline");
    expect(authUrl.searchParams.get("prompt")).toBe("consent");

    // The state in the URL is signed and verifies, carries this workspace + provider, and matches
    // the oauth_state cookie byte-for-byte.
    const urlState = authUrl.searchParams.get("state");
    expect(urlState).toBeTruthy();
    const decoded = verifyOAuthState(urlState, { secret: OAUTH_STATE_SECRET });
    expect(decoded).not.toBeNull();
    expect(decoded?.workspaceId).toBe(workspaceId);
    expect(decoded?.provider).toBe("gmail");
    expect(decoded?.returnTo).toBe("/connections/gmail");

    const setCookie = res.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie) ? setCookie.join("; ") : String(setCookie);
    expect(cookieHeader).toContain(`${OAUTH_STATE_COOKIE}=`);
    // Cookie value equals the URL state (byte-equality the callback enforces).
    const cookieMatch = cookieHeader.match(
      new RegExp(`${OAUTH_STATE_COOKIE}=([^;]+)`),
    );
    expect(cookieMatch?.[1]).toBe(urlState);
    expect(cookieHeader.toLowerCase()).toContain("httponly");
    expect(cookieHeader.toLowerCase()).toContain("samesite=lax");
    expect(cookieHeader).toContain("Path=/");
  });

  it("redirects with oauth=unsupported for an unknown provider", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/oauth/dropbox/authorize",
      headers: { authorization: `Bearer token:${SUBJECT}` },
    });
    expect(res.statusCode).toBe(302);
    const location = res.headers["location"] as string;
    expect(location).toContain("oauth=unsupported");
  });

  it("401s without an auth token (authRequired)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/oauth/gmail/authorize",
    });
    expect(res.statusCode).toBe(401);
  });
});

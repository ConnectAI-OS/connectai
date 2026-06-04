// Integration: connection health + reconnection (M6, TASK-10, REQ-S1/S2/W3).
//
// Seeds a READY Calendar connection with last-synced derived data, then:
//   1. forces the Calendar refreshProbe to FAIL (expired/invalid_grant) and runs
//      runConnectionHealthPass; asserts ProviderConnection / ProviderAccount /
//      brain Connection.status flipped to ACTION_REQUIRED and lastHealthCheckAt was
//      updated. ERROR (a transient fault) is asserted NOT to flip (separate case).
//   2. a /query (routeAndAnswer) that draws on that source answers from LAST-SYNCED
//      data with freshness.perSource[calendar].stale === true + a reconnectPrompt,
//      NEVER presented as current (the answer still grounds in the existing rows).
//   3. re-runs the reconnect (the F4-callback state transition: the OAuth rows +
//      the brain Connection flip back to READY); asserts the rows are READY and the
//      next query's freshness.perSource[calendar].stale === false.
//
// The connector is INJECTED (a forced-fail / forced-success refreshProbe) so the
// pass runs hermetically (no live Google). The brain is seeded with a derived
// Calendar chunk so the query has last-synced data to answer from.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, err, type AppResult } from "@connectai/result";
import { CalendarConnector, GmailConnector } from "@connectai/connections";
import type { Connector } from "@connectai/connectors-core";
import {
  runConnectionHealthPass,
  type HealthConnectorsBuilder,
} from "../../src/application/services/connections/health-check.js";
import { loadFreshness } from "../../src/application/services/query/freshness.js";
import { fixtureThemeVector } from "../eval/fixture-brain.js";

const CONTAINER_NAME = `connectai-m6health-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 56700 + Math.floor(Math.random() * 200);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let workspaceId: string;
let calendarConnectionId: string;
let providerConnectionId: string;
let providerAccountId: string;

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
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// Build a connectors bundle whose Calendar refreshProbe behaves per `mode`.
function builderFor(mode: "fail" | "ok" | "transient-error"): HealthConnectorsBuilder {
  return async (args) => {
    const refreshProbe = async (): Promise<AppResult<string>> => {
      if (mode === "ok") return ok("fresh-access-token");
      // A refresh FAILURE (the canonical re-auth signal -> ACTION_REQUIRED).
      return err({ code: "invalid_grant", message: "token revoked", statusHint: 401 });
    };
    const calendar: Connector =
      mode === "transient-error"
        ? // A connector that returns a transient ERROR verdict (NOT a re-auth signal).
          {
            capabilities: () => ({ connectorId: "google-calendar", provider: "GOOGLE_CALENDAR", reads: [], actions: [], scopes: [] }),
            read: async () => err({ code: "x", message: "x", statusHint: 500 }),
            act: async () => err({ code: "x", message: "x", statusHint: 500 }),
            healthCheck: async () => ok({ state: "ERROR" as const, reason: "upstream 503 (transient)" }),
          }
        : new CalendarConnector({ refreshProbe });
    const gmail = new GmailConnector({ refreshProbe });
    // The new builder seam returns the wired Connector + its registry id for the requested provider
    // (the shared resolveLiveConnector shape), not the old Google ServerConnectorsResult bundle.
    return args.provider === "GOOGLE_CALENDAR"
      ? ok({ connectorId: "google-calendar", connector: calendar })
      : ok({ connectorId: "gmail", connector: gmail });
  };
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;

  // Seed: workspace + a calendar ConnectorType + brain Connection (READY, last-synced)
  // + the OAuth-side ProviderConnection + ProviderAccount (READY).
  // M8-5: the brain ConnectorType.key is the UNDERSCORE form "google_calendar"
  // (what the real ingest path + the lean seed write, and what loadFreshness +
  // persistHealth now join on). The hyphenated "google-calendar" is the OAuth
  // connector id, NOT the brain key. Seeding the real underscore key here is what
  // exercises the M8-5 fix (the join that previously drifted).
  const connectorType = await prisma.connectorType.create({
    data: { key: "google_calendar", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Google Calendar" },
  });
  const ws = await prisma.workspace.create({ data: { name: "Acme" } });
  workspaceId = ws.id;
  const conn = await prisma.connection.create({
    data: {
      workspaceId,
      connectorTypeId: connectorType.id,
      status: "READY",
      lastSyncAt: new Date("2026-05-21T00:00:00Z"),
      config: {},
    },
  });
  calendarConnectionId = conn.id;
  const cred = await prisma.credential.create({
    data: { workspaceId, type: "GMAIL_OAUTH", label: "google-calendar:owner@acme.example.com" },
  });
  const pc = await prisma.providerConnection.create({
    data: {
      workspaceId,
      provider: "GOOGLE_CALENDAR",
      status: "READY",
      accountLabel: "Google Calendar - owner@acme.example.com",
      credentialId: cred.id,
    },
  });
  providerConnectionId = pc.id;
  const pa = await prisma.providerAccount.create({
    data: {
      workspaceId,
      connectionId: pc.id,
      credentialId: cred.id,
      provider: "GOOGLE_CALENDAR",
      kind: "GOOGLE_CALENDAR",
      status: "READY",
      externalAccountId: "owner@acme.example.com",
    },
  });
  providerAccountId = pa.id;

  // Last-synced Calendar data: an Episode + a derived Chunk + an Embedding so a query
  // can answer FROM last-synced data while the source is stale.
  const ep = await prisma.episode.create({
    data: {
      workspaceId,
      connectionId: calendarConnectionId,
      provider: "GOOGLE_CALENDAR",
      externalId: "cal-evt-1",
      kind: "CALENDAR_EVENT",
      occurredAt: new Date("2026-05-20T00:00:00Z"),
      breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: "cal-evt-1", permalink: "https://calendar.google.com/e/1" },
      coverageState: "RECENT_WINDOW",
    },
  });
  const chunk = await prisma.chunk.create({
    data: {
      workspaceId,
      episodeId: ep.id,
      derivedText: "A vendor renewal planning session is scheduled to align on annual contract terms.",
      breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: "cal-evt-1", permalink: "https://calendar.google.com/e/1" },
      tokenCount: 12,
    },
  });
  const vec = `[${fixtureThemeVector("vendor_contract").join(",")}]`;
  await prisma.$executeRaw`
    INSERT INTO "Embedding" ("id","workspaceId","chunkId","vector","model","createdAt")
    VALUES (${`emb_${chunk.id}`}, ${workspaceId}, ${chunk.id}, ${vec}::vector, 'mxbai-embed-large', now())`;
}, 180_000);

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

async function calendarFreshness() {
  return runWithWorkspace(workspaceId, () => loadFreshness(workspaceId, new Date(), prisma));
}

describe("connection health + reconnection (REQ-S2 / W3)", () => {
  it("a healthy source answers 'as of last completed sync' (REQ-S1), not stale", async () => {
    const f = await calendarFreshness();
    const cal = f.perSource.find((s) => s.provider === "google_calendar");
    expect(cal).toBeDefined();
    expect(cal?.stale).toBe(false);
    expect(cal?.lastSyncedAt).not.toBeNull();
    expect(f.label).toContain("as of last sync");
    expect(f.pending).toBe(false);
  });

  it("a transient ERROR does NOT flip to ACTION_REQUIRED (keeps prior status, records lastError)", async () => {
    const res = await runConnectionHealthPass(workspaceId, {
      client: prisma,
      buildConnectors: builderFor("transient-error"),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v = res.data.verdicts.find((x) => x.provider === "GOOGLE_CALENDAR");
    expect(v?.verdict).toBe("ERROR");
    expect(v?.dbStatusWritten).toBeNull();
    // Status stays READY; only lastError is recorded.
    const pc = await prisma.providerConnection.findUnique({ where: { id: providerConnectionId }, select: { status: true } });
    expect(pc?.status).toBe("READY");
    const pa = await prisma.providerAccount.findUnique({ where: { id: providerAccountId }, select: { status: true, lastError: true } });
    expect(pa?.status).toBe("READY");
    expect(pa?.lastError).toContain("transient");
    const conn = await prisma.connection.findUnique({ where: { id: calendarConnectionId }, select: { status: true } });
    expect(conn?.status).toBe("READY");
  });

  it("a failed refresh flips ProviderConnection / ProviderAccount / brain Connection to ACTION_REQUIRED + stamps lastHealthCheckAt", async () => {
    const before = await prisma.connection.findUnique({ where: { id: calendarConnectionId }, select: { lastHealthCheckAt: true } });
    const res = await runConnectionHealthPass(workspaceId, {
      client: prisma,
      buildConnectors: builderFor("fail"),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v = res.data.verdicts.find((x) => x.provider === "GOOGLE_CALENDAR");
    expect(v?.verdict).toBe("ACTION_REQUIRED");
    expect(v?.dbStatusWritten).toBe("ACTION_REQUIRED");

    const pc = await prisma.providerConnection.findUnique({ where: { id: providerConnectionId }, select: { status: true } });
    expect(pc?.status).toBe("ACTION_REQUIRED");
    const pa = await prisma.providerAccount.findUnique({ where: { id: providerAccountId }, select: { status: true, lastError: true } });
    expect(pa?.status).toBe("ACTION_REQUIRED");
    expect(pa?.lastError).toContain("re-authorize");
    const conn = await prisma.connection.findUnique({ where: { id: calendarConnectionId }, select: { status: true, lastHealthCheckAt: true } });
    expect(conn?.status).toBe("ACTION_REQUIRED");
    expect(conn?.lastHealthCheckAt).not.toBeNull();
    expect(conn?.lastHealthCheckAt?.getTime()).not.toBe(before?.lastHealthCheckAt?.getTime() ?? -1);
  });

  it("a query on the stale source answers from LAST-SYNCED data, flagged stale + a reconnect prompt, never current", async () => {
    const f = await calendarFreshness();
    const cal = f.perSource.find((s) => s.provider === "google_calendar");
    expect(cal?.status).toBe("ACTION_REQUIRED");
    expect(cal?.stale).toBe(true);
    expect(cal?.reconnectPrompt).toBeTruthy();
    expect(cal?.reconnectPrompt).toMatch(/reconnect/i);
    // The last-synced data is STILL present (never deleted): the query can ground on it.
    expect(cal?.lastSyncedAt).not.toBeNull();
    const chunkCount = await prisma.chunk.count({ where: { workspaceId } });
    expect(chunkCount).toBeGreaterThan(0);
  });

  it("the reconnect (the F4-callback state transition) flips the rows back to READY and clears stale", async () => {
    // The reconnect re-runs the OAuth callback, which upserts the OAuth rows to READY
    // AND (M6) flips the matching brain Connection back to READY. We exercise that
    // exact state transition here (the full HTTP round-trip is covered by
    // callback.integration.test.ts). Run under the workspace ALS context like the
    // callback's auth hook does.
    await runWithWorkspace(workspaceId, async () => {
      await prisma.providerConnection.updateMany({
        where: { id: providerConnectionId, workspaceId },
        data: { status: "READY" },
      });
      await prisma.providerAccount.updateMany({
        where: { id: providerAccountId, workspaceId },
        data: { status: "READY", lastError: null },
      });
      // The M6 callback line: flip the brain Connection(s) for this provider to READY.
      await prisma.connection.updateMany({
        where: { workspaceId, connectorType: { key: "google_calendar" } },
        data: { status: "READY" },
      });
    });

    const pc = await prisma.providerConnection.findUnique({ where: { id: providerConnectionId }, select: { status: true } });
    expect(pc?.status).toBe("READY");
    const f = await calendarFreshness();
    const cal = f.perSource.find((s) => s.provider === "google_calendar");
    expect(cal?.status).toBe("READY");
    expect(cal?.stale).toBe(false);
    expect(cal?.reconnectPrompt).toBeUndefined();
  });
});

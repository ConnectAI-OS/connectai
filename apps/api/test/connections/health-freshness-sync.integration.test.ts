// Integration (M8-5): a health flip updates BOTH the OAuth-side rows
// (ProviderConnection / ProviderAccount) AND the brain Connection that
// loadFreshness reads, for EVERY connected provider. The
// regression this guards: persistHealth resolved the brain Connection by the
// hyphenated OAuth connector id ("google-calendar"), but the brain key is the
// UNDERSCORE form ("google_calendar"), so the calendar brain Connection never
// matched and the OAuth status drifted from the freshness-read brain status.
//
// The connector build is INJECTED with a forced-fail refreshProbe so the pass
// runs hermetically (no live providers). OAuth refresh failures and HubSpot
// reconnect-required build failures must flip to ACTION_REQUIRED on BOTH sides.
//
// No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, err, type AppResult } from "@connectai/result";
import { CalendarConnector, GmailConnector } from "@connectai/connections";
import {
  runConnectionHealthPass,
  brainConnectorKeyForProvider,
  type HealthConnectorsBuilder,
} from "../../src/application/services/connections/health-check.js";
import { loadFreshness } from "../../src/application/services/query/freshness.js";

const CONTAINER_NAME = `connectai-m8fresh-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 56900 + Math.floor(Math.random() * 200);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let workspaceId: string;
let hubSpotProviderConnectionId: string;
let hubSpotProviderAccountId: string;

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

// Gmail and Calendar share a refreshProbe that FAILS (invalid_grant). HubSpot
// fails during build with a reconnect-required scope error.
const failingBuilder: HealthConnectorsBuilder = async (args) => {
  if (args.provider === "HUBSPOT") {
    const account = await runWithWorkspace(args.workspaceId, () =>
      prisma.providerAccount.findUnique({
        where: { id: args.providerAccountId },
        select: { status: true },
      }),
    );
    if (account?.status !== "READY") {
      return err({
        code: "PROVIDER_ACCOUNT_NOT_READY",
        message: "HubSpot account needs to be reconnected.",
        statusHint: 412,
      });
    }
    return err({
      code: "HUBSPOT_SCOPE_MISSING",
      message: "HubSpot credential is missing stored granted scopes.",
      statusHint: 412,
    });
  }

  const refreshProbe = async (): Promise<AppResult<string>> =>
    err({ code: "invalid_grant", message: "token revoked", statusHint: 401 });
  const calendar = new CalendarConnector({ refreshProbe });
  const gmail = new GmailConnector({ refreshProbe });
  // The new builder seam returns the wired Connector + its registry id for the requested provider.
  return args.provider === "GOOGLE_CALENDAR"
    ? ok({ connectorId: "google-calendar", connector: calendar })
    : ok({ connectorId: "gmail", connector: gmail });
};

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

  const ws = await prisma.workspace.create({ data: { name: "Acme" } });
  workspaceId = ws.id;

  // Seed providers, each with: a ConnectorType keyed by the REAL brain key
  // ("gmail" / "google_calendar" / "hubspot"), a READY brain Connection, and the OAuth-side
  // ProviderConnection + ProviderAccount (READY).
  for (const p of [
    {
      provider: "GMAIL" as const,
      kind: "GMAIL_MAILBOX" as const,
      credentialType: "GMAIL_OAUTH" as const,
      displayName: "Gmail",
    },
    {
      provider: "GOOGLE_CALENDAR" as const,
      kind: "GOOGLE_CALENDAR" as const,
      credentialType: "GMAIL_OAUTH" as const,
      displayName: "Google Calendar",
    },
    {
      provider: "HUBSPOT" as const,
      kind: "HUBSPOT_CRM" as const,
      credentialType: "HUBSPOT_OAUTH" as const,
      displayName: "HubSpot",
    },
  ]) {
    const key = brainConnectorKeyForProvider(p.provider);
    const ct = await prisma.connectorType.create({
      data: { key, mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: p.displayName },
    });
    await prisma.connection.create({
      data: { workspaceId, connectorTypeId: ct.id, status: "READY", lastSyncAt: new Date("2026-05-21T00:00:00Z"), config: {} },
    });
    const cred = await prisma.credential.create({
      data: { workspaceId, type: p.credentialType, label: `${key}:owner@acme.example.com` },
    });
    const pc = await prisma.providerConnection.create({
      data: { workspaceId, provider: p.provider, status: "READY", accountLabel: `${p.displayName} - owner`, credentialId: cred.id },
    });
    const pa = await prisma.providerAccount.create({
      data: {
        workspaceId,
        connectionId: pc.id,
        credentialId: cred.id,
        provider: p.provider,
        kind: p.kind,
        status: "READY",
        externalAccountId: "owner@acme.example.com",
      },
    });
    if (p.provider === "HUBSPOT") {
      hubSpotProviderConnectionId = pc.id;
      hubSpotProviderAccountId = pa.id;
    }
  }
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

describe("health flip stays in sync with the brain Connection freshness reads (M8-5)", () => {
  it("a forced flip updates the OAuth rows AND the brain Connection for EVERY provider; loadFreshness reflects it", async () => {
    const res = await runConnectionHealthPass(workspaceId, {
      client: prisma,
      buildConnectors: failingBuilder,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Every seeded provider was checked and flipped.
    expect(res.data.checked).toBe(3);
    for (const v of res.data.verdicts) {
      expect(v.verdict).toBe("ACTION_REQUIRED");
      expect(v.dbStatusWritten).toBe("ACTION_REQUIRED");
    }

    // OAuth side: every ProviderConnection + ProviderAccount is ACTION_REQUIRED.
    const pcs = await prisma.providerConnection.findMany({ where: { workspaceId }, select: { provider: true, status: true } });
    expect(pcs).toHaveLength(3);
    for (const pc of pcs) expect(pc.status).toBe("ACTION_REQUIRED");
    const pas = await prisma.providerAccount.findMany({ where: { workspaceId }, select: { provider: true, status: true } });
    for (const pa of pas) expect(pa.status).toBe("ACTION_REQUIRED");

    // Brain side: EVERY brain Connection flipped too (the M8-5 regression: the
    // calendar one, keyed "google_calendar", previously stayed READY).
    const conns = await prisma.connection.findMany({
      where: { workspaceId },
      select: { status: true, connectorType: { select: { key: true } } },
    });
    expect(conns).toHaveLength(3);
    for (const c of conns) {
      expect(c.status, `brain Connection ${c.connectorType.key} must flip`).toBe("ACTION_REQUIRED");
    }

    // Freshness (what /query stamps) reflects every source as stale.
    const f = await runWithWorkspace(workspaceId, () => loadFreshness(workspaceId, new Date(), prisma));
    expect(f.perSource).toHaveLength(3);
    for (const s of f.perSource) {
      expect(s.stale, `${s.provider} must be stale in freshness`).toBe(true);
      expect(s.status).toBe("ACTION_REQUIRED");
      expect(s.reconnectPrompt).toBeTruthy();
    }
    // Providers present by their brain key.
    const providers = f.perSource.map((s) => s.provider).sort();
    expect(providers).toEqual(["gmail", "google_calendar", "hubspot"]);
  });

  it("does not promote a disconnected HubSpot account back to ACTION_REQUIRED", async () => {
    await runWithWorkspace(workspaceId, async () => {
      await prisma.providerConnection.updateMany({
        where: { id: hubSpotProviderConnectionId, workspaceId },
        data: { status: "NOT_CONNECTED" },
      });
      await prisma.providerAccount.updateMany({
        where: { id: hubSpotProviderAccountId, workspaceId },
        data: { status: "NOT_CONNECTED", lastError: null },
      });
    });

    const res = await runConnectionHealthPass(workspaceId, {
      client: prisma,
      buildConnectors: failingBuilder,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const hubspot = res.data.verdicts.find((v) => v.provider === "HUBSPOT");
    expect(hubspot?.verdict).toBe("ERROR");
    expect(hubspot?.dbStatusWritten).toBeNull();

    const pc = await prisma.providerConnection.findUnique({
      where: { id: hubSpotProviderConnectionId },
      select: { status: true },
    });
    expect(pc?.status).toBe("NOT_CONNECTED");
    const pa = await prisma.providerAccount.findUnique({
      where: { id: hubSpotProviderAccountId },
      select: { status: true, lastError: true },
    });
    expect(pa?.status).toBe("NOT_CONNECTED");
    expect(pa?.lastError).toBe("health probe could not build connector (PROVIDER_ACCOUNT_NOT_READY)");
  });
});

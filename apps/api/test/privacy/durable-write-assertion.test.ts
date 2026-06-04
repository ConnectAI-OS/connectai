// The durable-write privacy assertion's OWN test (M1). Stands up a throwaway
// pgvector container, applies migrations, seeds a workspace, then:
//   - a CLEAN set of durable rows passes the assertion,
//   - a planted EMAIL in a Chunk fails,
//   - a planted display NAME (supplied) in a Summary fails,
//   - a planted raw SUBJECT (supplied) in a BrainFact fails,
//   - a surviving EpisodeRaw row fails.
// This proves the gate actually scans real rows and catches a leak, so M3/M4/M5
// can rely on it.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { assertNoForbiddenDurableFields } from "./durable-write-assertion.js";

const CONTAINER_NAME = `connectai-m1priv-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55444;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let connectorTypeId: string;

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
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  // Apply migrations + the manual indexes (matches db:migrate).
  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  connectorTypeId = ct.id;
}, 180_000);

// Each test gets a FRESH workspace + connection so planted-leak rows from one
// test never contaminate the next (the assertion scans ALL rows in a workspace).
async function freshWorkspace(): Promise<{ workspaceId: string; connectionId: string }> {
  const ws = await prisma.workspace.create({ data: { name: `Privacy WS ${randomUUID().slice(0, 6)}` } });
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId, status: "READY", config: {} },
  });
  return { workspaceId: ws.id, connectionId: conn.id };
}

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

async function seedCleanEpisode(
  workspaceId: string,
  connectionId: string,
  externalId: string,
): Promise<string> {
  const ep = await prisma.episode.create({
    data: {
      workspaceId,
      connectionId,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt: new Date(),
      breadcrumb: { provider: "GMAIL", externalId, permalink: `https://mail.google.com/${externalId}` },
      participantsHash: { hash: "ph_opaque_xyz" },
      synthesizedAt: new Date(),
    },
    select: { id: true },
  });
  return ep.id;
}

describe("assertNoForbiddenDurableFields", () => {
  it("passes on a clean set of derived rows", async () => {
    const { workspaceId, connectionId } = await freshWorkspace();
    const episodeId = await seedCleanEpisode(workspaceId, connectionId, `clean-${randomUUID().slice(0, 6)}`);
    const chunk = await prisma.chunk.create({
      data: {
        workspaceId,
        episodeId,
        derivedText: "The thread discusses an annual contract renewal between the owner and a customer.",
        breadcrumb: { provider: "GMAIL", externalId: "clean", permalink: "https://x" },
      },
      select: { id: true },
    });
    await prisma.brainFact.create({
      data: {
        workspaceId,
        factKey: `gmail:clean:abc`,
        kind: "DECISION",
        statement: "The customer agreed to renew the annual contract.",
        confidence: 0.9,
        validFrom: new Date(),
        breadcrumb: { provider: "GMAIL", externalId: "clean" },
      },
    });
    await prisma.summary.create({
      data: {
        workspaceId,
        granularity: "EPISODE",
        episodeId,
        summaryText: "A customer confirmed an annual renewal.",
        breadcrumbs: [{ provider: "GMAIL", externalId: "clean" }],
      },
    });
    void chunk;

    await expect(
      assertNoForbiddenDurableFields({ prisma, workspaceId }),
    ).resolves.toBeUndefined();
  });

  it("FAILS when a Chunk.derivedText carries an email address", async () => {
    const { workspaceId, connectionId } = await freshWorkspace();
    const episodeId = await seedCleanEpisode(workspaceId, connectionId, `leak-email-${randomUUID().slice(0, 6)}`);
    await prisma.chunk.create({
      data: {
        workspaceId,
        episodeId,
        derivedText: "Contact the customer at jane.doe@acme.com about the renewal.",
        breadcrumb: { provider: "GMAIL", externalId: "leak", permalink: "https://x" },
      },
    });
    await expect(
      assertNoForbiddenDurableFields({ prisma, workspaceId }),
    ).rejects.toThrow(/email address/i);
  });

  it("FAILS when a Summary carries a supplied display name", async () => {
    const { workspaceId, connectionId } = await freshWorkspace();
    const episodeId = await seedCleanEpisode(workspaceId, connectionId, `leak-name-${randomUUID().slice(0, 6)}`);
    await prisma.summary.create({
      data: {
        workspaceId,
        granularity: "EPISODE",
        episodeId,
        summaryText: "Jane Doe asked about the renewal.",
        breadcrumbs: [{ provider: "GMAIL", externalId: "leakname" }],
      },
    });
    await expect(
      assertNoForbiddenDurableFields({ prisma, workspaceId, raw: { names: ["Jane Doe"] } }),
    ).rejects.toThrow(/display name/i);
  });

  it("FAILS when a BrainFact carries a supplied raw subject", async () => {
    const { workspaceId, connectionId } = await freshWorkspace();
    const episodeId = await seedCleanEpisode(workspaceId, connectionId, `leak-subj-${randomUUID().slice(0, 6)}`);
    await prisma.brainFact.create({
      data: {
        workspaceId,
        factKey: `gmail:leaksubj:${randomUUID().slice(0, 6)}`,
        kind: "CONTEXT",
        statement: "Re: Q3 pricing proposal for the renewal.",
        confidence: 0.5,
        validFrom: new Date(),
        breadcrumb: { provider: "GMAIL", externalId: "leaksubj" },
      },
    });
    void episodeId;
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId,
        raw: { subjects: ["Q3 pricing proposal"] },
      }),
    ).rejects.toThrow(/raw subject/i);
  });

  it("FAILS when an EpisodeRaw row survives synthesis", async () => {
    const { workspaceId, connectionId } = await freshWorkspace();
    const episodeId = await seedCleanEpisode(workspaceId, connectionId, `surviving-raw-${randomUUID().slice(0, 6)}`);
    await prisma.episodeRaw.create({
      data: {
        workspaceId,
        episodeId,
        objectRef: "https://mail.google.com/surviving",
        ttlExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    await expect(
      assertNoForbiddenDurableFields({ prisma, workspaceId }),
    ).rejects.toThrow(/EpisodeRaw row\(s\) survived/i);
    // Cleanup so later tests in this file are not contaminated by the survivor.
    await prisma.episodeRaw.delete({ where: { episodeId } });
  });
});

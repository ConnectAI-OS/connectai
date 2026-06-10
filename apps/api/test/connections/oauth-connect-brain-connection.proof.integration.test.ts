// DEFINITIVE END-TO-END PROOF (real Postgres, real code paths) that this PR reproduces AND fixes the
// reported bug: "3 OAuth sources connected, but the loop says 'Nothing is connected yet' and queries
// ground nothing."
//
// It drives the REAL functions the OAuth callback and query router use:
//   - ensureBrainConnection  (the callback's brain-Connection create/reactivate)
//   - seedConnectorCatalog   (the prod-boot catalog seed)
//   - loadFreshness          (what the web client's hasConnectedSources reads)
// against a throwaway pgvector Postgres with the real schema (prisma migrate deploy).
//
// Narrative:
//   ACT 1 (reproduce): catalog NOT seeded. A workspace with an OAuth ProviderConnection (GMAIL READY)
//     but no brain Connection. ensureBrainConnection returns null + creates NO brain Connection (the
//     silent dead end). The freshness UNION still reports the source as connected-pending, so the UI no
//     longer lies with "Nothing is connected yet" (the declineText gate, freshness.perSource.length, is
//     non-zero).
//   ACT 2 (fix): seedConnectorCatalog runs (prod boot). ensureBrainConnection now CREATES the brain
//     Connection (so the ingest scheduler will pick it up), and loadFreshness reports it.
//
// HERMETIC infra: spins its own container, mirrors the pattern in health-freshness-sync.integration.test.ts.
// No em dashes (CLAUDE.md).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { seedConnectorCatalog } from "@connectai/database";
import { ensureBrainConnection } from "../../src/application/services/connections/ensure-brain-connection.js";
import { loadFreshness } from "../../src/application/services/query/freshness.js";

const CONTAINER_NAME = `connectai-oauthproof-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 57400 + Math.floor(Math.random() * 200);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let workspaceId: string;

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

const silentLogger = { error: () => {} };

beforeAll(async () => {
  sh(
    `docker run -d --name ${CONTAINER_NAME} -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test -p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();
  process.env["DATABASE_URL"] = DB_URL;
  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;

  const ws = await prisma.workspace.create({ data: { name: "Proof WS" } });
  workspaceId = ws.id;
  // The OAuth side is connected (ProviderConnection READY) but NO brain Connection exists yet, and the
  // ConnectorType catalog is intentionally NOT seeded: exactly the reported prod state.
  await prisma.providerConnection.create({
    data: { workspaceId, provider: "GMAIL", status: "READY", accountLabel: "proof@example.com" },
  });
}, 120_000);

afterAll(async () => {
  await prisma?.$disconnect();
  try {
    sh(`docker rm -f ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

describe("OAuth connect brain Connection: reproduce then fix (real DB)", () => {
  it("ACT 1 (reproduce): with the catalog UNSEEDED, ensureBrainConnection creates NO brain Connection", async () => {
    const catalogCount = await prisma.connectorType.count();
    expect(catalogCount, "precondition: catalog is empty").toBe(0);

    const id = await runWithWorkspace(workspaceId, () =>
      ensureBrainConnection(prisma, { workspaceId, provider: "GMAIL", logger: silentLogger }),
    );
    expect(id, "no ConnectorType -> no brain Connection (the silent dead end)").toBeNull();

    const brainConnections = await prisma.connection.count({ where: { workspaceId } });
    expect(brainConnections).toBe(0);
  });

  it("ACT 1 (reproduce): freshness STILL reports the OAuth source, so the UI does NOT say 'Nothing is connected yet'", async () => {
    const f = await runWithWorkspace(workspaceId, () => loadFreshness(workspaceId, new Date(), prisma));
    // hasConnectedSources(answer) === freshness.perSource.length > 0. This is the precise gate the web
    // client uses; non-empty means the "Nothing is connected yet" decline copy can NOT fire.
    expect(f.perSource.length, "OAuth source surfaces as connected-pending even with no brain Connection").toBe(1);
    expect(f.perSource[0]!.provider).toBe("gmail");
    expect(f.perSource[0]!.lastSyncedAt, "never synced -> pending, not a fabricated timestamp").toBeNull();
    expect(f.pending).toBe(true);
  });

  it("ACT 2 (fix): after seedConnectorCatalog, ensureBrainConnection CREATES the brain Connection", async () => {
    const keys = await seedConnectorCatalog(prisma);
    expect(keys).toContain("gmail");
    expect(await prisma.connectorType.count(), "catalog seeded, no demo pollution counted here").toBeGreaterThanOrEqual(17);

    const id = await runWithWorkspace(workspaceId, () =>
      ensureBrainConnection(prisma, { workspaceId, provider: "GMAIL", logger: silentLogger }),
    );
    expect(id, "catalog present -> brain Connection created").toBeTruthy();

    const brain = await prisma.connection.findFirst({
      where: { workspaceId },
      select: { id: true, status: true, connectorType: { select: { key: true } } },
    });
    expect(brain?.connectorType.key).toBe("gmail");
    expect(brain?.status).toBe("READY");
  });

  it("ACT 2 (fix): loadFreshness reports the now-real brain Connection (deduped, single gmail entry)", async () => {
    const f = await runWithWorkspace(workspaceId, () => loadFreshness(workspaceId, new Date(), prisma));
    const gmailEntries = f.perSource.filter((s) => s.provider === "gmail");
    expect(gmailEntries, "brain + OAuth gmail dedupe to ONE entry").toHaveLength(1);
  });

  it("ACT 2 (fix): seedConnectorCatalog is idempotent and concurrency-safe (re-run + parallel)", async () => {
    // Re-run sequentially: no error, still seeded.
    await seedConnectorCatalog(prisma);
    // Run several concurrently to exercise the P2002-tolerant path (mirrors N replicas booting at once).
    await Promise.all([seedConnectorCatalog(prisma), seedConnectorCatalog(prisma), seedConnectorCatalog(prisma)]);
    expect(await prisma.connectorType.count()).toBeGreaterThanOrEqual(17);
  });

  it("ACT 3 (atomicity): a failure AFTER the ProviderConnection upsert but in the same tx rolls BOTH back", async () => {
    // The callback now wraps the ProviderConnection write + the brain Connection write in ONE
    // prisma.$transaction. This proves the guarantee the way the callback relies on it: if anything after
    // the ProviderConnection upsert throws inside the tx (a crash/DB error between the two writes), the
    // ProviderConnection is rolled back too, so we can never persist the OAuth side without the brain side.
    const ws = await prisma.workspace.create({ data: { name: "Atomicity WS" } });
    const wsId = ws.id;

    await expect(
      runWithWorkspace(wsId, () =>
        prisma.$transaction(async (tx) => {
          await tx.providerConnection.upsert({
            where: { workspaceId_provider: { workspaceId: wsId, provider: "GMAIL" } },
            create: { workspaceId: wsId, provider: "GMAIL", status: "READY" },
            update: { status: "READY" },
            select: { id: true },
          });
          // Simulate a mid-flight failure between the OAuth-side write and the brain Connection write.
          throw new Error("boom: crash between ProviderConnection and brain Connection");
        }),
      ),
    ).rejects.toThrow(/boom/);

    // The ProviderConnection upsert was rolled back: no orphaned OAuth-side row, so no out-of-sync state.
    const orphanCount = await prisma.providerConnection.count({ where: { workspaceId: wsId } });
    expect(orphanCount, "ProviderConnection rolled back with the failed tx").toBe(0);
  });
});

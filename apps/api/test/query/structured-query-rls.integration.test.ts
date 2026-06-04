// Integration (PROOF): defense-in-depth RLS + a least-privilege read-only role
// for the structured_query path (agent-data-access Stage 1b').
//
// manual-views.sql already makes the q_* views fail-closed via the per-tx GUC.
// This test proves the SECOND, independent gate that manual-rls.sql adds:
//   (a) via the read-only LOGIN role, q_episodes is GUC-scoped (only wsA's rows
//       with GUC=wsA, wsB's with GUC=wsB, ZERO with no GUC);
//   (b) RLS at the BASE table: a raw SELECT over "Episode" (NOT the view) via the
//       role is ALSO workspace-scoped (only wsA's rows, ZERO with no GUC). This
//       is exactly what the view-GUC alone does not give;
//   (c) the role is SELECT-only: an INSERT as the role FAILS (permission denied);
//   (d) the SUPERUSER default client is UNAFFECTED (RLS bypassed for the owner):
//       it sees BOTH workspaces' episodes, proving the main app is not broken;
//   (e) end-to-end: structured_query (now on the read-only client) dispatched for
//       wsA returns wsA's count and for wsB returns wsB's, each cross-checked vs
//       an independent superuser prisma.episode.count.
//
// DB setup: throwaway pgvector + migrate + manual-indexes + manual-views +
// manual-rls. We then ALTER the connectai_query role (created NOLOGIN by
// manual-rls.sql) to LOGIN with a password, build a SECOND Prisma client as that
// role, and point structured_query at it via __setReadOnlyQueryPrismaForTests.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  __setQueryPrismaForTests,
  __setReadOnlyQueryPrismaForTests,
} from "../../src/application/services/query/tools/runtime-deps.js";
import { registerQueryToolBodies } from "../../src/application/services/query/tools/index.js";
import { dispatchQueryTool } from "../../src/application/services/query/tool-bus-binding.js";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-sqrls-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55451;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;
const ROLE_PASSWORD = "test_query_pw";
const ROLE_DB_URL = `postgresql://connectai_query:${ROLE_PASSWORD}@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let roleClient: import("@connectai/database").PrismaClient;
let wsA: string;
let wsB: string;

const WSA_COUNT = 4;
const WSB_COUNT = 2;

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

function makeCtx(workspaceId: string): AppContext {
  return {
    requestId: `req-${randomUUID().slice(0, 8)}`,
    actor: { userId: "user-1", workspaceId },
  } as AppContext;
}

async function seedEpisode(
  workspaceId: string,
  connectionId: string,
  externalId: string,
): Promise<void> {
  await prisma.episode.create({
    data: {
      workspaceId,
      connectionId,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt: new Date("2026-01-15T10:00:00Z"),
      breadcrumb: { provider: "GMAIL", externalId, permalink: `https://x/${externalId}` },
    },
  });
}

/** Run a raw query as the read-only role inside a tx that first sets the GUC. */
async function asRoleWithGuc(
  workspaceId: string | null,
  sql: string,
): Promise<Record<string, unknown>[]> {
  return roleClient.$transaction(async (tx) => {
    if (workspaceId !== null) {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.workspace_id', $1, true)",
        workspaceId,
      );
    }
    return tx.$queryRawUnsafe<Record<string, unknown>[]>(sql);
  });
}

function countOf(rows: Record<string, unknown>[]): number {
  const v = (rows[0] ?? {})["count"];
  return typeof v === "bigint" ? Number(v) : Number(v);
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
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-views.sql --schema ../../packages/database/prisma/schema.prisma`,
  );
  // The defense-in-depth layer under test: base-table RLS + the read-only role.
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-rls.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  // manual-rls.sql created connectai_query NOLOGIN. Give it a login + password so
  // we can build a Prisma client that actually connects AS the role (proving RLS
  // and SELECT-only bind a real, non-superuser connection).
  sh(
    `docker exec ${CONTAINER_NAME} psql -U postgres -d cobrain_test -c ` +
      `"ALTER ROLE connectai_query LOGIN PASSWORD '${ROLE_PASSWORD}'"`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  roleClient = db.createPrismaClient(ROLE_DB_URL);

  // structured_query keeps loadFreshness on the default client; its GUC-scoped
  // query runs on the read-only role client.
  __setQueryPrismaForTests(prisma);
  __setReadOnlyQueryPrismaForTests(roleClient);
  registerQueryToolBodies();

  const a = await prisma.workspace.create({ data: { name: "RLS WS A" } });
  const b = await prisma.workspace.create({ data: { name: "RLS WS B" } });
  wsA = a.id;
  wsB = b.id;

  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const connA = await prisma.connection.create({
    data: { workspaceId: wsA, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  const connB = await prisma.connection.create({
    data: { workspaceId: wsB, connectorTypeId: ct.id, status: "READY", config: {} },
  });

  for (let i = 0; i < WSA_COUNT; i++) await seedEpisode(wsA, connA.id, `a-${i}`);
  for (let i = 0; i < WSB_COUNT; i++) await seedEpisode(wsB, connB.id, `b-${i}`);
}, 180_000);

afterAll(async () => {
  __setQueryPrismaForTests(null);
  __setReadOnlyQueryPrismaForTests(null);
  try {
    if (roleClient) await roleClient.$disconnect();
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

// DRIFT GUARD (maintenance contract, mirrors manual-rls.sql header):
// these two lists are hardcoded ON PURPOSE. If a future q_* view or base table
// is added without the matching security_invoker / RLS / ws_isolation policy in
// manual-rls.sql, these assertions fail and CI catches the defense-in-depth hole.
const EXPECTED_VIEWS = [
  "q_episodes",
  "q_participants",
  "q_facts",
  "q_entities",
  "q_entity_edges",
  "q_summaries",
  "q_insights",
  "q_policies",
] as const;
const EXPECTED_TABLES = [
  "Episode",
  "EpisodeParticipant",
  "BrainFact",
  "DerivedEntity",
  "EntityEdge",
  "Summary",
  "Insight",
  "ProceduralRecord",
] as const;

describe("structured_query RLS + read-only role (defense in depth)", () => {
  it("(drift guard) every q_* view has security_invoker=true, every base table has RLS + ws_isolation policy", async () => {
    // 1. Every q_* view in the live catalog has security_invoker = true.
    const viewRows = await prisma.$queryRawUnsafe<
      { relname: string; si: string | null }[]
    >(
      `SELECT c.relname,
              (SELECT option_value FROM pg_options_to_table(c.reloptions)
                WHERE option_name = 'security_invoker') AS si
         FROM pg_class c
        WHERE c.relkind = 'v' AND c.relname LIKE 'q\\_%'`,
    );
    const viewNames = viewRows.map((r) => r.relname).sort();
    // The set of q_* views must be exactly the expected 8 (no untracked view).
    expect(viewNames).toEqual([...EXPECTED_VIEWS].sort());
    for (const row of viewRows) {
      expect(
        row.si,
        `q_* view ${row.relname} missing security_invoker=true`,
      ).toBe("true");
    }

    // 2. Every base table the views read has relrowsecurity = true.
    const rlsRows = await prisma.$queryRawUnsafe<
      { relname: string; relrowsecurity: boolean }[]
    >(
      `SELECT relname, relrowsecurity FROM pg_class WHERE relname = ANY($1)`,
      [...EXPECTED_TABLES],
    );
    expect(rlsRows.map((r) => r.relname).sort()).toEqual(
      [...EXPECTED_TABLES].sort(),
    );
    for (const row of rlsRows) {
      expect(
        row.relrowsecurity,
        `base table ${row.relname} missing ENABLE ROW LEVEL SECURITY`,
      ).toBe(true);
    }

    // 3. Each base table has a policy named ws_isolation; the set equals the 8.
    const policyRows = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_policies WHERE policyname = 'ws_isolation'`,
    );
    expect(policyRows.map((r) => r.tablename).sort()).toEqual(
      [...EXPECTED_TABLES].sort(),
    );
  });

  it("(a) q_episodes is GUC-scoped via the read-only role: wsA, wsB, and fail-closed", async () => {
    const a = await asRoleWithGuc(wsA, `SELECT count(*) FROM q_episodes`);
    expect(countOf(a)).toBe(WSA_COUNT);

    const b = await asRoleWithGuc(wsB, `SELECT count(*) FROM q_episodes`);
    expect(countOf(b)).toBe(WSB_COUNT);

    // No GUC -> the view predicate is NULL -> zero rows (fail-closed).
    const none = await asRoleWithGuc(null, `SELECT count(*) FROM q_episodes`);
    expect(countOf(none)).toBe(0);
  });

  it("(b) BASE-table RLS: a raw SELECT over \"Episode\" via the role is workspace-scoped", async () => {
    // The new defense: even hitting the BASE table directly (NOT the view), the
    // role only sees the GUC workspace's rows, and zero with no GUC.
    const a = await asRoleWithGuc(wsA, `SELECT count(*) FROM "Episode"`);
    expect(countOf(a)).toBe(WSA_COUNT);
    // Crucially NOT the all-tenants total (WSA_COUNT + WSB_COUNT).
    expect(countOf(a)).not.toBe(WSA_COUNT + WSB_COUNT);

    const none = await asRoleWithGuc(null, `SELECT count(*) FROM "Episode"`);
    expect(countOf(none)).toBe(0);
  });

  it("(c) the role is SELECT-only: an INSERT as the role fails (permission denied)", async () => {
    await expect(
      roleClient.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          "SELECT set_config('app.workspace_id', $1, true)",
          wsA,
        );
        // No connectionId / required cols even matter: the GRANT layer denies
        // INSERT before row evaluation.
        return tx.$executeRawUnsafe(
          `INSERT INTO "Episode" ("id","workspaceId","connectionId","provider","externalId","kind","occurredAt","breadcrumb") ` +
            `VALUES ('x','${wsA}','c','GMAIL','rls-insert','EMAIL_THREAD'::"EpisodeKind", now(), '{}'::jsonb)`,
        );
      }),
    ).rejects.toThrow(/permission denied/i);
  });

  it("(d) the superuser default client is unaffected: it sees BOTH workspaces", async () => {
    // RLS is NOT forced, so the owner / superuser bypasses it: the main app's
    // existing $extends tenancy is the only scoping there, and a deliberate
    // all-tenants count sees everything.
    const total = await prisma.episode.count();
    expect(total).toBe(WSA_COUNT + WSB_COUNT);
  });

  it("(e) end-to-end: structured_query (on the read-only client) returns each ws's own count", async () => {
    const resA = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      aggregate: { fn: "count" },
    });
    expect(resA.ok).toBe(true);
    if (!resA.ok) return;
    const citA = (resA.data as { citations: { id: string; statement: string }[] }).citations;
    const aggA = citA.find((c) => c.id === "sq_agg");
    const countA = Number(/:\s*(\d+)\s*$/.exec(aggA!.statement)![1]);
    const independentA = await prisma.episode.count({
      where: { workspaceId: wsA, provider: "GMAIL" },
    });
    expect(countA).toBe(WSA_COUNT);
    expect(countA).toBe(independentA);

    const resB = await dispatchQueryTool(makeCtx(wsB), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      aggregate: { fn: "count" },
    });
    expect(resB.ok).toBe(true);
    if (!resB.ok) return;
    const citB = (resB.data as { citations: { id: string; statement: string }[] }).citations;
    const aggB = citB.find((c) => c.id === "sq_agg");
    const countB = Number(/:\s*(\d+)\s*$/.exec(aggB!.statement)![1]);
    const independentB = await prisma.episode.count({
      where: { workspaceId: wsB, provider: "GMAIL" },
    });
    expect(countB).toBe(WSB_COUNT);
    expect(countB).toBe(independentB);
    expect(countB).not.toBe(WSA_COUNT);
  });
});

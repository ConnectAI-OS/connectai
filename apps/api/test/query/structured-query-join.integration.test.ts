// Integration: the PRE-MODELED cross-source JOIN path of structured_query, end
// to end through the bus, against a real pgvector DB with the q_* views + RLS
// applied.
//
// It proves the Stage 1c-2 join wiring (ED-18 surface):
//   1. the `participants_also_in` distinct-count join (cross-source: GMAIL
//      originators who ALSO appear as GOOGLE_CALENDAR attendees) returns the
//      EXACT distinct count, cross-checked against an INDEPENDENT prisma query
//      that computes the same set membership by hand;
//   2. GUC isolation STILL holds through a join: dispatched for workspace B
//      (which has no overlapping people) the SAME spec returns 0, NOT wsA's
//      count. Both joined views are GUC-fail-closed, so the join is
//      workspace-scoped by construction.
//
// Person X is a GMAIL ORIGINATOR (to the owner) AND a GOOGLE_CALENDAR attendee,
// so X is in BOTH sides of the self-join. Person Y is ONLY a GMAIL originator,
// so Y is in the left side but NOT the right. The distinct count must be 1 (X).
//
// DB setup mirrors structured-query.integration.test.ts (throwaway pgvector,
// migrate deploy, manual-indexes + manual-views + manual-rls).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  __setQueryPrismaForTests,
} from "../../src/application/services/query/tools/runtime-deps.js";
import { registerQueryToolBodies } from "../../src/application/services/query/tools/index.js";
import { dispatchQueryTool } from "../../src/application/services/query/tool-bus-binding.js";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-sqjoin-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55453;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let wsA: string;
let wsB: string;

// Opaque participant handles (NEVER display names / addresses, per database.md).
const HANDLE_X = "hash:person-x";
const HANDLE_Y = "hash:person-y";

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

const OCCURRED = new Date("2026-01-15T10:00:00Z");

async function seedEpisodeWithParticipant(
  workspaceId: string,
  connectionId: string,
  provider: string,
  kind: "EMAIL_THREAD" | "CALENDAR_EVENT",
  externalId: string,
  handle: string,
  role: "ORIGINATOR" | "PARTICIPANT",
  isOwnerSide: boolean,
): Promise<void> {
  const ep = await prisma.episode.create({
    data: {
      workspaceId,
      connectionId,
      provider,
      externalId,
      kind,
      occurredAt: OCCURRED,
      breadcrumb: { provider, externalId, permalink: `https://x/${externalId}` },
    },
  });
  await prisma.episodeParticipant.create({
    data: {
      workspaceId,
      episodeId: ep.id,
      participantHandle: handle,
      personKey: `handle:${handle}`,
      isBulk: false,
      role,
      isOwnerSide,
      provider,
      occurredAt: OCCURRED,
    },
  });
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
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-rls.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  __setQueryPrismaForTests(prisma);
  registerQueryToolBodies();

  const a = await prisma.workspace.create({ data: { name: "SQJoin WS A" } });
  const b = await prisma.workspace.create({ data: { name: "SQJoin WS B" } });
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

  // wsA: X is a GMAIL originator (not owner) AND a GOOGLE_CALENDAR attendee.
  await seedEpisodeWithParticipant(
    wsA, connA.id, "GMAIL", "EMAIL_THREAD", "a-gm-x", HANDLE_X, "ORIGINATOR", false,
  );
  await seedEpisodeWithParticipant(
    wsA, connA.id, "GOOGLE_CALENDAR", "CALENDAR_EVENT", "a-cal-x", HANDLE_X, "PARTICIPANT", false,
  );
  // wsA: Y is ONLY a GMAIL originator (no calendar appearance).
  await seedEpisodeWithParticipant(
    wsA, connA.id, "GMAIL", "EMAIL_THREAD", "a-gm-y", HANDLE_Y, "ORIGINATOR", false,
  );

  // wsB: a person who is ONLY a GMAIL originator (no overlap), so the cross-source
  // distinct count for wsB must be 0 (proving GUC isolation through the join).
  await seedEpisodeWithParticipant(
    wsB, connB.id, "GMAIL", "EMAIL_THREAD", "b-gm-z", "hash:person-z", "ORIGINATOR", false,
  );
}, 180_000);

afterAll(async () => {
  __setQueryPrismaForTests(null);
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

function aggCount(data: unknown): number {
  const d = (data ?? {}) as Record<string, unknown>;
  const citations = (d["citations"] as { id: string; statement: string }[]) ?? [];
  const agg = citations.find((c) => c.id === "sq_agg");
  expect(agg).toBeDefined();
  const m = /:\s*(\d+)\s*$/.exec(agg!.statement);
  expect(m).not.toBeNull();
  return Number(m![1]);
}

// LEFT = GMAIL non-owner ORIGINATOR participants; RIGHT (joined) =
// GOOGLE_CALENDAR participants; count DISTINCT handles in both. The `role`
// filter (enum EpisodeParticipantRole) is RESTORED here: it now compiles to
// `l."role" = $n::"EpisodeParticipantRole"`, so enum-column filtering works
// end-to-end against the real DB. The seeded GMAIL participants X and Y are both
// ORIGINATORs, so the distinct overlap is unchanged (1: only X is also in
// calendar), proving the enum cast does not change the set, just lets it run.
const JOIN_SPEC = {
  source: "participants" as const,
  filters: [
    { field: "provider", op: "eq" as const, value: "GMAIL" },
    { field: "role", op: "eq" as const, value: "ORIGINATOR" },
    { field: "isOwnerSide", op: "eq" as const, value: false },
  ],
  join: {
    on: "participants_also_in" as const,
    filters: [{ field: "provider", op: "eq" as const, value: "GOOGLE_CALENDAR" }],
  },
  aggregate: { fn: "count" as const, distinct: true, field: "participantHandle" },
};

describe("structured_query pre-modeled cross-source join (integration)", () => {
  it("participants_also_in distinct-count returns 1 for wsA (only X is in both)", async () => {
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", JOIN_SPEC);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.data as Record<string, unknown>)["declined"]).not.toBe(true);

    const toolCount = aggCount(result.data);

    // Independent cross-check: the set of GMAIL (non-owner) handles in wsA that
    // ALSO appear as a GOOGLE_CALENDAR participant in wsA.
    const gmailOriginators = await prisma.episodeParticipant.findMany({
      where: {
        workspaceId: wsA,
        provider: "GMAIL",
        role: "ORIGINATOR",
        isOwnerSide: false,
      },
      select: { participantHandle: true },
    });
    const calendarHandles = new Set(
      (
        await prisma.episodeParticipant.findMany({
          where: { workspaceId: wsA, provider: "GOOGLE_CALENDAR" },
          select: { participantHandle: true },
        })
      ).map((r) => r.participantHandle),
    );
    const overlap = new Set(
      gmailOriginators
        .map((r) => r.participantHandle)
        .filter((h) => calendarHandles.has(h)),
    );
    expect(overlap.size).toBe(1);
    expect(overlap.has(HANDLE_X)).toBe(true);
    expect(overlap.has(HANDLE_Y)).toBe(false);

    expect(toolCount).toBe(1);
    expect(toolCount).toBe(overlap.size);
  });

  it("GUC isolation through the join: the SAME spec returns 0 for wsB (no overlap)", async () => {
    const result = await dispatchQueryTool(makeCtx(wsB), "structured_query", JOIN_SPEC);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // A bare distinct-count over zero matching rows returns ONE row whose agg is
    // 0, so this is an ok aggregate result of 0 (NOT the empty-rows decline).
    const d = result.data as Record<string, unknown>;
    expect(d["declined"]).not.toBe(true);
    const toolCount = aggCount(result.data);
    expect(toolCount).toBe(0);
  });
});

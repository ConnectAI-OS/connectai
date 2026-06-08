// Integration: the structured_query tool, end to end through the bus, against a
// real pgvector DB with the q_* views applied.
//
// It proves the whole Stage 1c wiring:
//   1. a count spec dispatched through dispatchQueryTool returns the EXACT count
//      of matching rows, cross-checked against an INDEPENDENT prisma.count;
//   2. the SAME spec dispatched for workspace B returns B's count (NOT A's),
//      proving the GUC (app.workspace_id) isolation holds through the real tool
//      path (the q_* views are fail-closed on the per-transaction GUC);
//   3. an unsupported spec (bad source) returns a TYPED decline, never a thrown
//      error or a leaked compiler message.
//
// DB setup mirrors synthesis-pipeline.integration.test.ts (throwaway pgvector,
// migrate deploy, manual-indexes.sql) PLUS manual-views.sql (the tool queries
// q_* views). The tool body reads its prisma via __setQueryPrismaForTests so the
// throwaway client is what runs (the production singleton is never touched).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  __setQueryPrismaForTests,
} from "../../src/application/services/query/tools/runtime-deps.js";
import { registerQueryToolBodies } from "../../src/application/services/query/tools/index.js";
import { dispatchQueryTool } from "../../src/application/services/query/tool-bus-binding.js";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-sq-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55449;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let wsA: string;
let wsB: string;

// wsA: N GMAIL episodes in 2026 + M GMAIL episodes in 2025; wsB: a DIFFERENT count.
const N_2026 = 5;
const M_2025 = 3;
const WSB_2026 = 2;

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
  occurredAt: Date,
): Promise<void> {
  await prisma.episode.create({
    data: {
      workspaceId,
      connectionId,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt,
      breadcrumb: { provider: "GMAIL", externalId, permalink: `https://x/${externalId}` },
    },
  });
}

// Seed one ORIGINATOR (not owner-side) participant edge with an optional display label, on a
// fresh episode. The label is the database.md section 2 carve-out (a name or bare email). personKey
// is the Phase 2 DENORMALIZED merge key (defaults to "handle:<handle>", i.e. its own bucket, when
// not given); isBulk excludes automated senders from the human ranking.
async function seedParticipant(
  workspaceId: string,
  connectionId: string,
  externalId: string,
  handle: string,
  label: string | null,
  opts?: { personKey?: string; isBulk?: boolean },
): Promise<void> {
  // Dated in 2024 so these participant-carrier episodes do NOT collide with the 2026-GMAIL
  // count fixtures above (the ranking query is date-agnostic, so the year is free here).
  const occurredAt = new Date("2024-03-15T10:00:00Z");
  const ep = await prisma.episode.create({
    data: {
      workspaceId,
      connectionId,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt,
      breadcrumb: { provider: "GMAIL", externalId, permalink: `https://x/${externalId}` },
    },
  });
  await prisma.episodeParticipant.create({
    data: {
      workspaceId,
      episodeId: ep.id,
      participantHandle: handle,
      role: "ORIGINATOR",
      isOwnerSide: false,
      label,
      personKey: opts?.personKey ?? `handle:${handle}`,
      isBulk: opts?.isBulk ?? false,
      provider: "GMAIL",
      occurredAt,
    },
  });
}

// Stable opaque handles for the ranking test (mimic the 64-hex participantHandle shape).
const H1 = "11111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const H2 = "22222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const H3 = "33333333cccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
// H4 carries BOTH a "Jane Doe" name row and a bare-email row: the name-over-email preference.
const H4 = "44444444dddddddddddddddddddddddddddddddddddddddddddddddddddddddd";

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
  // The tool queries the q_* views, so apply them too (apps/api tests inline the applies).
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-views.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  // Point the tool body at the throwaway client (the singleton is never touched).
  __setQueryPrismaForTests(prisma);
  // Register the real bodies so dispatchQueryTool resolves structured_query.
  registerQueryToolBodies();

  const a = await prisma.workspace.create({ data: { name: "SQ WS A" } });
  const b = await prisma.workspace.create({ data: { name: "SQ WS B" } });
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

  // wsA: N GMAIL in 2026, M GMAIL in 2025.
  for (let i = 0; i < N_2026; i++) {
    await seedEpisode(wsA, connA.id, `a-2026-${i}`, new Date(`2026-0${(i % 9) + 1}-15T10:00:00Z`));
  }
  for (let i = 0; i < M_2025; i++) {
    await seedEpisode(wsA, connA.id, `a-2025-${i}`, new Date(`2025-0${(i % 9) + 1}-15T10:00:00Z`));
  }
  // wsB: a DIFFERENT count of 2026 GMAIL episodes.
  for (let i = 0; i < WSB_2026; i++) {
    await seedEpisode(wsB, connB.id, `b-2026-${i}`, new Date(`2026-0${(i % 9) + 1}-15T10:00:00Z`));
  }

  // wsA: ONE BrainFact whose factKey is the literal date-shaped string
  // '2026-01-01'. The date-on-TEXT-column regression test asserts a REAL
  // non-empty text=text comparison matches it (proving the cast is correctly
  // ABSENT on a TEXT column AND the comparison actually works).
  await prisma.brainFact.create({
    data: {
      workspaceId: wsA,
      factKey: "2026-01-01",
      kind: "CONTEXT",
      statement: "derived",
      confidence: 0.9,
      validFrom: new Date("2026-01-01T00:00:00Z"),
      breadcrumb: {},
    },
  });

  // wsA participant ranking fixtures (the "who emails me most" path):
  //   H1: "Jane Doe" label x2 (a real name)        -> "Jane Doe: 2".
  //   H2: a bare-email label x1                     -> "bob@acme.com: 1".
  //   H3: NO label x1                               -> short-handle fallback.
  //   H4: ONE "Jane Doe" row AND TWO bare-email rows (count 3) -> name-over-email preference,
  //       and the count 3 keeps it distinct from H1's "Jane Doe: 2".
  await seedParticipant(wsA, connA.id, "p-h1-a", H1, "Jane Doe");
  await seedParticipant(wsA, connA.id, "p-h1-b", H1, "Jane Doe");
  await seedParticipant(wsA, connA.id, "p-h2-a", H2, "bob@acme.com");
  await seedParticipant(wsA, connA.id, "p-h3-a", H3, null);
  await seedParticipant(wsA, connA.id, "p-h4-name", H4, "Jane Doe");
  await seedParticipant(wsA, connA.id, "p-h4-email1", H4, "jane.h4@acme.com");
  await seedParticipant(wsA, connA.id, "p-h4-email2", H4, "jane.h4@acme.com");

  // wsB person-merge fixtures (isolated from wsA's per-handle fixtures, so the merge assertions
  // read a clean ranking). "Jane Merged" uses TWO addresses (HM_WORK x4 + HM_HOME x3) that share
  // ONE personKey ("name:jane merged") -> must rank as ONE row "Jane Merged: 7" (4+3 merged). A
  // "GitHub" bulk cluster of SEVERAL DISTINCT notification addresses (each isBulk=true, each its OWN
  // handle-keyed personKey) must NOT appear as a merged super-contact (excluded by isBulk=false).
  const HM_WORK = "aa111111" + "0".repeat(56);
  const HM_HOME = "bb222222" + "0".repeat(56);
  const MERGED_KEY = "name:jane merged";
  for (let i = 0; i < 4; i++)
    await seedParticipant(wsB, connB.id, `b-hm-work-${i}`, HM_WORK, "Jane Merged", {
      personKey: MERGED_KEY,
    });
  for (let i = 0; i < 3; i++)
    await seedParticipant(wsB, connB.id, `b-hm-home-${i}`, HM_HOME, "Jane Merged", {
      personKey: MERGED_KEY,
    });
  // A GitHub bulk cluster: distinct notification addresses, each bulk (own handle-keyed personKey).
  const GH_HANDLES = ["gh111111", "gh222222", "gh333333", "gh444444"].map(
    (p) => p + "f".repeat(56),
  );
  for (let i = 0; i < GH_HANDLES.length; i++) {
    const h = GH_HANDLES[i]!;
    await seedParticipant(wsB, connB.id, `b-gh-${i}`, h, "GitHub", {
      personKey: h,
      isBulk: true,
    });
  }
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
  // statement folds the query context in and ends with ": <n>", e.g.
  // "count of episodes where provider = GMAIL, occurredAt on or after 2026-01-01: 12".
  const m = /:\s*(\d+)\s*$/.exec(agg!.statement);
  expect(m).not.toBeNull();
  return Number(m![1]);
}

describe("structured_query (integration, GUC-scoped through the bus)", () => {
  it("counts 2026 GMAIL episodes for wsA, matching an independent prisma.count", async () => {
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      timeRange: { field: "occurredAt", from: "2026-01-01" },
      aggregate: { fn: "count" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const toolCount = aggCount(result.data);

    // The sq_agg statement carries the query context (the GMAIL bridge the compose
    // model needs to map "episodes" to the owner's "emails" question).
    const citations = (result.data as Record<string, unknown>)["citations"] as {
      id: string;
      statement: string;
    }[];
    const aggStatement = citations.find((c) => c.id === "sq_agg")!.statement;
    expect(aggStatement).toContain("count of episodes");
    expect(aggStatement).toContain("provider = GMAIL");

    const independent = await prisma.episode.count({
      where: {
        workspaceId: wsA,
        provider: "GMAIL",
        occurredAt: { gte: new Date("2026-01-01") },
      },
    });
    expect(toolCount).toBe(N_2026);
    expect(toolCount).toBe(independent);
  });

  it("returns wsB's count for a wsB ctx, NOT wsA's (GUC isolation through the real tool path)", async () => {
    const result = await dispatchQueryTool(makeCtx(wsB), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      timeRange: { field: "occurredAt", from: "2026-01-01" },
      aggregate: { fn: "count" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const toolCount = aggCount(result.data);
    const independentB = await prisma.episode.count({
      where: {
        workspaceId: wsB,
        provider: "GMAIL",
        occurredAt: { gte: new Date("2026-01-01") },
      },
    });
    expect(toolCount).toBe(WSB_2026);
    expect(toolCount).toBe(independentB);
    // The isolation proof: wsB's count is NOT wsA's count.
    expect(toolCount).not.toBe(N_2026);
  });

  it("an eq on a TEXT column with a date-shaped value does NOT throw / leak (in-SQL cast regression)", async () => {
    // Regression: before the fix, the runner sniffed ANY ISO-date-shaped param
    // and coerced it to a Date, so `{field:'factKey', op:'eq', value:'2026-01-01'}`
    // bound a timestamp against a TEXT column and Postgres threw
    // `operator does not exist: text = timestamptz`, surfacing as a raw
    // DISPATCH_INFRA_FAILURE leak. The cast now lives in SQL gated to DATE
    // columns only, so a date-shaped value on a TEXT column stays text=text.
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      source: "facts",
      filters: [{ field: "factKey", op: "eq", value: "2026-01-01" }],
      aggregate: { fn: "count" },
    });
    // It MUST be an ok result (a real citation over the seeded BrainFact),
    // NEVER a thrown DISPATCH_INFRA_FAILURE.
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const serialized = JSON.stringify(result.data);
    // No raw PG error text anywhere in the returned value.
    expect(serialized).not.toContain("operator does not exist");
    expect(serialized).not.toContain("timestamp");

    const d = result.data as Record<string, unknown>;
    // wsA has a seeded BrainFact whose factKey is the literal '2026-01-01', so
    // this is a REAL non-empty text=text comparison: it MUST match (count >= 1),
    // proving the cast is correctly absent on a TEXT column AND the comparison
    // works (not merely "does not throw against an empty table").
    expect(d["declined"]).not.toBe(true);
    const count = aggCount(result.data);
    expect(count).toBeGreaterThanOrEqual(1);
  });

  it("a valid spec with no matching rows returns the empty-result no-grounding decline", async () => {
    // A VALID spec (compiles cleanly) over a seeded workspace, but provider
    // SLACK has zero rows seeded -> the rows.length===0 branch fires with the
    // empty-result detail (DISTINCT from the compile-decline detail). Note: a
    // bare count(*) always returns ONE row (count 0), so to exercise the
    // empty-result branch the spec must be a NON-aggregate projection (which
    // yields zero rows when nothing matches).
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "SLACK" }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const d = result.data as Record<string, unknown>;
    expect(d["declined"]).toBe(true);
    expect(d["reason"]).toBe("no-grounding");
    expect(String(d["detail"])).toBe(
      "No matching data in your connected sources.",
    );
    // Distinct from the compile-decline detail.
    expect(String(d["detail"])).not.toBe(
      "I could not turn that into a supported query.",
    );
  });

  it("an unsupported spec (bad source) returns a TYPED decline, not a thrown error / leak", async () => {
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      // The schema rejects an off-enum source at the bus boundary, so a value
      // that PASSES the schema but the compiler still declines is harder to
      // hit. Use a filter field that is not in the allowlist: the schema admits
      // any string field, but the compiler declines it (allowlist miss).
      source: "episodes",
      filters: [{ field: "not_a_real_column", op: "eq", value: "x" }],
      aggregate: { fn: "count" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const d = result.data as Record<string, unknown>;
    expect(d["declined"]).toBe(true);
    expect(d["reason"]).toBe("no-grounding");
    // The decline detail is the generic typed message, NEVER the compiler's
    // offending-string error text.
    expect(String(d["detail"])).toBe("I could not turn that into a supported query.");
    expect(String(d["detail"])).not.toContain("not_a_real_column");
    expect(Array.isArray(d["citations"])).toBe(true);
    expect((d["citations"] as unknown[]).length).toBe(0);
  });

  // The participant ranking ("who emails me most"). Phase 2 groups by the DENORMALIZED personKey
  // (merging a person's addresses into one row) and FILTERS isBulk=false (excluding automated
  // senders). The citation must render the representative LABEL per group (label-first), with the
  // opaque key only as a fallback. `ws` lets a test target wsA's per-handle fixtures or wsB's merge
  // fixtures.
  function rankParticipants(ws: string = wsA) {
    return dispatchQueryTool(makeCtx(ws), "structured_query", {
      source: "participants",
      filters: [
        { field: "role", op: "eq", value: "ORIGINATOR" },
        { field: "isOwnerSide", op: "eq", value: false },
        { field: "isBulk", op: "eq", value: false },
      ],
      groupBy: ["personKey"],
      aggregate: { fn: "count" },
      orderBy: [{ key: "agg", dir: "desc" }],
      limit: 10,
    });
  }

  it("renders the ranking LABEL-FIRST: a name, a bare email, and a short-handle fallback", async () => {
    const result = await rankParticipants();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const d = result.data as Record<string, unknown>;
    expect(d["declined"]).not.toBe(true);
    const citations = (d["citations"] as { id: string; statement: string }[]) ?? [];

    const statements = citations.map((c) => c.statement);
    // H1 (personKey handle:H1) -> "Jane Doe: 2" (a real name, count unchanged).
    expect(statements).toContain("Jane Doe: 2");
    // H2 -> the bare email (the only label) with its count.
    expect(statements).toContain("bob@acme.com: 1");
    // H3 -> NO label, so the SHORT key fallback over the grouping column (personKey "handle:333...",
    // truncated to 8 chars + "..."), never the full key.
    const h3Key = `handle:${H3}`;
    expect(statements).toContain(`${h3Key.slice(0, 8)}...: 1`);
    // The full opaque handle must NOT appear anywhere when a label exists.
    expect(JSON.stringify(statements)).not.toContain(H1);
    expect(JSON.stringify(statements)).not.toContain(H2);
    // The cited ids are still sq_row_N (the router faithfulness gate).
    for (const c of citations) expect(c.id).toMatch(/^sq_row_\d+$/);
  });

  it("prefers a real name over a bare-email label for the SAME handle", async () => {
    const result = await rankParticipants();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const d = result.data as Record<string, unknown>;
    const statements = ((d["citations"] as { statement: string }[]) ?? []).map(
      (c) => c.statement,
    );
    // H4 has BOTH "Jane Doe" and (twice) "jane.h4@acme.com": the name wins even though the
    // email label is the more frequent. Count 3 keeps it distinct from H1's "Jane Doe: 2".
    expect(statements).toContain("Jane Doe: 3");
    expect(JSON.stringify(statements)).not.toContain("jane.h4@acme.com");
  });

  it("MERGES a person's two addresses into ONE ranked row, EXCLUDES the bulk cluster", async () => {
    // The Phase 2 person-merge proof. wsB: "Jane Merged" uses TWO addresses (4 + 3 sends) that share
    // ONE personKey -> must rank as a SINGLE row "Jane Merged: 7" (the merge sums the counts). A
    // "GitHub" bulk cluster of FOUR distinct notification addresses (isBulk=true) must NOT appear as
    // a merged super-contact: the isBulk=false filter excludes them entirely.
    const result = await rankParticipants(wsB);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const d = result.data as Record<string, unknown>;
    expect(d["declined"]).not.toBe(true);
    const statements = ((d["citations"] as { statement: string }[]) ?? []).map(
      (c) => c.statement,
    );
    // ONE merged row, count 4 + 3 = 7 (NOT two split rows of 4 and 3).
    expect(statements).toContain("Jane Merged: 7");
    expect(statements.filter((s) => s.startsWith("Jane Merged")).length).toBe(1);
    expect(statements).not.toContain("Jane Merged: 4");
    expect(statements).not.toContain("Jane Merged: 3");
    // The GitHub bulk cluster is excluded: no "GitHub" row, no fabricated super-contact, and not
    // even a count-4 (the cluster size) bulk row.
    expect(JSON.stringify(statements)).not.toContain("GitHub");
    expect(statements.length).toBe(1);
  });

  it("leaves a NON-participant grouping UNCHANGED (no label lookup, generic group render)", async () => {
    // Group episodes by provider: this is NOT a participant-handle ranking, so the statement
    // must be the generic context-rich render, byte-identical to pre-label behavior.
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      source: "episodes",
      groupBy: ["provider"],
      aggregate: { fn: "count" },
      orderBy: [{ key: "agg", dir: "desc" }],
      limit: 10,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const d = result.data as Record<string, unknown>;
    const citations = (d["citations"] as { id: string; statement: string }[]) ?? [];
    const gmail = citations.find((c) => c.statement.includes("provider = GMAIL"));
    expect(gmail).toBeDefined();
    // The generic grouped render: "episodes, grouped by provider = GMAIL: count <n>".
    expect(gmail!.statement).toMatch(
      /^episodes, grouped by provider = GMAIL: count \d+$/,
    );
  });
});

// S1 (cohesive-query-planner): the classifier now routes calendar/meeting questions on
// the provider-agnostic kind=CALENDAR_EVENT instead of a hardcoded provider=GOOGLE_CALENDAR.
// This proves WHY: a kind filter spans EVERY connected calendar source (Google Calendar AND
// Calendly here), where the old provider filter saw only one. Seeded in a FRESH workspace so
// it cannot perturb the GMAIL fixtures above.
describe("structured_query: kind spans providers (S1 provider-agnostic routing)", () => {
  let wsCal = "";
  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: "SQ WS Calendar" } });
    wsCal = ws.id;
    const ct = await prisma.connectorType.create({
      data: {
        key: "google-calendar",
        mechanism: "API",
        capabilities: {},
        tosRisk: "LOW",
        displayName: "Google Calendar",
      },
    });
    const conn = await prisma.connection.create({
      data: { workspaceId: wsCal, connectorTypeId: ct.id, status: "READY", config: {} },
    });
    // Two calendar events (SAME kind, DIFFERENT providers) PLUS one non-calendar
    // (EMAIL_THREAD) episode. The email row makes the kind filter DISCRIMINATING: a
    // no-op kind filter would wrongly count 3, so kind=CALENDAR_EVENT -> 2 proves the
    // predicate is actually applied and excludes the email, not just satisfied by a
    // homogeneous fixture.
    const rows = [
      { externalId: "cal-gcal-1", provider: "GOOGLE_CALENDAR", kind: "CALENDAR_EVENT" as const },
      { externalId: "cal-cally-1", provider: "CALENDLY", kind: "CALENDAR_EVENT" as const },
      { externalId: "eml-gmail-1", provider: "GMAIL", kind: "EMAIL_THREAD" as const },
    ];
    for (const { externalId, provider, kind } of rows) {
      await prisma.episode.create({
        data: {
          workspaceId: wsCal,
          connectionId: conn.id,
          provider,
          externalId,
          kind,
          occurredAt: new Date("2026-06-15T10:00:00Z"),
          breadcrumb: { provider, externalId, permalink: `https://x/${externalId}` },
        },
      });
    }
  }, 60_000);

  it("kind=CALENDAR_EVENT spans providers and EXCLUDES non-calendar; provider filter counts ONE", async () => {
    // No-filter total: 3 (2 calendar + 1 email). If the kind filter were a no-op it would
    // also return 3, so this is the discriminating baseline.
    const total = await dispatchQueryTool(makeCtx(wsCal), "structured_query", {
      source: "episodes",
      aggregate: { fn: "count" },
    });
    expect(total.ok).toBe(true);
    if (!total.ok) return;
    expect(aggCount(total.data)).toBe(3);

    // kind=CALENDAR_EVENT spans Google Calendar + Calendly AND excludes the email row.
    const byKind = await dispatchQueryTool(makeCtx(wsCal), "structured_query", {
      source: "episodes",
      filters: [{ field: "kind", op: "eq", value: "CALENDAR_EVENT" }],
      aggregate: { fn: "count" },
    });
    expect(byKind.ok).toBe(true);
    if (!byKind.ok) return;
    expect(aggCount(byKind.data)).toBe(2); // 2 calendar, email excluded -> predicate is applied

    // The old provider-hardcoded behavior saw only ONE of the two calendar sources.
    const byProvider = await dispatchQueryTool(makeCtx(wsCal), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GOOGLE_CALENDAR" }],
      aggregate: { fn: "count" },
    });
    expect(byProvider.ok).toBe(true);
    if (!byProvider.ok) return;
    expect(aggCount(byProvider.data)).toBe(1); // the old provider-blind-spot behavior
  });
});

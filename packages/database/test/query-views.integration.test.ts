// Curated q_* query views (agent-data-access Stage 1b) integration test.
// Against a throwaway pgvector + migrations + manual-indexes + manual-views (applied by
// startThrowawayPg), it asserts the privacy invariants of the q_* query surface and proves
// the views are fail-closed and workspace-isolated on a per-transaction GUC.
//
// The load-bearing privacy guards are the STRUCTURAL invariants over information_schema:
//   (a) no q_* column is of type json/jsonb (structurally blocks breadcrumb/breadcrumbs/
//       attributes/participantsHash, all Json, even if a future edit adds one), and
//   (b) no q_* column NAME matches a PII/raw pattern.
// These do not mirror the SQL: they assert a safety property that holds no matter how the
// views are edited. The exact-allowlist EXPECTED_COLUMNS check is kept as a change-detector
// (it catches an accidental column add/remove early), but the json + regex checks are the
// real invariants. No em dashes.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startThrowawayPg, stopThrowawayPg, type PgHarness } from "./helpers/pg.js";
import { createPrismaClient, runWithWorkspace, type PrismaClient } from "../src/index.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;

const EXPECTED_COLUMNS: Record<string, string[]> = {
  q_episodes: ["workspaceId", "id", "provider", "kind", "occurredAt", "coverageState", "lastMessageDirection", "messageCount", "createdAt"],
  q_participants: ["workspaceId", "id", "episodeId", "participantHandle", "participantEntityId", "role", "isOwnerSide", "rawRoleTag", "provider", "occurredAt", "createdAt", "label", "personKey", "isBulk"],
  q_facts: ["workspaceId", "id", "factKey", "kind", "statement", "confidence", "validFrom", "validTo", "ingestedAt", "expiredAt", "status", "derivedEntityId", "episodeId"],
  q_entities: ["workspaceId", "id", "entityKey", "kind", "status", "createdAt"],
  q_entity_edges: ["workspaceId", "id", "fromEntityId", "toEntityId", "kind", "createdAt"],
  q_summaries: ["workspaceId", "id", "granularity", "episodeId", "derivedEntityId", "summaryText", "createdAt"],
  q_insights: ["workspaceId", "id", "observation", "rationale", "confidence", "insightType", "relatedEntityId", "dismissedAt", "createdAt"],
  q_policies: ["workspaceId", "id", "procedureKey", "title", "statement", "isCurrent", "status", "validFrom", "validTo", "createdAt"],
};

// Columns that must NEVER appear in any q_* view (breadcrumb / raw-id / ambiguous JSON).
const FORBIDDEN_COLUMNS = ["breadcrumb", "breadcrumbs", "attributes", "participantsHash", "externalId", "rawRef"];

// Any q_* column NAME matching this pattern is a PII/raw leak by name alone.
const PII_NAME_PATTERN = /(email|address|subject|snippet|preview|body|displayname|fullname|rawbody|sender|recipient)/i;

let wsA = "";
let wsB = "";

beforeAll(async () => {
  harness = await startThrowawayPg();
  prisma = createPrismaClient(harness.databaseUrl);

  const a = await prisma.workspace.create({ data: { name: "Views WS A" } });
  const b = await prisma.workspace.create({ data: { name: "Views WS B" } });
  wsA = a.id;
  wsB = b.id;
  const ct = await prisma.connectorType.create({ data: { key: "gmail", displayName: "Gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW" } });

  for (const ws of [wsA, wsB]) {
    await runWithWorkspace(ws, async () => {
      const conn = await prisma.connection.create({ data: { workspaceId: ws, connectorTypeId: ct.id, status: "READY", config: {} } });
      const ep = await prisma.episode.create({ data: { workspaceId: ws, connectionId: conn.id, provider: "GMAIL", externalId: `ext-${ws}`, kind: "EMAIL_THREAD", occurredAt: new Date(), breadcrumb: { provider: "gmail", externalId: `ext-${ws}` } } });
      await prisma.episodeParticipant.create({ data: { workspaceId: ws, episodeId: ep.id, participantHandle: "a".repeat(64), personKey: `handle:${"a".repeat(64)}`, isBulk: false, role: "ORIGINATOR", isOwnerSide: false, provider: "GMAIL", occurredAt: ep.occurredAt } });
      await prisma.brainFact.create({ data: { workspaceId: ws, factKey: "k1", kind: "DECISION", statement: `derived fact for ${ws}`, confidence: 0.9, validFrom: new Date(), breadcrumb: { provider: "gmail", externalId: `ext-${ws}` } } });
      const ent = await prisma.derivedEntity.create({ data: { workspaceId: ws, entityKey: "e1", kind: "PERSON", attributes: { note: "derived" }, breadcrumb: { provider: "gmail", externalId: `ext-${ws}` } } });
      await prisma.summary.create({ data: { workspaceId: ws, granularity: "ENTITY", derivedEntityId: ent.id, summaryText: `summary for ${ws}`, breadcrumbs: [] } });
      await prisma.insight.create({ data: { workspaceId: ws, observation: `insight for ${ws}`, rationale: "because", confidence: 0.8, insightType: "unanswered_email" } });
      await prisma.proceduralRecord.create({ data: { workspaceId: ws, procedureKey: "refund", title: "Refund policy", statement: "30 day refund", validFrom: new Date(), breadcrumb: { provider: "gmail", externalId: `ext-${ws}` } } });
    });
  }
}, 120_000);

afterAll(async () => {
  if (prisma) await prisma.$disconnect();
  stopThrowawayPg(harness);
});

// information_schema introspection: does NOT touch the views' rows, so it needs no GUC.
async function viewColumns(view: string): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position`, view,
  );
  return rows.map((r) => r.column_name);
}

// Run a raw query with the per-transaction GUC set to a given workspace, exactly as the
// trusted Stage 1c runtime does. set_config(..., true) is transaction-local.
async function queryWithWorkspace<T>(ws: string, sql: string, ...params: unknown[]): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SELECT set_config('app.workspace_id', $1, true)", ws);
    return tx.$queryRawUnsafe<T>(sql, ...params);
  });
}

describe("curated q_* query views", () => {
  it("every expected q_* view exists", async () => {
    const rows = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.views WHERE table_name LIKE 'q\\_%' ESCAPE '\\'`);
    const present = rows.map((r) => r.table_name).sort();
    expect(present).toEqual(Object.keys(EXPECTED_COLUMNS).sort());
  });

  // Change-detector (not the real privacy invariant): catches an accidental column add or
  // remove early. The json + regex checks below are the load-bearing safety properties.
  it.each(Object.entries(EXPECTED_COLUMNS))("%s exposes exactly its safe column allowlist", async (view, expected) => {
    const cols = await viewColumns(view);
    expect(cols.sort()).toEqual([...expected].sort());
    for (const forbidden of FORBIDDEN_COLUMNS) {
      expect(cols).not.toContain(forbidden);
    }
  });

  it("no q_* view exposes any fixed forbidden column (cross-view denylist)", async () => {
    for (const view of Object.keys(EXPECTED_COLUMNS)) {
      const cols = await viewColumns(view);
      for (const forbidden of FORBIDDEN_COLUMNS) {
        expect(cols, `${view} leaks ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  // INVARIANT (a): no q_* column may be json/jsonb. Json columns (breadcrumb, breadcrumbs,
  // attributes, participantsHash) are exactly the breadcrumb/raw surface; banning the TYPE
  // structurally blocks them even if a future edit adds a new Json column by a new name.
  it("no q_* view column is of type json or jsonb (structural breadcrumb guard)", async () => {
    const rows = await prisma.$queryRawUnsafe<{ table_name: string; column_name: string; data_type: string }[]>(
      `SELECT table_name, column_name, data_type
         FROM information_schema.columns
        WHERE table_name LIKE 'q\\_%' ESCAPE '\\'
          AND data_type IN ('json', 'jsonb')`);
    expect(rows, `json/jsonb columns leaked: ${JSON.stringify(rows)}`).toEqual([]);
  });

  // INVARIANT (b): no q_* column NAME may match a PII/raw pattern.
  it("no q_* view column name matches a PII/raw pattern", async () => {
    const rows = await prisma.$queryRawUnsafe<{ table_name: string; column_name: string }[]>(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_name LIKE 'q\\_%' ESCAPE '\\'`);
    const offenders = rows.filter((r) => PII_NAME_PATTERN.test(r.column_name));
    expect(offenders, `PII-named columns leaked: ${JSON.stringify(offenders)}`).toEqual([]);
  });

  it("views are fail-closed and workspace-isolated on the per-transaction GUC", async () => {
    // GUC set to wsA: an unscoped SELECT (no workspaceId predicate) returns ONLY wsA's rows.
    const aRows = await queryWithWorkspace<{ n: bigint }[]>(wsA, `SELECT count(*) n FROM q_participants`);
    expect(Number(aRows[0]!.n)).toBe(1);

    // GUC set to wsB: returns ONLY wsB's rows.
    const bRows = await queryWithWorkspace<{ n: bigint }[]>(wsB, `SELECT count(*) n FROM q_participants`);
    expect(Number(bRows[0]!.n)).toBe(1);

    // GUC UNSET (a plain query outside the set_config transaction): returns 0 rows: fail-closed.
    const unsetRows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM q_participants`);
    expect(Number(unsetRows[0]!.n)).toBe(0);
  });

  it("returns derived content (a fact statement) scoped by the GUC", async () => {
    // GUC=wsA: q_facts.statement contains wsA's derived fact and NONE of wsB's.
    const aRows = await queryWithWorkspace<{ statement: string }[]>(wsA, `SELECT statement FROM q_facts`);
    expect(aRows.map((r) => r.statement)).toContain(`derived fact for ${wsA}`);
    expect(aRows.every((r) => !r.statement.includes(wsB))).toBe(true);

    // GUC=wsB: contains wsB's derived fact and NOT wsA's.
    const bRows = await queryWithWorkspace<{ statement: string }[]>(wsB, `SELECT statement FROM q_facts`);
    expect(bRows.map((r) => r.statement)).toContain(`derived fact for ${wsB}`);
    expect(bRows.every((r) => !r.statement.includes(wsA))).toBe(true);
  });
});

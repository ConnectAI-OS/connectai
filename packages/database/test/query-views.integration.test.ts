// Curated q_* query views (agent-data-access Stage 1b) integration test.
// Against a throwaway pgvector + migrations + manual-indexes + manual-views (applied by
// startThrowawayPg), it asserts: every q_* view exists, exposes EXACTLY its privacy-safe
// column allowlist (and NONE of the forbidden columns), scopes by workspaceId, and returns
// derived-only content. The column-allowlist assertion is the load-bearing privacy guard:
// a forbidden column appearing in any q_* view fails the suite. No em dashes.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startThrowawayPg, stopThrowawayPg, type PgHarness } from "./helpers/pg.js";
import { createPrismaClient, runWithWorkspace, type PrismaClient } from "../src/index.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;

const EXPECTED_COLUMNS: Record<string, string[]> = {
  q_episodes: ["workspaceId", "id", "provider", "kind", "occurredAt", "coverageState", "lastMessageDirection", "messageCount", "createdAt"],
  q_participants: ["workspaceId", "id", "episodeId", "participantHandle", "participantEntityId", "role", "isOwnerSide", "rawRoleTag", "provider", "occurredAt", "createdAt"],
  q_facts: ["workspaceId", "id", "factKey", "kind", "statement", "confidence", "validFrom", "validTo", "ingestedAt", "expiredAt", "status", "derivedEntityId", "episodeId"],
  q_entities: ["workspaceId", "id", "entityKey", "kind", "status", "createdAt"],
  q_entity_edges: ["workspaceId", "id", "fromEntityId", "toEntityId", "kind", "createdAt"],
  q_summaries: ["workspaceId", "id", "granularity", "episodeId", "derivedEntityId", "clusterKey", "summaryText", "createdAt"],
  q_insights: ["workspaceId", "id", "observation", "rationale", "confidence", "insightType", "relatedEntityId", "dedupeKey", "dismissedAt", "createdAt"],
  q_policies: ["workspaceId", "id", "procedureKey", "title", "statement", "isCurrent", "status", "validFrom", "validTo", "createdAt"],
};

// Columns that must NEVER appear in any q_* view (breadcrumb / raw-id / ambiguous JSON).
const FORBIDDEN_COLUMNS = ["breadcrumb", "breadcrumbs", "attributes", "participantsHash", "externalId", "rawRef"];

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
      await prisma.episodeParticipant.create({ data: { workspaceId: ws, episodeId: ep.id, participantHandle: "a".repeat(64), role: "ORIGINATOR", isOwnerSide: false, provider: "GMAIL", occurredAt: ep.occurredAt } });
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

async function viewColumns(view: string): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position`, view,
  );
  return rows.map((r) => r.column_name);
}

describe("curated q_* query views", () => {
  it("every expected q_* view exists", async () => {
    const rows = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.views WHERE table_name LIKE 'q\\_%' ESCAPE '\\'`);
    const present = rows.map((r) => r.table_name).sort();
    expect(present).toEqual(Object.keys(EXPECTED_COLUMNS).sort());
  });

  it.each(Object.entries(EXPECTED_COLUMNS))("%s exposes exactly its safe column allowlist", async (view, expected) => {
    const cols = await viewColumns(view);
    expect(cols.sort()).toEqual([...expected].sort());
    for (const forbidden of FORBIDDEN_COLUMNS) {
      expect(cols).not.toContain(forbidden);
    }
  });

  it("no q_* view exposes any forbidden column (cross-view privacy guard)", async () => {
    for (const view of Object.keys(EXPECTED_COLUMNS)) {
      const cols = await viewColumns(view);
      for (const forbidden of FORBIDDEN_COLUMNS) {
        expect(cols, `${view} leaks ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it("q_participants scopes by workspaceId (one workspace's rows do not bleed into another)", async () => {
    const aCount = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM q_participants WHERE "workspaceId" = $1`, wsA);
    const bCount = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM q_participants WHERE "workspaceId" = $1`, wsB);
    expect(Number(aCount[0]!.n)).toBe(1);
    expect(Number(bCount[0]!.n)).toBe(1);
    // The two workspaces never share a row.
    const overlap = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM q_participants WHERE "workspaceId" = $1 AND "id" IN (SELECT "id" FROM q_participants WHERE "workspaceId" = $2)`, wsA, wsB);
    expect(Number(overlap[0]!.n)).toBe(0);
  });

  it("returns derived content (a fact statement) scoped to the workspace", async () => {
    const rows = await prisma.$queryRawUnsafe<{ statement: string }[]>(`SELECT statement FROM q_facts WHERE "workspaceId" = $1`, wsA);
    expect(rows.map((r) => r.statement)).toContain(`derived fact for ${wsA}`);
    const bRows = await prisma.$queryRawUnsafe<{ statement: string }[]>(`SELECT statement FROM q_facts WHERE "workspaceId" = $1`, wsA);
    expect(bRows.every((r) => !r.statement.includes(wsB))).toBe(true);
  });
});

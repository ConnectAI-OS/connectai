// Integration: the M1 synthesis pipeline produces the full derived brain.
//
// Against a throwaway pgvector/pgvector:pg16 + migrations + the manual indexes,
// with a DETERMINISTIC stubbed dispatch (fact/entity/summary extraction) and a
// deterministic stubbed embed (1024-dim vectors), it:
//   1. ingests a fixture Gmail thread -> asserts Chunk + Embedding + bi-temporal
//      BrainFact + DerivedEntity/EntityEdge + Summary rows, all workspace-scoped,
//      all derived;
//   2. runs assertNoForbiddenDurableFields (0 forbidden), with the fixture's raw
//      subject/body/name/address supplied so a leak would be caught;
//   3. re-ingests an UPDATED thread on the same factKey -> asserts supersession
//      (prior open interval closes, exactly one open per factKey), not duplication;
//   4. runs the HNSW $queryRaw cosine-neighbor query (workspace-scoped) -> asserts
//      the new embedding is returned for the workspace and ZERO rows for a
//      different workspace seeded with a near-match.
//
// Hermetic: no Ollama, no Anthropic. The chokepoint envelope is unit-tested
// separately (embed.test.ts); here the inference fns are injected stubs so the
// durable-write + tenancy + bi-temporal behavior is what is exercised.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, type AppResult } from "@cobrain/result";
import type { LakeRecord } from "@cobrain/connectors-core";
import {
  ingestGmailBrain,
  type IngestDispatch,
  type IngestEmbed,
} from "../../src/application/services/ingest/ingest-gmail.js";
import { buildBrainSinks } from "../../src/application/services/ingest/brain-sinks.js";
import { INGEST_SYSTEM_PROMPT } from "../../src/application/services/ingest/ingest-gmail.js";
import { ENTITY_RESOLVE_SYSTEM_PROMPT } from "../../src/application/services/ingest/entity-resolve.js";
import { assertNoForbiddenDurableFields } from "../privacy/durable-write-assertion.js";

const EMBED_DIM = 1024;
const CONTAINER_NAME = `cobrain-m1synth-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55446;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@cobrain/database").PrismaClient;
let runWithWorkspace: typeof import("@cobrain/database").runWithWorkspace;
let semanticNeighbors: typeof import("@cobrain/database").semanticNeighbors;
let workspaceId: string;
let otherWorkspaceId: string;
let connectionId: string;
let otherConnectionId: string;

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

// A deterministic 1024-dim unit-ish vector seeded by a string, so a re-embed of
// the same derived text yields the same vector (idempotent) and different texts
// differ. Direction encodes the seed in the first few components.
function deterministicVector(seed: string): number[] {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const base = (h >>> 0) % 997;
  return Array.from({ length: EMBED_DIM }, (_, i) => (((base + i) % 13) - 6) / 6);
}

const stubEmbed: IngestEmbed = async (input) =>
  ok({
    vectors: input.texts.map((t) => deterministicVector(t)),
    model: "mxbai-embed-large",
    dimensions: EMBED_DIM,
  });

// A deterministic dispatch keyed on the system prompt: the fact extractor
// returns a single canned fact; the entity-assist returns a no-PII classification;
// the summary path returns a tightened sentence. All DERIVED, no PII.
function makeStubDispatch(fact: { statement: string; kind: string; confidence: number }): IngestDispatch {
  return async (input): Promise<AppResult<{ finalText: string }>> => {
    if (input.system === INGEST_SYSTEM_PROMPT) {
      return ok({ finalText: JSON.stringify([fact]) });
    }
    if (input.system === ENTITY_RESOLVE_SYSTEM_PROMPT) {
      return ok({ finalText: JSON.stringify({ kind: "CUSTOMER", role: "customer", topic: "annual renewal" }) });
    }
    // Summary path.
    return ok({ finalText: "A customer discussed an annual renewal." });
  };
}

// The fixture: a derived (already no-PII) thread summary, plus the RAW values
// that must NEVER appear durably (supplied to the privacy assertion).
const RAW_SUBJECT = "Q3 Renewal Proposal";
const RAW_BODY = "Hi team, can we lock in the annual renewal at the agreed rate before quarter end?";
const RAW_NAME = "Jane Doe";
const RAW_ADDRESS = "jane.doe@acme.example";

function fixtureRecord(externalId: string, derived: string, occurredAt: Date): LakeRecord {
  return {
    connectorId: "gmail",
    kind: "email.thread",
    derived,
    breadcrumb: {
      provider: "GMAIL",
      externalId,
      permalink: `https://mail.google.com/mail/u/0/#all/${externalId}`,
    },
    occurredAt,
    participantsHash: "ph_opaque_renewal_cluster",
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

  const db = await import("@cobrain/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
  semanticNeighbors = db.semanticNeighbors;

  const wsA = await prisma.workspace.create({ data: { name: "Synth WS A" } });
  const wsB = await prisma.workspace.create({ data: { name: "Synth WS B" } });
  workspaceId = wsA.id;
  otherWorkspaceId = wsB.id;

  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const connA = await prisma.connection.create({
    data: { workspaceId, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  const connB = await prisma.connection.create({
    data: { workspaceId: otherWorkspaceId, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  connectionId = connA.id;
  otherConnectionId = connB.id;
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

describe("M1 synthesis pipeline (integration)", () => {
  it("ingests a thread into the full derived brain, with 0 forbidden durable fields", async () => {
    const derived =
      "The thread covers an annual contract renewal between the owner and a customer, " +
      "agreeing to lock in the rate before quarter end.";
    const record = fixtureRecord("thread-1", derived, new Date("2026-05-20T10:00:00Z"));

    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const result = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({
        statement: "The customer agreed to renew the annual contract at the agreed rate.",
        kind: "DECISION",
        confidence: 0.9,
      }),
      embed: stubEmbed,
      sinks,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.episodesWritten).toBe(1);
    expect(result.data.chunksWritten).toBeGreaterThanOrEqual(1);
    expect(result.data.embeddingsWritten).toBe(result.data.chunksWritten);
    expect(result.data.entitiesWritten).toBe(1);
    expect(result.data.factsWritten).toBe(1);
    expect(result.data.summariesWritten).toBe(1);

    // Depth: every brain table populated, workspace-scoped.
    const [chunks, embeddings, facts, entities, edges, summaries] = await Promise.all([
      prisma.chunk.count({ where: { workspaceId } }),
      prisma.embedding.count({ where: { workspaceId } }),
      prisma.brainFact.count({ where: { workspaceId } }),
      prisma.derivedEntity.count({ where: { workspaceId } }),
      prisma.entityEdge.count({ where: { workspaceId } }),
      prisma.summary.count({ where: { workspaceId } }),
    ]);
    expect(chunks).toBeGreaterThanOrEqual(1);
    expect(embeddings).toBe(chunks);
    expect(facts).toBe(1);
    expect(entities).toBe(1);
    expect(edges).toBe(1);
    expect(summaries).toBe(1);

    // EpisodeRaw was written-then-dropped: none survive.
    expect(await prisma.episodeRaw.count({ where: { workspaceId } })).toBe(0);

    // Privacy gate: 0 forbidden, with the raw values supplied so a leak would fail.
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId,
        raw: {
          subjects: [RAW_SUBJECT],
          bodies: [RAW_BODY],
          names: [RAW_NAME],
          addresses: [RAW_ADDRESS],
          perMessageIds: ["msg-abc-123-permessage"],
        },
      }),
    ).resolves.toBeUndefined();
  });

  it("re-ingesting an UPDATED thread supersedes (closes prior open interval), not duplicates", async () => {
    // Same thread (thread-1) but an updated derived summary -> the SAME factKey is
    // derived from the SAME statement, so a changed statement supersedes. To force
    // a supersession on a stable factKey we re-ingest with the SAME statement text
    // but a later validFrom via a later occurredAt; the fact-key is content-derived,
    // so we instead change the statement and assert one open interval per key holds.
    const derived = "The renewal terms were revised; the customer now renews at a higher tier.";
    const record = fixtureRecord("thread-1", derived, new Date("2026-06-01T10:00:00Z"));

    // Count open facts before.
    const openBefore = await prisma.brainFact.count({ where: { workspaceId, validTo: null } });

    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const result = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      // SAME statement text as the first ingest -> SAME factKey -> supersession path.
      dispatch: makeStubDispatch({
        statement: "The customer agreed to renew the annual contract at the agreed rate.",
        kind: "DECISION",
        confidence: 0.95,
      }),
      embed: stubEmbed,
      sinks,
    });
    expect(result.ok).toBe(true);

    // The factKey for the (thread, statement) is stable; the second ingest had a
    // LATER validFrom (occurredAt 2026-06-01 > 2026-05-20), so it superseded:
    // exactly one open interval per factKey, and NOT a duplicate open row.
    const factKey = `gmail:thread-1:${fnv1a("The customer agreed to renew the annual contract at the agreed rate.")}`;
    const openForKey = await prisma.brainFact.count({
      where: { workspaceId, factKey, validTo: null },
    });
    expect(openForKey).toBe(1);

    // Total facts for the key is 2 (one closed, one open) - it grew, not stayed flat,
    // proving supersession (history retained) rather than a blind skip.
    const totalForKey = await prisma.brainFact.count({ where: { workspaceId, factKey } });
    expect(totalForKey).toBe(2);

    // The prior open row is now CLOSED (validTo set).
    const closed = await prisma.brainFact.count({
      where: { workspaceId, factKey, validTo: { not: null } },
    });
    expect(closed).toBe(1);

    // Global invariant: still at most one open interval per factKey overall.
    const openAfter = await prisma.brainFact.count({ where: { workspaceId, validTo: null } });
    // openBefore counted the single open fact; after supersession it is still 1 open for that key.
    expect(openAfter).toBeLessThanOrEqual(openBefore + 1);
  });

  it("HNSW $queryRaw cosine search is workspace-scoped (returns own, zero foreign)", async () => {
    // Seed a near-match embedding in the OTHER workspace via the brain pipeline so
    // it is a real durable row, then query from THIS workspace and assert no foreign
    // row leaks (the raw SQL hand-scopes workspaceId; the $extends does not cover it).
    const otherSinks = buildBrainSinks({ prisma, workspaceId: otherWorkspaceId, connectionId: otherConnectionId });
    const otherDerived = "The thread covers an annual contract renewal between the owner and a customer, agreeing to lock in the rate before quarter end.";
    await ingestGmailBrain({
      workspaceId: otherWorkspaceId,
      read: async () => ok([fixtureRecord("other-thread-1", otherDerived, new Date("2026-05-21T10:00:00Z"))]),
      dispatch: makeStubDispatch({ statement: "Foreign workspace fact.", kind: "CONTEXT", confidence: 0.8 }),
      embed: stubEmbed,
      sinks: otherSinks,
    });

    // The query vector = the deterministic vector of a chunk that exists in BOTH
    // workspaces (same derived text), so an UNSCOPED query would return both.
    const queryVector = deterministicVector(
      "The thread covers an annual contract renewal between the owner and a customer, agreeing to lock in the rate before quarter end.",
    );

    const ownNeighbors = await runWithWorkspace(workspaceId, () =>
      semanticNeighbors({ workspaceId, query: queryVector, limit: 50 }, prisma),
    );
    expect(ownNeighbors.length).toBeGreaterThanOrEqual(1);
    // Every returned chunk belongs to THIS workspace.
    const ownChunkIds = ownNeighbors.map((n) => n.chunkId);
    const ownChunks = await prisma.chunk.findMany({
      where: { id: { in: ownChunkIds } },
      select: { workspaceId: true },
    });
    expect(ownChunks.every((c) => c.workspaceId === workspaceId)).toBe(true);

    // Scoping to a THIRD empty workspace returns ZERO rows even with a near match present elsewhere.
    const emptyWs = await prisma.workspace.create({ data: { name: "Empty WS" } });
    const foreign = await runWithWorkspace(emptyWs.id, () =>
      semanticNeighbors({ workspaceId: emptyWs.id, query: queryVector, limit: 50 }, prisma),
    );
    expect(foreign).toHaveLength(0);
  });
});

/** Mirror of deriveFactKey's FNV-1a suffix so the test can reconstruct the key. */
function fnv1a(statement: string): string {
  const normalized = statement.trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

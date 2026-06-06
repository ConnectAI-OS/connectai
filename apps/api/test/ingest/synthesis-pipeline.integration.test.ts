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
import { ok, type AppResult } from "@connectai/result";
import type { LakeRecord, ParticipantRef } from "@connectai/connectors-core";
import { buildParticipantRefs } from "@connectai/connections";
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
const CONTAINER_NAME = `connectai-m1synth-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55446;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let semanticNeighbors: typeof import("@connectai/database").semanticNeighbors;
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

function fixtureRecord(
  externalId: string,
  derived: string,
  occurredAt: Date,
  participants?: ParticipantRef[],
): LakeRecord {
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
    ...(participants ? { participants } : {}),
  };
}

// The activity-graph fixture: the owner originated (From), a counterparty + a cc'd party received.
// Built through the REAL buildParticipantRefs so the handles are genuine opaque digests and the
// owner's address yields isOwnerSide=true (the raw addresses are supplied to the privacy gate so a
// leak into EpisodeParticipant would be caught).
const PART_OWNER_ADDRESS = "owner@connectai.example";
const PART_COUNTERPARTY_ADDRESS = "jane.doe@acme.example";
const PART_CC_ADDRESS = "cc.party@acme.example";

function participantFixture(): ParticipantRef[] {
  return buildParticipantRefs(
    [
      {
        transientFrom: `Owner <${PART_OWNER_ADDRESS}>`,
        transientTo: [`Jane Doe <${PART_COUNTERPARTY_ADDRESS}>`],
        transientCc: [PART_CC_ADDRESS],
      },
    ],
    PART_OWNER_ADDRESS,
  );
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

  it("persists EpisodeParticipant edges (roles + owner-side), no raw PII, idempotent on re-sync", async () => {
    const partWs = await prisma.workspace.create({ data: { name: "Participants WS" } });
    const ct = await prisma.connectorType.findFirstOrThrow({ where: { key: "gmail" } });
    const conn = await prisma.connection.create({
      data: { workspaceId: partWs.id, connectorTypeId: ct.id, status: "READY", config: {} },
    });

    const participants = participantFixture();
    const derived =
      "The owner and a customer discussed an annual renewal, agreeing to lock the rate before quarter end.";
    const record = fixtureRecord(
      "part-thread-1",
      derived,
      new Date("2026-05-25T10:00:00Z"),
      participants,
    );

    const sinks = buildBrainSinks({ prisma, workspaceId: partWs.id, connectionId: conn.id });
    const result = await ingestGmailBrain({
      workspaceId: partWs.id,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({
        statement: "The customer agreed to renew the annual contract.",
        kind: "DECISION",
        confidence: 0.9,
      }),
      embed: stubEmbed,
      sinks,
    });
    expect(result.ok).toBe(true);

    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId: partWs.id, provider: "GMAIL", externalId: "part-thread-1" },
      select: { id: true, occurredAt: true },
    });

    // 1. Rows exist for the episode, workspace-scoped, provider mirrors the Episode.provider.
    const rows = await prisma.episodeParticipant.findMany({
      where: { workspaceId: partWs.id, episodeId: episode.id },
      select: {
        participantHandle: true,
        role: true,
        isOwnerSide: true,
        rawRoleTag: true,
        label: true,
        provider: true,
        occurredAt: true,
        workspaceId: true,
      },
    });
    // One ORIGINATOR (owner) + one RECIPIENT (to) + one RECIPIENT cc = 3 distinct handles.
    expect(rows).toHaveLength(participants.length);
    expect(rows.length).toBe(3);
    expect(rows.every((r) => r.workspaceId === partWs.id)).toBe(true);
    // provider mirrors the Episode.provider (the breadcrumb provider, "GMAIL"), not the connectorId.
    expect(rows.every((r) => r.provider === "GMAIL")).toBe(true);
    // occurredAt mirrors the parent Episode.occurredAt.
    expect(rows.every((r) => r.occurredAt.getTime() === episode.occurredAt.getTime())).toBe(true);

    // 2. Roles match the From/To/Cc shape: one ORIGINATOR, the recipients as RECIPIENT.
    const originators = rows.filter((r) => r.role === "ORIGINATOR");
    const recipients = rows.filter((r) => r.role === "RECIPIENT");
    expect(originators).toHaveLength(1);
    expect(recipients).toHaveLength(2);
    // The cc'd recipient carries the rawRoleTag "cc".
    expect(recipients.some((r) => r.rawRoleTag === "cc")).toBe(true);

    // 3. Owner is isOwnerSide=true; the originator is the owner. Counterparties are false.
    expect(originators[0]!.isOwnerSide).toBe(true);
    expect(recipients.every((r) => r.isOwnerSide === false)).toBe(true);

    // 3b. The carve-out display label (database.md section 2) is PERSISTED on the edge. The fixture
    //     supplies "Owner <...>" / "Jane Doe <...>" so buildParticipantRefs derives name labels; the
    //     bare-email cc party yields its address as the label. Every ref here carries a label, so the
    //     persisted rows must too (the label column maps p.label, not dropped).
    expect(rows.every((r) => r.label !== null && r.label!.length > 0)).toBe(true);
    expect(rows.some((r) => r.label === "Jane Doe")).toBe(true);
    expect(rows.some((r) => r.label === PART_CC_ADDRESS)).toBe(true);

    // 4. No raw address / name in EpisodeParticipant (the privacy gate covers it now). The fixture's
    //    participant addresses + names are supplied so a leak would be caught.
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId: partWs.id,
        raw: {
          names: ["Jane Doe", "Owner"],
          addresses: [PART_OWNER_ADDRESS, PART_COUNTERPARTY_ADDRESS, PART_CC_ADDRESS],
        },
      }),
    ).resolves.toBeUndefined();

    // 5. Idempotency: re-running the pipeline on the SAME thread does not double the row count.
    const before = await prisma.episodeParticipant.count({
      where: { workspaceId: partWs.id, episodeId: episode.id },
    });
    const reResult = await ingestGmailBrain({
      workspaceId: partWs.id,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({
        statement: "The customer agreed to renew the annual contract.",
        kind: "DECISION",
        confidence: 0.9,
      }),
      embed: stubEmbed,
      sinks,
    });
    expect(reResult.ok).toBe(true);
    const after = await prisma.episodeParticipant.count({
      where: { workspaceId: partWs.id, episodeId: episode.id },
    });
    expect(after).toBe(before);
    expect(after).toBe(3);

    // 6. NULL label: a ParticipantRef with NO label (a handle-only ref, e.g. a connector that emits
    //    no display label) persists label = NULL, never an empty string or a fabricated value.
    const labellessRef: ParticipantRef = {
      handle: "ph_labelless_party",
      role: "PARTICIPANT",
      isOwnerSide: false,
    };
    const labellessRecord = fixtureRecord(
      "part-thread-labelless",
      "A thread whose sole tracked participant carries no display label.",
      new Date("2026-05-26T10:00:00Z"),
      [labellessRef],
    );
    const labellessResult = await ingestGmailBrain({
      workspaceId: partWs.id,
      read: async () => ok([labellessRecord]),
      dispatch: makeStubDispatch({
        statement: "A label-less participant was recorded.",
        kind: "DECISION",
        confidence: 0.9,
      }),
      embed: stubEmbed,
      sinks,
    });
    expect(labellessResult.ok).toBe(true);
    const labellessEpisode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId: partWs.id, provider: "GMAIL", externalId: "part-thread-labelless" },
      select: { id: true },
    });
    const labellessRows = await prisma.episodeParticipant.findMany({
      where: { workspaceId: partWs.id, episodeId: labellessEpisode.id },
      select: { participantHandle: true, label: true },
    });
    expect(labellessRows).toHaveLength(1);
    expect(labellessRows[0]!.participantHandle).toBe("ph_labelless_party");
    expect(labellessRows[0]!.label).toBeNull();
  });

  it("re-ingesting an UPDATED thread supersedes (closes prior open interval), not duplicates", async () => {
    // Same thread (thread-1), re-ingested. The dispatched fact STATEMENT is held
    // CONSTANT across both ingests (the stub returns the same statement text), so
    // deriveFactKey produces the SAME factKey both times. The only thing that
    // differs is the episode's occurredAt: the second ingest carries a LATER
    // occurredAt (2026-06-01 > 2026-05-20), which becomes a LATER validFrom and so
    // forces the supersession (the prior open interval closes at the new validFrom,
    // the new row opens). The updated `derived` summary below only changes the
    // chunk/summary text, not the factKey.
    const derived = "The renewal terms were revised; the customer now renews at a higher tier.";
    const record = fixtureRecord("thread-1", derived, new Date("2026-06-01T10:00:00Z"));

    // Count open facts before.
    const openBefore = await prisma.brainFact.count({ where: { workspaceId, validTo: null } });

    // FIX-1: capture the episode + its chunk/embedding counts BEFORE the re-ingest,
    // so we can assert a re-ingest REPLACES chunks (clears then re-creates) rather
    // than DOUBLING them. thread-1 was ingested in the first test of this file.
    const episodeBefore = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "thread-1" },
      select: { id: true },
    });
    const chunksForEpisodeBefore = await prisma.chunk.count({
      where: { workspaceId, episodeId: episodeBefore.id },
    });
    const embeddingsBefore = await prisma.embedding.count({ where: { workspaceId } });
    expect(chunksForEpisodeBefore).toBeGreaterThanOrEqual(1);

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

    // FIX-1: re-ingesting the SAME thread yields the SAME chunk count for that
    // episode (clear-then-recreate), NOT a doubled count, and the embedding total
    // did not grow (clearEpisodeChunks dropped the prior embeddings via the
    // workspace-scoped delete before the new chunks + embeddings were written).
    const chunksForEpisodeAfter = await prisma.chunk.count({
      where: { workspaceId, episodeId: episodeBefore.id },
    });
    expect(chunksForEpisodeAfter).toBe(chunksForEpisodeBefore);
    const embeddingsAfter = await prisma.embedding.count({ where: { workspaceId } });
    expect(embeddingsAfter).toBe(embeddingsBefore);
    // Every chunk still has exactly one embedding (no orphans, no duplicates).
    const totalChunks = await prisma.chunk.count({ where: { workspaceId } });
    expect(embeddingsAfter).toBe(totalChunks);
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

  it("one failing thread does not abort the others; the summary reports the skip (FIX-2)", async () => {
    // Three threads. The MIDDLE one's persistFact sink throws (simulating a DB /
    // constraint error mid-derive). The per-record try/catch must skip it (NO-PII
    // warn) and still fully ingest threads 1 and 3.
    const skipWs = await prisma.workspace.create({ data: { name: "Skip WS" } });
    const ct = await prisma.connectorType.findFirstOrThrow({ where: { key: "gmail" } });
    const conn = await prisma.connection.create({
      data: { workspaceId: skipWs.id, connectorTypeId: ct.id, status: "READY", config: {} },
    });

    const records = [
      fixtureRecord("skip-ok-a", "Thread A: a customer confirmed a renewal date.", new Date("2026-05-10T10:00:00Z")),
      fixtureRecord("skip-boom", "Thread B: a customer asked about pricing.", new Date("2026-05-11T10:00:00Z")),
      fixtureRecord("skip-ok-c", "Thread C: a vendor proposed a delivery schedule.", new Date("2026-05-12T10:00:00Z")),
    ];

    const baseSinks = buildBrainSinks({ prisma, workspaceId: skipWs.id, connectionId: conn.id });
    // Wrap persistFact so the middle thread (skip-boom) throws; others pass through.
    const sinks = {
      ...baseSinks,
      persistFact: async (fact: Parameters<typeof baseSinks.persistFact>[0]) => {
        if (fact.breadcrumb.externalId === "skip-boom") {
          throw new Error("simulated sink failure for skip-boom");
        }
        return baseSinks.persistFact(fact);
      },
    };

    const warnings: string[] = [];
    const result = await ingestGmailBrain({
      workspaceId: skipWs.id,
      read: async () => ok(records),
      dispatch: makeStubDispatch({ statement: "A durable decision was recorded.", kind: "DECISION", confidence: 0.9 }),
      embed: stubEmbed,
      sinks,
      onWarn: (m) => warnings.push(m),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // One record skipped, the other two fully derived (threadsRead counts all 3).
    expect(result.data.threadsRead).toBe(3);
    expect(result.data.recordsSkipped).toBe(1);
    expect(result.data.summariesWritten).toBe(2);
    expect(result.data.factsWritten).toBe(2);

    // The skip warn is NO-PII: it carries only the breadcrumb provider:externalId.
    const skipWarn = warnings.find((w) => w.includes("derive stage failed"));
    expect(skipWarn).toContain("GMAIL:skip-boom");
    // It must NOT echo the derived thread text (no raw content in the warn).
    expect(skipWarn).not.toContain("pricing");

    // The two surviving threads produced durable rows; the failing one wrote no fact.
    const okFacts = await prisma.brainFact.count({ where: { workspaceId: skipWs.id } });
    expect(okFacts).toBe(2);
    // No EpisodeRaw survived for any of the three (the withRawBuffer finally drops it).
    expect(await prisma.episodeRaw.count({ where: { workspaceId: skipWs.id } })).toBe(0);
  });

  it("leaky derived text: stripEmails neutralizes the address, and the privacy assertion is non-vacuous (FIX-6)", async () => {
    // Feed a DELIBERATELY leaky derived summary (a planted email + a planted
    // display-name token) through the REAL synthesizeChunks / synthesizeSummary
    // path. The per-passage stripEmails (in both) MUST neutralize the address so
    // no durable row carries it; assertNoForbiddenDurableFields then passes for the
    // address. To prove the assertion is NON-VACUOUS (it would actually catch a
    // leak), we force-write a Chunk carrying the planted name and assert it throws.
    const leakWs = await prisma.workspace.create({ data: { name: "Leak WS" } });
    const ct = await prisma.connectorType.findFirstOrThrow({ where: { key: "gmail" } });
    const conn = await prisma.connection.create({
      data: { workspaceId: leakWs.id, connectorTypeId: ct.id, status: "READY", config: {} },
    });

    const PLANTED_EMAIL = "leaky.person@evil.example";
    const PLANTED_NAME = "Mallory Quux";
    const leakyDerived =
      `A customer (contact ${PLANTED_EMAIL}, ${PLANTED_NAME}) discussed an annual renewal ` +
      `and asked to lock the rate before quarter end.`;
    const record = fixtureRecord("leak-thread-1", leakyDerived, new Date("2026-05-22T10:00:00Z"));

    // The summary dispatch ALSO returns a leaky sentence (planted email + name), so
    // the summary path's stripEmails is exercised on the model output too.
    const leakyDispatch: IngestDispatch = async (input) => {
      if (input.system === INGEST_SYSTEM_PROMPT) {
        return ok({ finalText: JSON.stringify([{ statement: "The customer agreed to renew.", kind: "DECISION", confidence: 0.9 }]) });
      }
      if (input.system === ENTITY_RESOLVE_SYSTEM_PROMPT) {
        return ok({ finalText: JSON.stringify({ kind: "CUSTOMER", role: "customer", topic: "renewal" }) });
      }
      // Summary path: a leaky model output (email must be stripped before durable).
      return ok({ finalText: `Summary: a customer (${PLANTED_EMAIL}) discussed a renewal.` });
    };

    const sinks = buildBrainSinks({ prisma, workspaceId: leakWs.id, connectionId: conn.id });
    const result = await ingestGmailBrain({
      workspaceId: leakWs.id,
      read: async () => ok([record]),
      dispatch: leakyDispatch,
      embed: stubEmbed,
      sinks,
    });
    expect(result.ok).toBe(true);

    // 1. The planted ADDRESS was stripped everywhere (the chunk + summary stripEmails
    //    backstop fired). The privacy assertion passes with the address supplied.
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId: leakWs.id,
        raw: { addresses: [PLANTED_EMAIL] },
      }),
    ).resolves.toBeUndefined();

    // Belt-and-suspenders: no durable chunk/summary text contains the '@' address.
    const leakChunks = await prisma.chunk.findMany({ where: { workspaceId: leakWs.id }, select: { derivedText: true } });
    for (const c of leakChunks) expect(c.derivedText).not.toContain(PLANTED_EMAIL);
    const leakSummaries = await prisma.summary.findMany({ where: { workspaceId: leakWs.id }, select: { summaryText: true } });
    for (const s of leakSummaries) expect(s.summaryText).not.toContain(PLANTED_EMAIL);

    // 2. NON-VACUOUS proof: force a Chunk that DOES carry the planted name (a strip
    //    bypass / upstream regression). assertNoForbiddenDurableFields MUST throw.
    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId: leakWs.id, externalId: "leak-thread-1" },
      select: { id: true },
    });
    await runWithWorkspace(leakWs.id, () =>
      prisma.chunk.create({
        data: {
          workspaceId: leakWs.id,
          episodeId: episode.id,
          derivedText: `A customer named ${PLANTED_NAME} agreed to renew.`,
          breadcrumb: record.breadcrumb,
          tokenCount: 12,
        },
      }),
    );
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId: leakWs.id,
        raw: { names: [PLANTED_NAME], addresses: [PLANTED_EMAIL] },
      }),
    ).rejects.toThrow(/FORBIDDEN durable field/);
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

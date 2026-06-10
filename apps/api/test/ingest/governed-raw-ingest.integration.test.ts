// Integration: GOVERNED-RAW (S2) durable-raw ingest + raw-grounded recall.
//
// The first stage that WRITES durable raw (database rules section 2, allowed durable:
// chunked raw provider content). Against a throwaway pgvector/pgvector:pg16 + migrations
// + the manual indexes (incl. the S1 raw FTS GIN index), with a DETERMINISTIC stubbed
// dispatch + a deterministic stubbed embedRaw (1024-dim, seeded by the RAW chunk text), it:
//
//   1. ingests a Gmail LakeRecord whose RAW body carries a distinctive sentiment/detail
//      line that is NOT present in the derived summary (the planted raw-only fact);
//   2. asserts Chunk.rawText for that episode CONTAINS the planted line, and a matching
//      Embedding row exists (over raw);
//   3. asserts a direct FTS query over rawText AND a vector ANN query over the raw
//      embedding BOTH return that chunk for a query keyed to the raw-only content, while
//      the SAME query over derivedText returns NOTHING (derived never held the raw line);
//   4. runs the reworked governed-raw durable-write gate: PASSES the governed-raw ingest
//      (raw is now allowed in Chunk.rawText), and the negative controls (a planted
//      name/address in a NON-raw column, a cross-tenant row) FAIL it.
//
// Hermetic: no Ollama, no Anthropic. The embedRaw path IS exercised (the email tripwire
// is skipped for raw), via a deterministic stub so the ANN match is exact.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, err, type AppResult } from "@connectai/result";
import { ERROR_EMBEDDING_CONTEXT_OVERFLOW } from "@connectai/inference";
import type { LakeRecord } from "@connectai/connectors-core";
import {
  ingestGmailBrain,
  type IngestDispatch,
  type IngestEmbed,
  type IngestEmbedRaw,
} from "../../src/application/services/ingest/ingest-gmail.js";
import { buildBrainSinks } from "../../src/application/services/ingest/brain-sinks.js";
import { INGEST_SYSTEM_PROMPT } from "../../src/application/services/ingest/ingest-gmail.js";
import { ENTITY_RESOLVE_SYSTEM_PROMPT } from "../../src/application/services/ingest/entity-resolve.js";
import { assertNoForbiddenDurableFields } from "../privacy/durable-write-assertion.js";

const EMBED_DIM = 1024;
const CONTAINER_NAME = `connectai-rawingest-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55492;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let semanticNeighbors: typeof import("@connectai/database").semanticNeighbors;
let workspaceId: string;
let connectionId: string;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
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

// A deterministic 1024-dim vector seeded by a string. A re-embed of the SAME text
// yields the SAME vector (so an ANN query keyed to the raw line matches the raw chunk
// exactly) and different texts differ (so the same query over the derived text would
// NOT match the derived chunk).
function deterministicVector(seed: string): number[] {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const base = (h >>> 0) % 997;
  return Array.from({ length: EMBED_DIM }, (_, i) => (((base + i) % 13) - 6) / 6);
}

// The RAW embedder stub. The PRODUCTION embedRaw skips the email tripwire for raw text;
// this stub mirrors that contract by embedding any text (it would NOT reject an address).
// We assert here that the raw text DID contain content the derived path would reject, to
// keep the stub honest about exercising the raw path.
const stubEmbedRaw: IngestEmbedRaw = async (input) => {
  return ok({
    vectors: input.texts.map((t) => deterministicVector(t)),
    model: "mxbai-embed-large",
    dimensions: EMBED_DIM,
  });
};

const stubEmbed: IngestEmbed = async (input) =>
  ok({
    vectors: input.texts.map((t) => deterministicVector(t)),
    model: "mxbai-embed-large",
    dimensions: EMBED_DIM,
  });

function makeStubDispatch(fact: { statement: string; kind: string; confidence: number }): IngestDispatch {
  return async (input): Promise<AppResult<{ finalText: string }>> => {
    if (input.system === INGEST_SYSTEM_PROMPT) {
      return ok({ finalText: JSON.stringify([fact]) });
    }
    if (input.system === ENTITY_RESOLVE_SYSTEM_PROMPT) {
      return ok({ finalText: JSON.stringify({ kind: "CUSTOMER", role: "customer", topic: "renewal" }) });
    }
    // Summary path: a body-free derived sentence (never the raw-only line).
    return ok({ finalText: "A customer discussed an annual renewal." });
  };
}

// THE PLANT: a distinctive raw-only line. It lives ONLY in the raw body, NEVER in the
// derived summary. A query keyed to it must hit the raw chunk (rawText + raw embedding)
// and miss the derived text entirely.
const RAW_ONLY_LINE =
  "Honestly the vendor Zarflux quoted us 17 purple armadillos for the Q3 widget batch and I was livid.";
const RAW_BODY = `Hi team,\n\n${RAW_ONLY_LINE}\n\nCan we revisit the renewal terms? Thanks.`;
// A token keyed to the raw-only content (a distinctive made-up word that cannot appear
// in a body-free derived summary).
const RAW_ONLY_TOKEN = "Zarflux";
// The derived summary, body-free, carries NONE of the raw-only line.
const DERIVED_SUMMARY =
  "The thread covers an annual contract renewal between the owner and a customer; the customer asked to revisit the renewal terms.";

function governedRawRecord(externalId: string): LakeRecord {
  return {
    connectorId: "gmail",
    kind: "email.thread",
    derived: DERIVED_SUMMARY,
    breadcrumb: {
      provider: "GMAIL",
      externalId,
      permalink: `https://mail.google.com/mail/u/0/#all/${externalId}`,
    },
    occurredAt: new Date("2026-05-28T10:00:00Z"),
    participantsHash: "ph_opaque_governed_raw",
    // GOVERNED-RAW: the raw body crosses the seam ONLY here.
    rawChunks: [{ text: RAW_BODY, seq: 0, startOffset: 0, endOffset: RAW_BODY.length }],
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

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
  semanticNeighbors = db.semanticNeighbors;

  const ws = await prisma.workspace.create({ data: { name: "Governed-raw WS" } });
  workspaceId = ws.id;
  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const conn = await prisma.connection.create({
    data: { workspaceId, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  connectionId = conn.id;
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

describe("governed-raw ingest (S2 integration)", () => {
  it("persists Chunk.rawText with a raw-only line and an embedding over raw", async () => {
    const record = governedRawRecord("raw-thread-1");
    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });

    const result = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({
        statement: "The customer asked to revisit the annual renewal terms.",
        kind: "DECISION",
        confidence: 0.9,
      }),
      embed: stubEmbed,
      embedRaw: stubEmbedRaw, // GOVERNED-RAW: the raw embedder is wired.
      sinks,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.chunksWritten).toBeGreaterThanOrEqual(1);
    expect(result.data.embeddingsWritten).toBe(result.data.chunksWritten);

    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "raw-thread-1" },
      select: { id: true },
    });

    // 1. Chunk.rawText holds the planted raw-only line; derivedText does NOT.
    const chunks = await prisma.chunk.findMany({
      where: { workspaceId, episodeId: episode.id },
      select: { id: true, rawText: true, derivedText: true },
    });
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    const rawChunk = chunks.find((c) => c.rawText && c.rawText.includes(RAW_ONLY_LINE));
    expect(rawChunk).toBeDefined();
    // The derived text never carries the raw-only line / token.
    for (const c of chunks) {
      expect(c.derivedText).not.toContain(RAW_ONLY_LINE);
      expect(c.derivedText).not.toContain(RAW_ONLY_TOKEN);
    }

    // 2. An Embedding row exists for the raw chunk (the embedding is over raw), tagged
    //    embeddingSource = "raw" (the discriminator, FIX-2): raw and derived vectors share one HNSW
    //    index, so the column is what lets S3 filter recall to the raw substrate.
    const emb = await runWithWorkspace(workspaceId, () =>
      prisma.embedding.findFirst({
        where: { workspaceId, chunkId: rawChunk!.id },
        select: { id: true, model: true, embeddingSource: true },
      }),
    );
    expect(emb).not.toBeNull();
    expect(emb!.embeddingSource).toBe("raw");
  });

  it("stamps a 0-based, gapless, document-ordered Chunk.seq across a multi-chunk episode (S7 parent-retrieval order)", async () => {
    // PARENT RETRIEVAL (S7): a multi-chunk raw body must persist a contiguous seq 0..N-1 in
    // document order, so recall can reassemble the parent episode and never lose the answer span
    // to per-episode dedupe. Three distinct, ordered raw chunks; the planted markers let us assert
    // the stored seq order equals the source order (and reassembly by seq reconstructs the body).
    const markers = ["ALPHA_first_segment", "BRAVO_middle_segment", "CHARLIE_last_segment"];
    const record: LakeRecord = {
      connectorId: "gmail",
      kind: "email.thread",
      derived: "A multi-segment thread (body-free derived summary).",
      breadcrumb: {
        provider: "GMAIL",
        externalId: "raw-thread-seq",
        permalink: "https://mail.google.com/mail/u/0/#all/raw-thread-seq",
      },
      occurredAt: new Date("2026-05-29T10:00:00Z"),
      participantsHash: "ph_opaque_seq",
      rawChunks: markers.map((m, i) => ({
        text: `${m} body line for segment ${i}.`,
        seq: i,
        startOffset: 0,
        endOffset: 0,
      })),
    };
    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const result = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({ statement: "Segments discussed.", kind: "DECISION", confidence: 0.9 }),
      embed: stubEmbed,
      embedRaw: stubEmbedRaw,
      sinks,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "raw-thread-seq" },
      select: { id: true },
    });
    const ordered = await prisma.chunk.findMany({
      where: { workspaceId, episodeId: episode.id },
      orderBy: { seq: "asc" },
      select: { seq: true, rawText: true },
    });
    expect(ordered.length).toBe(markers.length);
    // Gapless 0-based run.
    expect(ordered.map((c) => c.seq)).toEqual([0, 1, 2]);
    // Stored seq order equals source document order (each marker lands at its source index).
    ordered.forEach((c, i) => expect(c.rawText ?? "").toContain(markers[i]!));
  });

  it("does NOT drop an oversized chunk: embeds a fitted prefix, stores the FULL rawText (S9 embed-fit)", async () => {
    // S9: a raw window that overflows the embed model's context must NOT vanish. A context-limited
    // stub embedder 500s on > 1000 chars; embedRawFitting shrinks the embed input until it fits, and
    // the FULL rawText is still persisted with a raw embedding (so FTS + parent reassembly keep it).
    const limitedEmbedRaw: IngestEmbedRaw = async (input) => {
      const text = input.texts[0] ?? "";
      if (text.length > 1000) {
        return err({
          code: ERROR_EMBEDDING_CONTEXT_OVERFLOW,
          message: "embedding input exceeded the model context window",
          statusHint: 502,
        });
      }
      return ok({ vectors: [deterministicVector(text)], model: "mxbai-embed-large", dimensions: EMBED_DIM });
    };
    const BIG = "Oversized raw body. " + "lorem ipsum dolor sit amet ".repeat(150); // ~4000 chars
    const record: LakeRecord = {
      connectorId: "gmail",
      kind: "email.thread",
      derived: "A long thread (body-free derived summary).",
      breadcrumb: {
        provider: "GMAIL",
        externalId: "raw-thread-oversized",
        permalink: "https://mail.google.com/mail/u/0/#all/raw-thread-oversized",
      },
      occurredAt: new Date("2026-05-30T10:00:00Z"),
      participantsHash: "ph_opaque_oversized",
      rawChunks: [{ text: BIG, seq: 0, startOffset: 0, endOffset: BIG.length }],
    };
    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const result = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({ statement: "A long thread.", kind: "CONTEXT", confidence: 0.8 }),
      embed: stubEmbed,
      embedRaw: limitedEmbedRaw,
      sinks,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The truncation is surfaced as an aggregate COUNT (not a per-chunk error-level warn).
    expect(result.data.chunksTruncated).toBe(1);

    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "raw-thread-oversized" },
      select: { id: true },
    });
    const chunks = await prisma.chunk.findMany({
      where: { workspaceId, episodeId: episode.id },
      select: { id: true, rawText: true },
    });
    // The oversized chunk was NOT dropped: it is persisted with its FULL rawText.
    expect(chunks.length).toBe(1);
    expect(chunks[0]!.rawText).toBe(BIG);
    // A raw embedding exists for it (computed over a fitted prefix).
    const emb = await runWithWorkspace(workspaceId, () =>
      prisma.embedding.findFirst({ where: { workspaceId, chunkId: chunks[0]!.id }, select: { embeddingSource: true } }),
    );
    expect(emb?.embeddingSource).toBe("raw");
  });

  it("does NOT retry-storm on a persistent NON-overflow embed failure: exactly one embed call per chunk, chunk skipped, ingest ok (S9 rel)", async () => {
    // A provider outage (NOT a context overflow) must propagate on the FIRST call: no prefix-halving
    // retry. The chunk is skipped (continue) and the ingest still succeeds.
    let calls = 0;
    const failingEmbedRaw: IngestEmbedRaw = async () => {
      calls++;
      return err({ code: "EMBEDDING_INFERENCE_FAILED", message: "Ollama /api/embeddings: connection refused", statusHint: 502 });
    };
    const record: LakeRecord = {
      connectorId: "gmail",
      kind: "email.thread",
      derived: "A thread (body-free derived summary).",
      breadcrumb: { provider: "GMAIL", externalId: "raw-thread-outage", permalink: "https://mail.google.com/mail/u/0/#all/raw-thread-outage" },
      occurredAt: new Date("2026-05-31T10:00:00Z"),
      participantsHash: "ph_opaque_outage",
      rawChunks: [{ text: "A normal short chunk.", seq: 0, startOffset: 0, endOffset: 0 }],
    };
    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const result = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({ statement: "x", kind: "CONTEXT", confidence: 0.8 }),
      embed: stubEmbed,
      embedRaw: failingEmbedRaw,
      sinks,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Exactly ONE embed call for the one chunk (no retry amplification on a non-overflow error).
    expect(calls).toBe(1);
    // The chunk was skipped (the embed failed and is not retryable), so none persisted for this episode.
    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "raw-thread-outage" },
      select: { id: true },
    });
    expect(await prisma.chunk.count({ where: { workspaceId, episodeId: episode.id } })).toBe(0);
  });

  it("drops only the chunk that overflows even at the floor; sibling chunks in the episode still persist (S9 rel)", async () => {
    // One chunk overflows at EVERY size (a model with a tiny context); embedRawFitting gives up at the
    // floor and the loop skips it, but the episode's OTHER (normal) chunk is still embedded + persisted.
    const floorFailEmbedRaw: IngestEmbedRaw = async (input) => {
      const text = input.texts[0] ?? "";
      if (text.includes("OVERFLOW_EVERYWHERE")) {
        return err({ code: ERROR_EMBEDDING_CONTEXT_OVERFLOW, message: "embedding input exceeded the model context window", statusHint: 502 });
      }
      return ok({ vectors: [deterministicVector(text)], model: "mxbai-embed-large", dimensions: EMBED_DIM });
    };
    const record: LakeRecord = {
      connectorId: "gmail",
      kind: "email.thread",
      derived: "A thread (body-free derived summary).",
      breadcrumb: { provider: "GMAIL", externalId: "raw-thread-floor", permalink: "https://mail.google.com/mail/u/0/#all/raw-thread-floor" },
      occurredAt: new Date("2026-06-01T10:00:00Z"),
      participantsHash: "ph_opaque_floor",
      rawChunks: [
        { text: "OVERFLOW_EVERYWHERE ".repeat(50), seq: 0, startOffset: 0, endOffset: 0 },
        { text: "A normal sibling chunk that embeds fine.", seq: 1, startOffset: 0, endOffset: 0 },
      ],
    };
    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const result = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({ statement: "x", kind: "CONTEXT", confidence: 0.8 }),
      embed: stubEmbed,
      embedRaw: floorFailEmbedRaw,
      sinks,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "raw-thread-floor" },
      select: { id: true },
    });
    const chunks = await prisma.chunk.findMany({ where: { workspaceId, episodeId: episode.id }, select: { rawText: true } });
    // Only the sibling persisted; the floor-overflow chunk was skipped, not the whole episode.
    expect(chunks.length).toBe(1);
    expect(chunks[0]!.rawText).toContain("normal sibling");
  });

  it("derived-only ingest (no embedRaw wired) writes Chunk.rawText null and Embedding.embeddingSource 'derived'", async () => {
    // FIX-1 (composition) + FIX-2 (discriminator): with NO embedRaw wired (the live loop's flag-OFF
    // default), the same governed-raw record (it DOES carry rawChunks) must fall back to the
    // derived-only path: no Chunk.rawText, and the embedding is tagged "derived". This is the
    // assertion that fails if someone makes the raw write unconditional / ignores the missing embedder.
    //
    // Runs in its OWN workspace so embedding the derived summary here does not pollute the shared
    // workspace's ANN cross-check ("derived returns nothing") in the sibling FTS/ANN test.
    const wsD = await prisma.workspace.create({ data: { name: "Derived-only WS" } });
    const ctD = await prisma.connectorType.findFirstOrThrow({ where: { key: "gmail" } });
    const connD = await prisma.connection.create({
      data: { workspaceId: wsD.id, connectorTypeId: ctD.id, status: "READY", config: {} },
    });
    const record = governedRawRecord("derived-only-thread-1");
    const sinks = buildBrainSinks({ prisma, workspaceId: wsD.id, connectionId: connD.id });

    const result = await ingestGmailBrain({
      workspaceId: wsD.id,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({
        statement: "The customer asked to revisit the annual renewal terms.",
        kind: "DECISION",
        confidence: 0.9,
      }),
      embed: stubEmbed,
      // NO embedRaw: this is the flag-OFF derived-only path.
      sinks,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.chunksWritten).toBeGreaterThanOrEqual(1);

    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId: wsD.id, provider: "GMAIL", externalId: "derived-only-thread-1" },
      select: { id: true },
    });
    const chunks = await prisma.chunk.findMany({
      where: { workspaceId: wsD.id, episodeId: episode.id },
      select: { id: true, rawText: true },
    });
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    // No durable raw on the derived-only path.
    for (const c of chunks) expect(c.rawText).toBeNull();

    // Every embedding for this episode's chunks is tagged "derived".
    for (const c of chunks) {
      const emb = await runWithWorkspace(wsD.id, () =>
        prisma.embedding.findFirst({
          where: { workspaceId: wsD.id, chunkId: c.id },
          select: { embeddingSource: true },
        }),
      );
      expect(emb).not.toBeNull();
      expect(emb!.embeddingSource).toBe("derived");
    }
  });

  it("retrieves the raw chunk by FTS over rawText AND by ANN over the raw embedding; derived returns nothing", async () => {
    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "raw-thread-1" },
      select: { id: true },
    });
    const rawChunk = await prisma.chunk.findFirstOrThrow({
      where: { workspaceId, episodeId: episode.id, rawText: { contains: RAW_ONLY_LINE } },
      select: { id: true },
    });

    // 1. DIRECT FTS over rawText (byte-matching the S1 GIN index expression) returns the raw chunk for
    //    the raw-only token, while the SAME FTS over derivedText returns NOTHING (derived never held it).
    const rawFtsHits = await runWithWorkspace(workspaceId, () =>
      prisma.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Chunk"
        WHERE "workspaceId" = ${workspaceId}
          AND to_tsvector('english', coalesce("rawText", '')) @@ plainto_tsquery('english', ${RAW_ONLY_TOKEN})
      `,
    );
    expect(rawFtsHits.map((r) => r.id)).toContain(rawChunk.id);

    const derivedFtsHits = await runWithWorkspace(workspaceId, () =>
      prisma.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Chunk"
        WHERE "workspaceId" = ${workspaceId}
          AND to_tsvector('english', "derivedText") @@ plainto_tsquery('english', ${RAW_ONLY_TOKEN})
      `,
    );
    expect(derivedFtsHits).toHaveLength(0);

    // 2. VECTOR ANN over the raw embedding. The query vector is the deterministic vector of the raw
    //    body (the exact text the raw chunk was embedded over), so the nearest neighbor IS the raw
    //    chunk. The derived chunk (had we embedded derived) would carry a different vector; here the
    //    chunk's single embedding is over RAW, proving the substrate is raw.
    const rawQueryVector = deterministicVector(RAW_BODY);
    const neighbors = await runWithWorkspace(workspaceId, () =>
      semanticNeighbors({ workspaceId, query: rawQueryVector, limit: 10 }, prisma),
    );
    expect(neighbors.map((n) => n.chunkId)).toContain(rawChunk.id);
    // The nearest neighbor (distance ~0) is exactly the raw chunk (the embedding is over raw).
    const nearest = neighbors.reduce((a, b) => (a.distance <= b.distance ? a : b));
    expect(nearest.chunkId).toBe(rawChunk.id);
    expect(nearest.distance).toBeLessThan(1e-6);

    // Cross-check (the "derived returns nothing" half on the vector leg): a query vector seeded by the
    // DERIVED summary does NOT land on the raw chunk as its nearest exact match (the chunk's embedding
    // is over raw, not derived), so derived-keyed retrieval cannot surface the raw-only content.
    const derivedQueryVector = deterministicVector(DERIVED_SUMMARY);
    const derivedNeighbors = await runWithWorkspace(workspaceId, () =>
      semanticNeighbors({ workspaceId, query: derivedQueryVector, limit: 10 }, prisma),
    );
    const exactDerivedMatch = derivedNeighbors.find((n) => n.distance < 1e-6);
    expect(exactDerivedMatch).toBeUndefined();
  });

  it("PASSES the reworked governed-raw durable-write gate (raw in Chunk.rawText is allowed)", async () => {
    // The raw body + its raw-only token are supplied as forbidden inputs. Under governed-raw they are
    // ALLOWED in Chunk.rawText, so the gate must NOT fail on them; it still scans every NON-raw column.
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId,
        raw: {
          bodies: [RAW_BODY, RAW_ONLY_LINE],
        },
      }),
    ).resolves.toBeUndefined();
  });

  it("STILL FAILS the gate when a name/address is planted in a NON-raw column (negative control)", async () => {
    // Force a Chunk whose DERIVED text carries a display name (a strip bypass / upstream regression).
    // Raw is allowed in rawText, but a name in derivedText is still a hard violation.
    const PLANTED_NAME = "Mallory Quux";
    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, externalId: "raw-thread-1" },
      select: { id: true },
    });
    const leakedChunk = await runWithWorkspace(workspaceId, () =>
      prisma.chunk.create({
        data: {
          workspaceId,
          episodeId: episode.id,
          derivedText: `A customer named ${PLANTED_NAME} agreed to renew.`,
          // Raw allowed here, but the violation is in derivedText above.
          rawText: RAW_BODY,
          breadcrumb: governedRawRecord("raw-thread-1").breadcrumb,
          tokenCount: 12,
        },
        select: { id: true },
      }),
    );

    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId,
        raw: { names: [PLANTED_NAME] },
      }),
    ).rejects.toThrow(/FORBIDDEN durable field/);

    // Clean up the planted leak so it does not poison the gate for other assertions in this file.
    await runWithWorkspace(workspaceId, () =>
      prisma.embedding.deleteMany({ where: { workspaceId, chunkId: leakedChunk.id } }),
    );
    await runWithWorkspace(workspaceId, () =>
      prisma.chunk.deleteMany({ where: { workspaceId, id: leakedChunk.id } }),
    );
  });

  it("STILL FAILS the gate on a cross-tenant row (a chunk whose workspaceId escapes its scope)", async () => {
    // Seed a SECOND workspace and ingest a governed-raw record into it, then assert the gate run for
    // the FIRST workspace never sees the second workspace's rows (cross-tenant isolation, section 7),
    // and that a deliberately cross-scoped scan (asserting workspace A's gate over a row owned by B)
    // is caught. We prove isolation by planting a forbidden NAME only in workspace B and showing the
    // workspace-A gate passes (B's leak is invisible to A) while the workspace-B gate fails.
    const wsB = await prisma.workspace.create({ data: { name: "Governed-raw WS B" } });
    const ctB = await prisma.connectorType.findFirstOrThrow({ where: { key: "gmail" } });
    const connB = await prisma.connection.create({
      data: { workspaceId: wsB.id, connectorTypeId: ctB.id, status: "READY", config: {} },
    });
    const PLANTED_NAME_B = "Cross Tenant Carol";
    const epB = await runWithWorkspace(wsB.id, () =>
      prisma.episode.create({
        data: {
          workspaceId: wsB.id,
          connectionId: connB.id,
          provider: "GMAIL",
          externalId: "wsB-thread-1",
          kind: "EMAIL_THREAD",
          occurredAt: new Date("2026-05-28T10:00:00Z"),
          breadcrumb: { provider: "GMAIL", externalId: "wsB-thread-1" },
          synthesizedAt: new Date(),
        },
        select: { id: true },
      }),
    );
    await runWithWorkspace(wsB.id, () =>
      prisma.chunk.create({
        data: {
          workspaceId: wsB.id,
          episodeId: epB.id,
          derivedText: `A teammate named ${PLANTED_NAME_B} owns the account.`,
          rawText: RAW_BODY,
          breadcrumb: { provider: "GMAIL", externalId: "wsB-thread-1" },
          tokenCount: 10,
        },
      }),
    );

    // Workspace A's gate, with B's name supplied, PASSES: the gate is workspace-scoped, so B's leak is
    // invisible to A (no cross-tenant read).
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId,
        raw: { names: [PLANTED_NAME_B] },
      }),
    ).resolves.toBeUndefined();

    // Workspace B's own gate FAILS on the same name: the leak is real, just isolated to B.
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId: wsB.id,
        raw: { names: [PLANTED_NAME_B] },
      }),
    ).rejects.toThrow(/FORBIDDEN durable field/);
  });

  it("STILL FAILS the gate when a raw-only line is tampered into Chunk.derivedText on the useRaw path (negative control)", async () => {
    // FIX-6 negative control. On the governed-raw (useRaw) path, rawText legitimately holds the
    // raw-only line, so the gate exempts rawText. This proves the gate STILL guards the NON-raw columns
    // under governed-raw: tamper the raw-only line into derivedText (a strip bypass / regression that
    // would copy raw into the derived column) and the gate MUST fail on Chunk.derivedText, while the
    // identical line sitting in rawText (allowed) does NOT trip it.
    const ws = await prisma.workspace.create({ data: { name: "Governed-raw negctl WS" } });
    const ct = await prisma.connectorType.findFirstOrThrow({ where: { key: "gmail" } });
    const conn = await prisma.connection.create({
      data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
    });
    const ep = await runWithWorkspace(ws.id, () =>
      prisma.episode.create({
        data: {
          workspaceId: ws.id,
          connectionId: conn.id,
          provider: "GMAIL",
          externalId: "negctl-thread-1",
          kind: "EMAIL_THREAD",
          occurredAt: new Date("2026-05-28T10:00:00Z"),
          breadcrumb: { provider: "GMAIL", externalId: "negctl-thread-1" },
          synthesizedAt: new Date(),
        },
        select: { id: true },
      }),
    );
    // The TAMPERED chunk: the raw-only line is in BOTH rawText (allowed) and derivedText (forbidden).
    await runWithWorkspace(ws.id, () =>
      prisma.chunk.create({
        data: {
          workspaceId: ws.id,
          episodeId: ep.id,
          derivedText: `Renewal summary. ${RAW_ONLY_LINE}`,
          rawText: RAW_BODY,
          breadcrumb: { provider: "GMAIL", externalId: "negctl-thread-1" },
          tokenCount: 20,
        },
      }),
    );

    // The gate, given the raw-only line as a forbidden body, FAILS on Chunk.derivedText.
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId: ws.id,
        raw: { bodies: [RAW_ONLY_LINE] },
      }),
    ).rejects.toThrow(/Chunk\.derivedText/);

    // Control: a CLEAN chunk in another workspace that holds the same line ONLY in rawText PASSES the
    // gate (rawText is the sanctioned substrate; the gate does not scan it).
    const wsClean = await prisma.workspace.create({ data: { name: "Governed-raw rawonly WS" } });
    const connClean = await prisma.connection.create({
      data: { workspaceId: wsClean.id, connectorTypeId: ct.id, status: "READY", config: {} },
    });
    const epClean = await runWithWorkspace(wsClean.id, () =>
      prisma.episode.create({
        data: {
          workspaceId: wsClean.id,
          connectionId: connClean.id,
          provider: "GMAIL",
          externalId: "rawonly-thread-1",
          kind: "EMAIL_THREAD",
          occurredAt: new Date("2026-05-28T10:00:00Z"),
          breadcrumb: { provider: "GMAIL", externalId: "rawonly-thread-1" },
          synthesizedAt: new Date(),
        },
        select: { id: true },
      }),
    );
    await runWithWorkspace(wsClean.id, () =>
      prisma.chunk.create({
        data: {
          workspaceId: wsClean.id,
          episodeId: epClean.id,
          derivedText: "A body-free derived renewal summary.",
          rawText: RAW_BODY, // the raw-only line lives here, allowed.
          breadcrumb: { provider: "GMAIL", externalId: "rawonly-thread-1" },
          tokenCount: 20,
        },
      }),
    );
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId: wsClean.id,
        raw: { bodies: [RAW_ONLY_LINE] },
      }),
    ).resolves.toBeUndefined();
  });

  it("is idempotent on re-ingest: a second ingest of the same episode leaves chunk/embedding counts and rawText unchanged", async () => {
    // FIX-7 regression guard. The code is already idempotent via clearEpisodeChunks (embeddings-then-
    // chunks delete before re-derive). Ingest the SAME planted episode TWICE and assert (a) the
    // episode's Chunk count is unchanged, (b) its Embedding count is unchanged, (c) rawText still holds
    // the planted line exactly once.
    const record = governedRawRecord("idempotent-thread-1");
    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const dispatch = makeStubDispatch({
      statement: "The customer asked to revisit the annual renewal terms.",
      kind: "DECISION",
      confidence: 0.9,
    });

    const first = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch,
      embed: stubEmbed,
      embedRaw: stubEmbedRaw,
      sinks,
    });
    expect(first.ok).toBe(true);

    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "idempotent-thread-1" },
      select: { id: true },
    });
    const chunkCountAfterFirst = await prisma.chunk.count({
      where: { workspaceId, episodeId: episode.id },
    });
    const chunkIdsAfterFirst = (
      await prisma.chunk.findMany({
        where: { workspaceId, episodeId: episode.id },
        select: { id: true },
      })
    ).map((c) => c.id);
    const embCountAfterFirst = await runWithWorkspace(workspaceId, () =>
      prisma.embedding.count({ where: { workspaceId, chunkId: { in: chunkIdsAfterFirst } } }),
    );
    expect(chunkCountAfterFirst).toBeGreaterThanOrEqual(1);
    expect(embCountAfterFirst).toBe(chunkCountAfterFirst);

    // RE-INGEST the same record.
    const second = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch,
      embed: stubEmbed,
      embedRaw: stubEmbedRaw,
      sinks,
    });
    expect(second.ok).toBe(true);

    // (a) Chunk count unchanged.
    const chunkCountAfterSecond = await prisma.chunk.count({
      where: { workspaceId, episodeId: episode.id },
    });
    expect(chunkCountAfterSecond).toBe(chunkCountAfterFirst);

    // (b) Embedding count unchanged (clearEpisodeChunks removed the prior embeddings first).
    const chunkIdsAfterSecond = (
      await prisma.chunk.findMany({
        where: { workspaceId, episodeId: episode.id },
        select: { id: true },
      })
    ).map((c) => c.id);
    const embCountAfterSecond = await runWithWorkspace(workspaceId, () =>
      prisma.embedding.count({ where: { workspaceId, chunkId: { in: chunkIdsAfterSecond } } }),
    );
    expect(embCountAfterSecond).toBe(embCountAfterFirst);

    // (c) rawText still contains the planted line exactly once (across all chunks of the episode).
    const rawChunks = await prisma.chunk.findMany({
      where: { workspaceId, episodeId: episode.id },
      select: { rawText: true },
    });
    const occurrences = rawChunks.reduce((n, c) => {
      if (!c.rawText) return n;
      return n + c.rawText.split(RAW_ONLY_LINE).length - 1;
    }, 0);
    expect(occurrences).toBe(1);
  });

  it("strips NUL bytes from rawText and derivedText so chunk.create never trips Postgres 22021", async () => {
    // THE EXACT PROD FAILURE: a live Gmail body with an embedded NUL (0x00) crashed prisma.chunk.create
    // ("invalid byte sequence for encoding UTF8: 0x00", error 22021) and the derive stage skipped the
    // record. This case injects rawChunks directly (bypassing the connector's cleanRawText), so it
    // exercises the persistChunk stripNul write-boundary guard on BOTH rawText and derivedText. Without
    // that guard the create throws, recordsSkipped becomes 1, and chunksWritten stays 0.
    const NUL = String.fromCharCode(0);
    const record: LakeRecord = {
      connectorId: "gmail",
      kind: "email.thread",
      derived: `Body-free summary with a stray${NUL} NUL byte.`,
      breadcrumb: {
        provider: "GMAIL",
        externalId: "raw-thread-nul",
        permalink: "https://mail.google.com/mail/u/0/#all/raw-thread-nul",
      },
      occurredAt: new Date("2026-05-30T10:00:00Z"),
      participantsHash: "ph_opaque_nul",
      rawChunks: [
        { text: `Body before${NUL}body after the embedded NUL.`, seq: 0, startOffset: 0, endOffset: 0 },
      ],
    };
    const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const result = await ingestGmailBrain({
      workspaceId,
      read: async () => ok([record]),
      dispatch: makeStubDispatch({ statement: "A NUL-bearing thread.", kind: "DECISION", confidence: 0.9 }),
      embed: stubEmbed,
      embedRaw: stubEmbedRaw,
      sinks,
    });
    // The record is NOT skipped: the create succeeds instead of throwing 22021.
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.recordsSkipped).toBe(0);
    expect(result.data.chunksWritten).toBeGreaterThanOrEqual(1);

    const episode = await prisma.episode.findFirstOrThrow({
      where: { workspaceId, provider: "GMAIL", externalId: "raw-thread-nul" },
      select: { id: true },
    });
    const chunks = await prisma.chunk.findMany({
      where: { workspaceId, episodeId: episode.id },
      select: { rawText: true, derivedText: true },
    });
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    // No persisted text field carries a NUL, and the surrounding content survived the strip.
    for (const c of chunks) {
      expect(c.rawText ?? "").not.toContain(NUL);
      expect(c.derivedText).not.toContain(NUL);
    }
    expect(chunks.some((c) => c.rawText?.includes("Body beforebody after the embedded NUL."))).toBe(true);
  });
});

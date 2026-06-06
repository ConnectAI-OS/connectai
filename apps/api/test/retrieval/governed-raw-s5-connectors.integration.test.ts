// Integration: S5 (connector raw-emit rollout). The proof that EVERY non-Gmail connector
// (Calendar, Slack, Notion, Granola) now emits durable raw exactly like Gmail, so each source
// is queryable under S3's raw-only retrieval (it returned NOTHING before this stage).
//
// For each of the four connectors this drives the REAL connector with an offline fixture
// (no network), ingests the emitted LakeRecord through the SAME generic ingest pipeline
// (ingestGmailBrain, source-agnostic over rawChunks) with a hermetic embedRaw, then asserts:
//   1. the connector emitted rawChunks carrying a planted line NOT in the derived summary;
//   2. Chunk.rawText for the episode contains the planted line;
//   3. an Embedding row tagged embeddingSource='raw' exists for the raw chunk;
//   4. S3 hybrid search (FTS-over-rawText leg) returns that chunk for a query keyed to the
//      raw-only token, while the SAME FTS over derivedText returns NOTHING (the previously-
//      unqueryable proof).
// Plus a CROSS-SOURCE fusion test: a single dense query (no source filter) returns raw chunks
// from Gmail AND at least one other provider, fused.
//
// Hermetic: deterministic vectors (no Ollama). Throwaway pgvector container + migrations +
// manual indexes. Run with --no-file-parallelism (host Docker port-contention flake).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, type AppResult } from "@connectai/result";
import type { LakeRecord } from "@connectai/connectors-core";
import {
  CalendarConnector,
  SlackConnector,
  NotionConnector,
  GranolaConnector,
  type SlackClient,
  type NotionClient,
  type GranolaClient,
  type CalendarTransport,
} from "@connectai/connections";
import {
  ingestGmailBrain,
  type IngestEmbed,
  type IngestEmbedRaw,
  type IngestDispatch,
  INGEST_SYSTEM_PROMPT,
} from "../../src/application/services/ingest/ingest-gmail.js";
import { ENTITY_RESOLVE_SYSTEM_PROMPT } from "../../src/application/services/ingest/entity-resolve.js";
import { buildBrainSinks } from "../../src/application/services/ingest/brain-sinks.js";
import {
  hybridSearch,
  lexicalOnlySearch,
  type QueryEmbedder,
} from "../../src/application/services/retrieval/hybrid-search.js";
import { EMBEDDING_DIM, type PrismaClient } from "@connectai/database";

const EMBED_DIM = 1024;
const CONTAINER_NAME = `connectai-s5conn-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 56600 + Math.floor(Math.random() * 700);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

// A deterministic 1024-dim vector seeded by text (re-embed of the same text => same vector). Used
// for the raw-chunk embeddings so a dense query keyed to a chunk's raw text lands exactly on it.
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
  ok({ vectors: input.texts.map((t) => deterministicVector(t)), model: "mxbai-embed-large", dimensions: EMBED_DIM });
const stubEmbedRaw: IngestEmbedRaw = stubEmbed;

// A body-free dispatch: facts/entity/summary are all non-raw. The summary NEVER echoes the planted
// raw-only line (the derived layer must not carry it, so the "derived returns nothing" half holds).
const stubDispatch: IngestDispatch = async (input): Promise<AppResult<{ finalText: string }>> => {
  if (input.system === INGEST_SYSTEM_PROMPT) return ok({ finalText: "[]" });
  if (input.system === ENTITY_RESOLVE_SYSTEM_PROMPT)
    return ok({ finalText: JSON.stringify({ kind: "CUSTOMER", role: "customer", topic: "general" }) });
  return ok({ finalText: "A body-free derived summary of the source unit." });
};

// ---------------------------------------------------------------------------
// Per-source: a planted raw-only token, a fixture-backed REAL connector, and the
// expected EpisodeKind. The token is a distinctive made-up word that cannot
// appear in the body-free derived summary, so an FTS hit over rawText proves raw
// recall and the same FTS over derivedText proves the derived layer never held it.
// ---------------------------------------------------------------------------
interface SourceCase {
  name: string;
  connectorKey: string;
  externalId: string;
  rawToken: string;
  read: () => Promise<AppResult<{ records: LakeRecord[] }>>;
}

const CAL_TOKEN = "Zorptaxis";
const SLACK_TOKEN = "Wibblenex";
const NOTION_TOKEN = "Quamberly";
const GRANOLA_TOKEN = "Flarndle";

function calendarConnector(): CalendarConnector {
  const transport: CalendarTransport = {
    listEvents: async () => ({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            id: "s5-cal-evt",
            summary: "Quarterly logistics review",
            description: `Agenda: discuss the ${CAL_TOKEN} vendor contract and Q3 shipping delays.`,
            htmlLink: "https://calendar.google.com/event?eid=s5-cal-evt",
            start: { dateTime: "2026-05-20T15:00:00Z" },
            end: { dateTime: "2026-05-20T16:00:00Z" },
            attendees: [{ email: "owner@cobrain.example" }],
          },
        ],
      },
    }),
    insertEvent: async () => ({ ok: true, status: 200, data: {} }),
  };
  return new CalendarConnector({
    repository: { getAccountAccessToken: async () => ok("tok") },
    transport,
  });
}

function slackConnector(): SlackConnector {
  const client: SlackClient = {
    async listThreads() {
      return ok({
        items: [
          {
            externalId: "C999:1717290000.000100",
            occurredAt: new Date("2026-05-21T00:00:00Z"),
            rawText: `Dana: did the ${SLACK_TOKEN} billing fix ship? Evan: yes, rolled out the shipping change.`,
            participantHandles: ["U01", "U02"],
            permalink: "https://acme.slack.com/archives/C999/p1717290000000100",
          },
        ],
        nextCursor: undefined,
      });
    },
    async authTest() {
      return ok("T0");
    },
  };
  return new SlackConnector({ client });
}

function notionConnector(): NotionConnector {
  const client: NotionClient = {
    async listPages() {
      return ok({
        items: [
          {
            externalId: "11111111-2222-3333-4444-555555555555",
            occurredAt: new Date("2026-05-22T00:00:00Z"),
            rawText: `Refund Policy Runbook\nThe ${NOTION_TOKEN} clause sets the refund window to 30 days for shipping disputes.`,
            participantHandles: ["66666666-7777-8888-9999-000000000000"],
            permalink: "https://www.notion.so/1111111122223333444455555555",
          },
        ],
        nextCursor: undefined,
      });
    },
    async retrieveSelf() {
      return ok("bot");
    },
  };
  return new NotionConnector({ client });
}

function granolaConnector(): GranolaConnector {
  const client: GranolaClient = {
    async listNotes() {
      return ok({
        items: [
          {
            externalId: "note-s5-granola",
            occurredAt: new Date("2026-05-23T00:00:00Z"),
            rawText: `Transcript: Alice: the ${GRANOLA_TOKEN} launch is set for Friday. Bob: I own the shipping rollout.`,
            participantHandles: ["alice", "bob"],
            permalink: "https://notes.granola.ai/d/note-s5-granola",
          },
        ],
        nextCursor: undefined,
      });
    },
    async ping() {
      return ok("ok");
    },
  };
  return new GranolaConnector({ client });
}

const SOURCES: SourceCase[] = [
  {
    name: "Calendar",
    connectorKey: "google-calendar",
    externalId: "s5-cal-evt",
    rawToken: CAL_TOKEN,
    read: () => calendarConnector().read({ kind: "calendar.event", workspaceId: "x", providerAccountId: "x" }),
  },
  {
    name: "Slack",
    connectorKey: "slack",
    externalId: "C999:1717290000.000100",
    rawToken: SLACK_TOKEN,
    read: () => slackConnector().read({ kind: "chat.thread", workspaceId: "x", providerAccountId: "x" }),
  },
  {
    name: "Notion",
    connectorKey: "notion",
    externalId: "11111111-2222-3333-4444-555555555555",
    rawToken: NOTION_TOKEN,
    read: () => notionConnector().read({ kind: "document", workspaceId: "x", providerAccountId: "x" }),
  },
  {
    name: "Granola",
    connectorKey: "granola",
    externalId: "note-s5-granola",
    rawToken: GRANOLA_TOKEN,
    read: () => granolaConnector().read({ kind: "meeting.transcript", workspaceId: "x", providerAccountId: "x" }),
  },
];

async function seedWorkspace(name: string, connectorKey: string): Promise<{ workspaceId: string; connectionId: string }> {
  const ws = await prisma.workspace.create({ data: { name } });
  const ct = await prisma.connectorType.upsert({
    where: { key: connectorKey },
    update: {},
    create: { key: connectorKey, mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: connectorKey },
  });
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  return { workspaceId: ws.id, connectionId: conn.id };
}

async function ingestOneSource(source: SourceCase): Promise<{ workspaceId: string; episodeId: string }> {
  const { workspaceId, connectionId } = await seedWorkspace(`s5-${source.name}`, source.connectorKey);
  const read = await source.read();
  expect(read.ok, `${source.name} connector read should succeed`).toBe(true);
  if (!read.ok) throw new Error("read failed");
  // The connector MUST have emitted rawChunks carrying the planted token (S5 is what makes this true).
  const rec = read.data.records[0]!;
  expect(rec.rawChunks, `${source.name} must emit rawChunks`).toBeDefined();
  expect(JSON.stringify(rec.rawChunks)).toContain(source.rawToken);
  // The derived summary must NOT carry the raw-only token (the body-free synthesizer guarantee).
  expect(rec.derived).not.toContain(source.rawToken);

  const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
  const result = await ingestGmailBrain({
    workspaceId,
    read: async () => ok(read.data.records),
    dispatch: stubDispatch,
    embed: stubEmbed,
    embedRaw: stubEmbedRaw,
    sinks,
  });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("ingest failed");
  expect(result.data.chunksWritten).toBeGreaterThanOrEqual(1);

  const episode = await prisma.episode.findFirstOrThrow({
    where: { workspaceId, externalId: source.externalId },
    select: { id: true },
  });
  return { workspaceId, episodeId: episode.id };
}

const seedEmbedder: QueryEmbedder = async (_ws, q) => deterministicVector(q);

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(`DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`);
  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
  void EMBEDDING_DIM;
}, 180_000);

afterAll(async () => {
  try { if (prisma) await prisma.$disconnect(); } catch { /* ignore */ }
  try { sh(`docker stop ${CONTAINER_NAME}`); } catch { /* ignore */ }
});

describe("S5 per-connector raw emit + raw-only retrieval", () => {
  for (const source of SOURCES) {
    it(`${source.name}: emits durable raw, Chunk.rawText is populated, embeddingSource='raw', and S3 FTS retrieves it (derived returns nothing)`, async () => {
      const { workspaceId, episodeId } = await ingestOneSource(source);

      // (1) Chunk.rawText holds the planted token; derivedText does NOT.
      const chunks = await prisma.chunk.findMany({
        where: { workspaceId, episodeId },
        select: { id: true, rawText: true, derivedText: true },
      });
      expect(chunks.length).toBeGreaterThanOrEqual(1);
      const rawChunk = chunks.find((c) => c.rawText && c.rawText.includes(source.rawToken));
      expect(rawChunk, `${source.name} Chunk.rawText must contain the planted token`).toBeDefined();
      for (const c of chunks) expect(c.derivedText ?? "").not.toContain(source.rawToken);

      // (2) The embedding for that chunk is tagged embeddingSource='raw'.
      const emb = await runWithWorkspace(workspaceId, () =>
        prisma.embedding.findFirst({
          where: { workspaceId, chunkId: rawChunk!.id },
          select: { embeddingSource: true },
        }),
      );
      expect(emb).not.toBeNull();
      expect(emb!.embeddingSource).toBe("raw");

      // (3) S3 raw-only FTS retrieval returns the chunk for the raw-only token. This is the source
      //     that returned NOTHING before S5 (it synthesize-and-discarded its raw).
      const lexical = await runWithWorkspace(workspaceId, () =>
        lexicalOnlySearch(workspaceId, { query: source.rawToken, topK: 25 }, prisma),
      );
      expect(lexical.map((p) => p.chunkId)).toContain(rawChunk!.id);
      const passage = lexical.find((p) => p.chunkId === rawChunk!.id);
      expect(passage?.text).toContain(source.rawToken);

      // (4) The SAME token over derivedText returns NOTHING (the derived layer never held the raw-only
      //     content), proving recall came from the raw substrate, not derived.
      const derivedFts = await runWithWorkspace(workspaceId, () =>
        prisma.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Chunk"
          WHERE "workspaceId" = ${workspaceId}
            AND to_tsvector('english', "derivedText") @@ plainto_tsquery('english', ${source.rawToken})
        `,
      );
      expect(derivedFts).toHaveLength(0);
    });
  }
});

describe("S5 cross-source fusion (the product claim)", () => {
  it("a single query (no source filter) returns raw chunks from Gmail AND another provider, fused", async () => {
    // One workspace with TWO sources' raw chunks: a Gmail thread and a Granola note, both sharing a
    // distinctive query token in their RAW text only. A single fused query returns BOTH, proving
    // cross-source recall over the raw substrate.
    const { workspaceId, connectionId } = await seedWorkspace("s5-fusion", "gmail");
    // A second connection in the same workspace for the Granola source.
    const ctG = await prisma.connectorType.upsert({
      where: { key: "granola" },
      update: {},
      create: { key: "granola", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "granola" },
    });
    const connG = await prisma.connection.create({
      data: { workspaceId, connectorTypeId: ctG.id, status: "READY", config: {} },
    });

    const FUSION_TOKEN = "Xenophol";
    const gmailRecord: LakeRecord = {
      connectorId: "gmail",
      kind: "email.thread",
      derived: "A body-free derived email summary.",
      breadcrumb: { provider: "GMAIL", externalId: "fusion-gmail-thread", permalink: "https://mail.google.com/x" },
      occurredAt: new Date("2026-05-24T00:00:00Z"),
      participantsHash: "ph_fusion_gmail",
      rawChunks: [{ text: `The ${FUSION_TOKEN} incident was discussed over email at length.`, seq: 0 }],
    };
    const granolaRead = await granolaConnector().read({ kind: "meeting.transcript", workspaceId: "x", providerAccountId: "x" });
    if (!granolaRead.ok) throw new Error("granola read failed");
    // Rewrite the granola raw to carry the SAME fusion token (so one query hits both sources).
    const granolaRecord: LakeRecord = {
      ...granolaRead.data.records[0]!,
      rawChunks: [{ text: `The ${FUSION_TOKEN} incident also came up in the meeting transcript.`, seq: 0 }],
    };

    const gmailSinks = buildBrainSinks({ prisma, workspaceId, connectionId });
    const granolaSinks = buildBrainSinks({ prisma, workspaceId, connectionId: connG.id });
    const a = await ingestGmailBrain({ workspaceId, read: async () => ok([gmailRecord]), dispatch: stubDispatch, embed: stubEmbed, embedRaw: stubEmbedRaw, sinks: gmailSinks });
    const b = await ingestGmailBrain({ workspaceId, read: async () => ok([granolaRecord]), dispatch: stubDispatch, embed: stubEmbed, embedRaw: stubEmbedRaw, sinks: granolaSinks });
    expect(a.ok && b.ok).toBe(true);

    // A single FTS query over the shared raw-only token returns BOTH episodes' chunks, fused.
    const fused = await runWithWorkspace(workspaceId, () =>
      hybridSearch(workspaceId, { query: FUSION_TOKEN, topK: 25 }, prisma, seedEmbedder),
    );
    const episodeIds = new Set(fused.map((p) => p.episodeId));
    const gmailEp = await prisma.episode.findFirstOrThrow({ where: { workspaceId, externalId: "fusion-gmail-thread" }, select: { id: true, provider: true } });
    const granolaEp = await prisma.episode.findFirstOrThrow({ where: { workspaceId, externalId: "note-s5-granola" }, select: { id: true, provider: true } });
    expect(episodeIds.has(gmailEp.id)).toBe(true);
    expect(episodeIds.has(granolaEp.id)).toBe(true);
    // The two providers are distinct (Gmail + Granola fused in one result set).
    expect(gmailEp.provider).not.toBe(granolaEp.provider);
  });
});

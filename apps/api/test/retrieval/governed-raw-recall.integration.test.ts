// Integration: the S3 GOVERNED-RAW recall layer (raw-only hybrid + ACT-R re-rank
// + spreading activation), with a CROSS-TENANT proof that no graph hop walks out
// of the bound workspace.
//
// Posture (database.md section 2): retrieval is RAW-ONLY. A chunk is retrievable
// iff it has rawText AND an embeddingSource='raw' embedding. A derived-only chunk
// (no rawText, embeddingSource='derived') is NOT a retrieval source and must be
// returned by NEITHER leg.
//
// Hermetic: deterministic theme-keyed vectors (no Ollama). Throwaway pgvector
// container with migrations + manual-indexes applied. Run with
// --no-file-parallelism (host Docker port-contention flake).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EMBEDDING_DIM, type PrismaClient } from "@connectai/database";
import {
  hybridSearch,
  lexicalOnlySearch,
  type QueryEmbedder,
} from "../../src/application/services/retrieval/hybrid-search.js";
import { recall } from "../../src/application/services/retrieval/recall.js";
import { expandPassagesToParent } from "../../src/application/services/retrieval/parent-expand.js";
import type { RetrievedPassage } from "../../src/application/services/retrieval/hybrid-search.js";
import {
  spreadingActivation,
  __reachableEpisodesForTest,
} from "../../src/application/services/retrieval/spreading-activation.js";

const CONTAINER_NAME = `connectai-s3recall-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 57500 + Math.floor(Math.random() * 900);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;

// ---------------------------------------------------------------------------
// Minimal deterministic theme vectors (orthogonal-ish bands, L2-normalized), so
// a query maps to a theme and the dense leg is hermetic.
// ---------------------------------------------------------------------------
type Theme = "shipping" | "billing" | "unrelated";
const THEME_INDEX: Record<Theme, number> = { shipping: 0, billing: 1, unrelated: 2 };
function themeVector(theme: Theme, jitter = 0): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  const base = THEME_INDEX[theme];
  for (let i = 0; i < 8; i++) v[base * 8 + i] = 1;
  if (jitter !== 0) v[700 + (jitter % 256)] = 0.01 * jitter;
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}
function queryTheme(q: string): Theme {
  const s = q.toLowerCase();
  if (/ship|logistic|delay|parcel|deliver/.test(s)) return "shipping";
  if (/bill|invoice|charge|payment/.test(s)) return "billing";
  return "unrelated";
}
const seedEmbedder: QueryEmbedder = async (_ws, q) => themeVector(queryTheme(q));

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

function breadcrumb(externalId: string) {
  return { provider: "GMAIL", externalId, permalink: `https://example.test/gmail/${externalId}` };
}

// ---------------------------------------------------------------------------
// Low-level seed helpers (workspace, connection, episode, chunk+embedding).
// ---------------------------------------------------------------------------
async function seedWs(name: string): Promise<{ workspaceId: string; connectionId: string }> {
  const ct = await prisma.connectorType.upsert({
    where: { key: `gmail-${name}` },
    update: {},
    create: { key: `gmail-${name}`, mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const ws = await prisma.workspace.create({ data: { name } });
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  return { workspaceId: ws.id, connectionId: conn.id };
}

async function seedEpisode(
  ws: { workspaceId: string; connectionId: string },
  externalId: string,
  occurredAt: Date,
): Promise<string> {
  const ep = await prisma.episode.create({
    data: {
      workspaceId: ws.workspaceId,
      connectionId: ws.connectionId,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt,
      breadcrumb: breadcrumb(externalId),
      coverageState: "RECENT_WINDOW",
    },
  });
  return ep.id;
}

async function insertEmbedding(args: {
  workspaceId: string;
  chunkId: string;
  vector: number[];
  source: "raw" | "derived";
}): Promise<void> {
  const literal = `[${args.vector.join(",")}]`;
  await prisma.$executeRaw`
    INSERT INTO "Embedding" ("id", "workspaceId", "chunkId", "vector", "model", "embeddingSource", "createdAt")
    VALUES (${"emb_" + args.chunkId}, ${args.workspaceId}, ${args.chunkId}, ${literal}::vector, ${"mxbai-embed-large"}, ${args.source}, now())
  `;
}

/** Seed a RAW chunk (rawText + embeddingSource='raw'): retrievable. */
async function seedRawChunk(
  ws: { workspaceId: string; connectionId: string },
  episodeId: string,
  externalId: string,
  rawText: string,
  theme: Theme,
  jitter: number,
  opts?: { accessCount?: number; lastAccessedAt?: Date; seq?: number },
): Promise<string> {
  const chunk = await prisma.chunk.create({
    data: {
      workspaceId: ws.workspaceId,
      episodeId,
      // S7 parent-retrieval order (0-based within the episode). Defaults to 0 where a test does
      // not care about order; set explicitly when asserting reassembly.
      seq: opts?.seq ?? 0,
      rawText,
      derivedText: rawText,
      breadcrumb: breadcrumb(externalId),
      tokenCount: rawText.split(/\s+/).length,
      accessCount: opts?.accessCount ?? 0,
      lastAccessedAt: opts?.lastAccessedAt ?? null,
    },
  });
  await insertEmbedding({ workspaceId: ws.workspaceId, chunkId: chunk.id, vector: themeVector(theme, jitter), source: "raw" });
  return chunk.id;
}

/** Seed a DERIVED-ONLY chunk (no rawText, embeddingSource='derived'): NOT retrievable. */
async function seedDerivedOnlyChunk(
  ws: { workspaceId: string; connectionId: string },
  episodeId: string,
  externalId: string,
  derivedText: string,
  theme: Theme,
  jitter: number,
): Promise<string> {
  const chunk = await prisma.chunk.create({
    data: {
      workspaceId: ws.workspaceId,
      episodeId,
      // rawText intentionally null (derived-only legacy shape).
      derivedText,
      breadcrumb: breadcrumb(externalId),
      tokenCount: derivedText.split(/\s+/).length,
    },
  });
  await insertEmbedding({ workspaceId: ws.workspaceId, chunkId: chunk.id, vector: themeVector(theme, jitter), source: "derived" });
  return chunk.id;
}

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
}, 180_000);

afterAll(async () => {
  try { if (prisma) await prisma.$disconnect(); } catch { /* ignore */ }
  try { sh(`docker stop ${CONTAINER_NAME}`); } catch { /* ignore */ }
});

describe("S3 raw-only retrieval", () => {
  it("returns a governed RAW chunk (FTS + dense) and EXCLUDES a derived-only chunk from both legs", async () => {
    const ws = await seedWs("raw-only");
    // A raw chunk whose rawText carries an exact token ("shipping") AND a dense
    // theme match, in its own episode.
    const rawEp = await seedEpisode(ws, "ws-raw-ship", new Date("2026-05-10T00:00:00Z"));
    const rawChunkId = await seedRawChunk(ws, rawEp, "ws-raw-ship", "The customer reports repeated shipping delays.", "shipping", 1);

    // A DERIVED-ONLY chunk on the SAME theme + sharing the keyword, in its own
    // episode. If derived were a retrieval source it WOULD match; it must not.
    const derEp = await seedEpisode(ws, "ws-derived-ship", new Date("2026-05-11T00:00:00Z"));
    const derivedChunkId = await seedDerivedOnlyChunk(ws, derEp, "ws-derived-ship", "A buyer complains about shipping delays.", "shipping", 2);

    // FTS leg (exact token "shipping delays").
    const lexical = await runWithWorkspace(ws.workspaceId, () =>
      lexicalOnlySearch(ws.workspaceId, { query: "shipping delays", topK: 25 }, prisma),
    );
    const lexIds = lexical.map((p) => p.chunkId);
    expect(lexIds).toContain(rawChunkId);
    expect(lexIds).not.toContain(derivedChunkId);

    // Dense + fused (theme-keyed query with NO shared keyword).
    const fused = await runWithWorkspace(ws.workspaceId, () =>
      hybridSearch(ws.workspaceId, { query: "logistics frustration", topK: 25 }, prisma, seedEmbedder),
    );
    const fusedIds = fused.map((p) => p.chunkId);
    expect(fusedIds).toContain(rawChunkId);
    expect(fusedIds).not.toContain(derivedChunkId);

    // The returned passage IS the raw text.
    const passage = fused.find((p) => p.chunkId === rawChunkId);
    expect(passage?.text).toMatch(/shipping delays/i);
  });

  it("dedupes a multi-chunk episode to ONE passage", async () => {
    const ws = await seedWs("dedupe");
    const ep = await seedEpisode(ws, "ws-multi", new Date("2026-05-12T00:00:00Z"));
    await seedRawChunk(ws, ep, "ws-multi", "Shipping delays part one of the thread.", "shipping", 11);
    await seedRawChunk(ws, ep, "ws-multi", "Shipping delays part two of the thread.", "shipping", 12);
    const fused = await runWithWorkspace(ws.workspaceId, () =>
      hybridSearch(ws.workspaceId, { query: "shipping logistics", topK: 25 }, prisma, seedEmbedder),
    );
    const fromEp = fused.filter((p) => p.episodeId === ep);
    expect(fromEp).toHaveLength(1);
  });
});

describe("S3 ACT-R re-rank", () => {
  it("a recent+frequent chunk outranks a cold near-equal-sim chunk, and accessCount writes back", async () => {
    const ws = await seedWs("actr");
    const now = new Date("2026-06-05T12:00:00Z");
    // Two billing chunks at near-equal similarity (same theme, tiny jitter), in
    // separate episodes. COLD vs HOT (recent + frequently accessed).
    const coldEp = await seedEpisode(ws, "ws-cold", new Date("2026-05-01T00:00:00Z"));
    const coldId = await seedRawChunk(ws, coldEp, "ws-cold", "Invoice billing question alpha.", "billing", 21, {
      accessCount: 0,
      lastAccessedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const hotEp = await seedEpisode(ws, "ws-hot", new Date("2026-05-02T00:00:00Z"));
    const hotId = await seedRawChunk(ws, hotEp, "ws-hot", "Invoice billing question beta.", "billing", 22, {
      accessCount: 25,
      lastAccessedAt: new Date("2026-06-05T11:00:00Z"), // an hour ago
    });

    // Pure-similarity baseline (hybrid, no ACT-R): both present; order is by sim
    // and roughly tied (the hot one is NOT guaranteed first).
    const before = (await recordChunkAccessCounts(ws.workspaceId));

    const ranked = await runWithWorkspace(ws.workspaceId, () =>
      recall(ws.workspaceId, { query: "billing invoice charge", topK: 8 }, prisma, seedEmbedder, {}, now),
    );
    const ids = ranked.map((p) => p.chunkId);
    expect(ids).toContain(hotId);
    expect(ids).toContain(coldId);
    // ACT-R lifts the recent/frequent chunk above the cold one.
    expect(ids.indexOf(hotId)).toBeLessThan(ids.indexOf(coldId));

    // accessCount write-back incremented on the surfaced chunks. The write-back is
    // FIRE-AND-FORGET (S3 perf: not awaited on the read path), so poll briefly for
    // the eventual increment rather than reading synchronously.
    const after = await waitForAccessCounts(
      ws.workspaceId,
      (m) =>
        m.get(hotId) === (before.get(hotId) ?? 0) + 1 &&
        m.get(coldId) === (before.get(coldId) ?? 0) + 1,
    );
    expect(after.get(hotId)!).toBe((before.get(hotId) ?? 0) + 1);
    expect(after.get(coldId)!).toBe((before.get(coldId) ?? 0) + 1);
  });
});

async function recordChunkAccessCounts(workspaceId: string): Promise<Map<string, number>> {
  const rows = await prisma.chunk.findMany({ where: { workspaceId }, select: { id: true, accessCount: true } });
  return new Map(rows.map((r) => [r.id, r.accessCount]));
}

/** Poll the access counts until `predicate` holds or a short deadline elapses. The
 * ACT-R write-back is fire-and-forget (S3), so the increment lands shortly AFTER
 * recall() returns; this waits for the eventual write without flaking. */
async function waitForAccessCounts(
  workspaceId: string,
  predicate: (m: Map<string, number>) => boolean,
): Promise<Map<string, number>> {
  const deadline = Date.now() + 5_000;
  let last = await recordChunkAccessCounts(workspaceId);
  while (!predicate(last) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    last = await recordChunkAccessCounts(workspaceId);
  }
  return last;
}

describe("S3 FTS uses the rawText GIN index (no seq scan)", () => {
  it("EXPLAIN of the byte-exact lexical expression shows a Bitmap Index Scan on Chunk_rawText_fts_idx", async () => {
    const ws = await seedWs("explain");
    const ep = await seedEpisode(ws, "ex-seed", new Date("2026-05-10T00:00:00Z"));
    // Seed enough rows that the planner prefers the index over a seq scan.
    for (let i = 0; i < 60; i++) {
      await seedRawChunk(ws, ep, `ex-${i}`, `Filler raw chunk number ${i} about miscellaneous topics ${i}.`, "unrelated", 100 + i);
    }
    await seedRawChunk(ws, ep, "ex-target", "An exact invoice token zXqWvCorpus appears here.", "billing", 200);
    // Help the planner with fresh stats on the just-seeded table.
    await prisma.$executeRawUnsafe(`ANALYZE "Chunk"`);

    // EXPLAIN the BYTE-EXACT lexical expression from hybrid-search.ts. We disable
    // seq scans for this one statement so the planner MUST use an index if (and
    // ONLY if) the expression matches the GIN index expression byte-for-byte. If
    // the expression drifted from `to_tsvector('english', coalesce("rawText",''))`,
    // it could not use Chunk_rawText_fts_idx and the assertion would fail, which is
    // exactly the silent-seq-scan regression the devex review warned about. Run in
    // a transaction so SET LOCAL is scoped and auto-reverts.
    const plan: string = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL enable_seqscan = off`);
      const rows = await tx.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(
        `EXPLAIN SELECT "Chunk"."id" FROM "Chunk"
         WHERE to_tsvector('english', coalesce("rawText", '')) @@ plainto_tsquery('english', 'zXqWvCorpus')`,
      );
      return rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toMatch(/Chunk_rawText_fts_idx/);
    expect(plan).toMatch(/Bitmap Index Scan/);
    expect(plan).not.toMatch(/Seq Scan on "?Chunk"?/);
  });
});

describe("S3 spreading activation", () => {
  it("pulls in a below-cutoff chunk linked via a shared participant; an unlinked one is not", async () => {
    const ws = await seedWs("spread");
    // SEED episode (the direct hit).
    const seedEp = await seedEpisode(ws, "sp-seed", new Date("2026-05-10T00:00:00Z"));
    await seedRawChunk(ws, seedEp, "sp-seed", "Shipping delays on the main order.", "shipping", 31);

    // LINKED episode: shares a participant (same personKey) with the seed, but its
    // chunk is on an UNRELATED theme + no shared keyword, so hybrid alone misses it.
    const linkedEp = await seedEpisode(ws, "sp-linked", new Date("2026-05-09T00:00:00Z"));
    const linkedChunkId = await seedRawChunk(ws, linkedEp, "sp-linked", "A note about the quarterly picnic schedule.", "unrelated", 32);

    // UNLINKED episode: same unrelated theme + buried, but shares NO participant.
    const unlinkedEp = await seedEpisode(ws, "sp-unlinked", new Date("2026-05-08T00:00:00Z"));
    const unlinkedChunkId = await seedRawChunk(ws, unlinkedEp, "sp-unlinked", "A note about an office plant watering rota.", "unrelated", 33);

    // The shared participant edges: seed + linked share personKey 'person:shared'.
    await prisma.episodeParticipant.createMany({
      data: [
        { workspaceId: ws.workspaceId, episodeId: seedEp, participantHandle: "h-shared", personKey: "person:shared", role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-10T00:00:00Z") },
        { workspaceId: ws.workspaceId, episodeId: linkedEp, participantHandle: "h-shared", personKey: "person:shared", role: "RECIPIENT", provider: "GMAIL", occurredAt: new Date("2026-05-09T00:00:00Z") },
        // unlinked has its OWN distinct participant.
        { workspaceId: ws.workspaceId, episodeId: unlinkedEp, participantHandle: "h-other", personKey: "person:other", role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-08T00:00:00Z") },
      ],
    });

    const linked = await spreadingActivation(prisma, ws.workspaceId, {
      seedEpisodeIds: [seedEp],
      limit: 25,
    });
    const linkedIds = linked.map((c) => c.chunkId);
    expect(linkedIds).toContain(linkedChunkId);
    expect(linkedIds).not.toContain(unlinkedChunkId);
  });

  it("DEDUP REGRESSION: a multi-chunk seed that is ALSO a 2-hop neighbor contributes AT MOST ONE passage across direct + supplements", async () => {
    // The bug this pins: spreading seeds the direct-hit EPISODES, then walks the
    // graph. A seed episode E linked to neighbor N by a MUTUAL shared participant is
    // reached E -> N (hop 1) then N -> E (hop 2). If `activated` only excluded the
    // seeds by hop (hop >= 1) and not by id, E re-enters as a graph supplement and
    // its OTHER chunks surface, re-introducing the N-fold-per-episode weight that
    // hybrid-search's per-episode dedup removed. With the seed-id exclusion in the
    // `activated` CTE, the seed episode contributes EXACTLY ONE passage (its direct
    // hit) and ZERO supplements.
    const ws = await seedWs("dedup-regression");

    // SEED episode with TWO shipping chunks (hybrid dedupes to one direct hit).
    const seedEp = await seedEpisode(ws, "dr-seed", new Date("2026-05-10T00:00:00Z"));
    await seedRawChunk(ws, seedEp, "dr-seed", "Shipping delays chunk one of the seed thread.", "shipping", 51);
    await seedRawChunk(ws, seedEp, "dr-seed", "Shipping delays chunk two of the seed thread.", "shipping", 52);

    // NEIGHBOR episode sharing a participant (MUTUAL edge) with the seed. Its chunk
    // is on an unrelated theme so it only arrives via the graph (hop 1).
    const neighborEp = await seedEpisode(ws, "dr-neighbor", new Date("2026-05-09T00:00:00Z"));
    await seedRawChunk(ws, neighborEp, "dr-neighbor", "An unrelated note about the office coffee rota.", "unrelated", 53);

    // The MUTUAL shared participant: seed + neighbor share personKey 'person:dr'.
    // This is the exact 2-hop-back vector (seed -> neighbor -> seed).
    await prisma.episodeParticipant.createMany({
      data: [
        { workspaceId: ws.workspaceId, episodeId: seedEp, participantHandle: "h-dr", personKey: "person:dr", role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-10T00:00:00Z") },
        { workspaceId: ws.workspaceId, episodeId: neighborEp, participantHandle: "h-dr", personKey: "person:dr", role: "RECIPIENT", provider: "GMAIL", occurredAt: new Date("2026-05-09T00:00:00Z") },
      ],
    });

    // Run the FULL recall (direct hits + ACT-R + spreading supplements).
    const passages = await runWithWorkspace(ws.workspaceId, () =>
      recall(ws.workspaceId, { query: "shipping delays logistics", topK: 8 }, prisma, seedEmbedder, {}, new Date("2026-06-05T12:00:00Z")),
    );

    // The seed episode appears AT MOST ONCE across the whole result (direct +
    // supplement). Without the fix, the seed's second chunk re-enters as a supplement
    // and this count is 2.
    const fromSeed = passages.filter((p) => p.episodeId === seedEp);
    expect(fromSeed.length).toBeLessThanOrEqual(1);
    // And specifically: it is present as exactly one direct hit (its hybrid match).
    expect(fromSeed.length).toBe(1);
    // The neighbor still arrives via the graph (the fix excludes the SEED, not real
    // neighbors), proving the exclusion did not over-prune.
    expect(passages.some((p) => p.episodeId === neighborEp)).toBe(true);
  });
});

describe("S8 parent retrieval", () => {
  it("expandPassagesToParent pulls a far sibling's answer into the passage via the real distance query, preserving the anchor", async () => {
    // The cramps bug, in miniature: the matched (anchor) chunk at seq 5 does NOT contain the answer; a
    // sibling at seq 0 does. expandPassagesToParent must reassemble the parent so the answer token is in
    // the passage text WHILE keeping the matched chunkId as the citation anchor. Tested DIRECTLY (not
    // through hybrid) so it is deterministic: the anchor is the passage we hand in, not a dense-tie pick.
    const ws = await seedWs("parent-expand");
    const ep = await seedEpisode(ws, "pe-ep", new Date("2026-05-12T00:00:00Z"));
    const anchorId = await seedRawChunk(
      ws, ep, "pe-ep", "General shipping status overview for the order.", "shipping", 1, { seq: 5 },
    );
    await seedRawChunk(
      ws, ep, "pe-ep", "The tracking number is ZZ-999 for your shipment.", "shipping", 3, { seq: 0 },
    );

    const queryVector = await seedEmbedder(ws.workspaceId, "shipping status logistics");
    const anchorPassage: RetrievedPassage = {
      chunkId: anchorId,
      text: "General shipping status overview for the order.",
      score: 1,
      sim: 0.9,
      sourceType: "GMAIL",
      occurredAt: new Date("2026-05-12T00:00:00Z"),
      citation: breadcrumb("pe-ep"),
      episodeId: ep,
    };
    const [expanded] = await runWithWorkspace(ws.workspaceId, () =>
      expandPassagesToParent(prisma, ws.workspaceId, [anchorPassage], queryVector),
    );
    // Anchor preserved: only the text grows; chunkId / episodeId / citation are unchanged.
    expect(expanded!.chunkId).toBe(anchorId);
    expect(expanded!.episodeId).toBe(ep);
    expect(expanded!.citation).toEqual(breadcrumb("pe-ep"));
    // The far sibling's answer token is now in the reassembled parent text, in seq order.
    expect(expanded!.text).toContain("ZZ-999");
    expect(expanded!.text).toContain("General shipping status");
    expect(expanded!.text.indexOf("ZZ-999")).toBeLessThan(expanded!.text.indexOf("General shipping"));
  });

  it("recall() wires parent expansion: the matched episode's passage grows to include a far sibling", async () => {
    // Deterministic anchor: the answer sibling is on a DIFFERENT theme so the shipping query
    // unambiguously matches the shipping chunk as the direct hit (no dense tie), while expansion (which
    // fetches by episode, not similarity) still pulls the sibling in.
    const ws = await seedWs("parent-expand-recall");
    const ep = await seedEpisode(ws, "per-ep", new Date("2026-05-12T00:00:00Z"));
    const anchorId = await seedRawChunk(
      ws, ep, "per-ep", "Shipping logistics status for the main order.", "shipping", 1, { seq: 4 },
    );
    await seedRawChunk(
      ws, ep, "per-ep", "Separately, the tracking code QX-777 was issued.", "billing", 2, { seq: 0 },
    );
    const now = new Date("2026-06-05T12:00:00Z");
    const expanded = await runWithWorkspace(ws.workspaceId, () =>
      recall(ws.workspaceId, { query: "shipping logistics status", topK: 8 }, prisma, seedEmbedder, { disableWriteBack: true }, now),
    );
    const passage = expanded.find((p) => p.episodeId === ep);
    expect(passage).toBeDefined();
    expect(passage!.chunkId).toBe(anchorId);
    expect(passage!.text).toContain("QX-777");

    // Control: with expansion OFF the passage is the anchor chunk only.
    const plain = await runWithWorkspace(ws.workspaceId, () =>
      recall(ws.workspaceId, { query: "shipping logistics status", topK: 8 }, prisma, seedEmbedder, { disableWriteBack: true, disableParentExpand: true }, now),
    );
    expect(plain.find((p) => p.episodeId === ep)!.text).not.toContain("QX-777");
  });

  it("caps the combined result at topK so spreading-activation supplements never flood (drops a real supplement)", async () => {
    const ws = await seedWs("topk-cap");
    // topK direct shipping hits (each its own episode) so `direct` fills the budget.
    const TOPK = 8;
    const directEps: string[] = [];
    for (let i = 0; i < TOPK; i++) {
      const ep = await seedEpisode(ws, `tc-direct-${i}`, new Date(2026, 4, 10, 0, i, 0));
      await seedRawChunk(ws, ep, `tc-direct-${i}`, `Shipping delays note number ${i}.`, "shipping", 60 + i);
      directEps.push(ep);
    }
    // A neighbor linked (shared participant) to one direct hit, on an unrelated theme, so it would be
    // pulled in ONLY as a spreading-activation supplement.
    const neighborEp = await seedEpisode(ws, "tc-neighbor", new Date("2026-05-08T00:00:00Z"));
    await seedRawChunk(ws, neighborEp, "tc-neighbor", "An unrelated note about the office coffee rota.", "unrelated", 80);
    await prisma.episodeParticipant.createMany({
      data: [
        { workspaceId: ws.workspaceId, episodeId: directEps[0]!, participantHandle: "h-tc", personKey: "person:tc", role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-10T00:00:00Z") },
        { workspaceId: ws.workspaceId, episodeId: neighborEp, participantHandle: "h-tc", personKey: "person:tc", role: "RECIPIENT", provider: "GMAIL", occurredAt: new Date("2026-05-08T00:00:00Z") },
      ],
    });

    const passages = await runWithWorkspace(ws.workspaceId, () =>
      recall(ws.workspaceId, { query: "shipping delays logistics", topK: TOPK }, prisma, seedEmbedder, { disableWriteBack: true }, new Date("2026-06-05T12:00:00Z")),
    );
    // The combined result is capped at topK: the supplement is sliced off even though it linked in.
    expect(passages.length).toBe(TOPK);
    expect(passages.some((p) => p.episodeId === neighborEp)).toBe(false);
  });
});

describe("S3 spreading activation: CROSS-TENANT (security-critical)", () => {
  it("an EntityEdge in workspace B sharing an entity-like key does NOT leak into A's CTE", async () => {
    const wsA = await seedWs("xt-A");
    const wsB = await seedWs("xt-B");

    // Workspace A: a seed episode with a participant resolved to entity 'shared-key'.
    // CRITICAL non-vacuous vector: A's seed participant uses personKey 'person:SHARED'
    // and entityKey 'shared-key', BOTH of which also exist in workspace B below. These
    // are the shared, non-unique join keys (NOT unique ids) that an unscoped CTE hop
    // would match across tenants. If ANY hop drops "workspaceId" = A, A's walk reaches
    // B's chunk and this test goes red.
    const aSeedEp = await seedEpisode(wsA, "a-seed", new Date("2026-05-10T00:00:00Z"));
    await seedRawChunk(wsA, aSeedEp, "a-seed", "A-side shipping note.", "shipping", 41);
    const aEntity = await prisma.derivedEntity.create({
      data: { workspaceId: wsA.workspaceId, entityKey: "shared-key", kind: "PERSON", attributes: {}, status: "APPROVED", breadcrumb: breadcrumb("a-ent") },
    });
    await prisma.episodeParticipant.create({
      data: { workspaceId: wsA.workspaceId, episodeId: aSeedEp, participantHandle: "a-h", personKey: "person:SHARED", participantEntityId: aEntity.id, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-10T00:00:00Z") },
    });

    // Workspace B: the SAME entityKey 'shared-key', an EntityEdge from it to a
    // second B entity, and a B episode/chunk hanging off that second entity. If any
    // CTE hop were unscoped, A's walk over 'shared-key' could reach this B chunk.
    const bEntity1 = await prisma.derivedEntity.create({
      data: { workspaceId: wsB.workspaceId, entityKey: "shared-key", kind: "PERSON", attributes: {}, status: "APPROVED", breadcrumb: breadcrumb("b-ent1") },
    });
    const bEntity2 = await prisma.derivedEntity.create({
      data: { workspaceId: wsB.workspaceId, entityKey: "b-other", kind: "PERSON", attributes: {}, status: "APPROVED", breadcrumb: breadcrumb("b-ent2") },
    });
    await prisma.entityEdge.create({
      data: { workspaceId: wsB.workspaceId, fromEntityId: bEntity1.id, toEntityId: bEntity2.id, kind: "RELATED", weight: 1 },
    });
    const bEp = await seedEpisode(wsB, "b-secret", new Date("2026-05-09T00:00:00Z"));
    const bChunkId = await seedRawChunk(wsB, bEp, "b-secret", "B-side SECRET that must never leak to A.", "billing", 42);
    await prisma.episodeParticipant.createMany({
      data: [
        // bEp's participant shares personKey 'person:SHARED' with A's seed (the
        // bridge-1 cross-tenant vector) AND is resolved to bEntity2 (bridge-2 vector).
        { workspaceId: wsB.workspaceId, episodeId: bEp, participantHandle: "b-h", personKey: "person:SHARED", participantEntityId: bEntity2.id, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-09T00:00:00Z") },
      ],
    });
    const bAnchorEp = await seedEpisode(wsB, "b-anchor", new Date("2026-05-08T00:00:00Z"));
    await prisma.episodeParticipant.create({
      data: { workspaceId: wsB.workspaceId, episodeId: bAnchorEp, participantHandle: "b-h1", personKey: "person:b1", participantEntityId: bEntity1.id, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-08T00:00:00Z") },
    });

    // HOP-LEVEL proof: run JUST the recursive reachability CTE for A (the proof
    // seam joins Episode WITHOUT the final A-scope, so a single unscoped HOP that
    // walked into B is OBSERVABLE here, not masked by the production final-join
    // backstop). EVERY reached episode must belong to A. If any hop's
    // "workspaceId" = A predicate is dropped, a B episode (b-secret / b-anchor)
    // appears and this assertion fails.
    const reached = await __reachableEpisodesForTest(prisma, wsA.workspaceId, [aSeedEp]);
    const foreign = reached.filter((r) => r.ownerWorkspaceId !== wsA.workspaceId);
    expect(foreign).toEqual([]);

    // PRODUCTION path: the full spreadingActivation must also return ZERO B chunks.
    const linked = await spreadingActivation(prisma, wsA.workspaceId, {
      seedEpisodeIds: [aSeedEp],
      limit: 50,
    });
    const linkedChunkIds = linked.map((c) => c.chunkId);
    expect(linkedChunkIds).not.toContain(bChunkId);
    if (linkedChunkIds.length > 0) {
      const owners = await prisma.chunk.findMany({ where: { id: { in: linkedChunkIds } }, select: { workspaceId: true } });
      expect(owners.every((o) => o.workspaceId === wsA.workspaceId)).toBe(true);
    }
  });
});

// Integration: the S4 EntityEdge reinforce / decay / prune loop (the graph
// self-tunes), plus the self-tuning end-to-end proof that a reinforced edge makes
// S3 spreading activation rank its neighbor higher.
//
// Posture (database.md section 2): EntityEdge.weight is the spreading-activation
// conductance; lastReinforcedAt tracks the most recent reinforce so decay can age
// an unreinforced edge. S4 closes the learning loop over those columns.
//
// Hermetic: deterministic theme-keyed vectors (no Ollama). Throwaway pgvector
// container with migrations + manual-indexes applied. Run with
// --no-file-parallelism (host Docker port-contention flake).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EMBEDDING_DIM, type PrismaClient } from "@connectai/database";
import { recall } from "../../src/application/services/retrieval/recall.js";
import {
  spreadingActivation,
} from "../../src/application/services/retrieval/spreading-activation.js";
import {
  reinforceEdges,
  traversedEdgeIds,
  decayEdges,
  pruneEdges,
  REINFORCE_DELTA,
  WEIGHT_CAP,
  WEIGHT_FLOOR,
} from "../../src/application/services/retrieval/edge-reinforce.js";

const CONTAINER_NAME = `connectai-s4edge-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 58400 + Math.floor(Math.random() * 900);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;

// ---------------------------------------------------------------------------
// Deterministic theme vectors (orthogonal-ish bands, L2-normalized), hermetic.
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
const seedEmbedder = async (_ws: string, q: string) => themeVector(queryTheme(q));

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}
function breadcrumb(externalId: string) {
  return { provider: "GMAIL", externalId, permalink: `https://example.test/gmail/${externalId}` };
}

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

async function seedRawChunk(
  ws: { workspaceId: string; connectionId: string },
  episodeId: string,
  externalId: string,
  rawText: string,
  theme: Theme,
  jitter: number,
): Promise<string> {
  const chunk = await prisma.chunk.create({
    data: {
      workspaceId: ws.workspaceId,
      episodeId,
      rawText,
      derivedText: rawText,
      breadcrumb: breadcrumb(externalId),
      tokenCount: rawText.split(/\s+/).length,
    },
  });
  await insertEmbedding({ workspaceId: ws.workspaceId, chunkId: chunk.id, vector: themeVector(theme, jitter), source: "raw" });
  return chunk.id;
}

async function seedEntity(
  ws: { workspaceId: string },
  entityKey: string,
  externalId: string,
): Promise<string> {
  const e = await prisma.derivedEntity.create({
    data: { workspaceId: ws.workspaceId, entityKey, kind: "PERSON", attributes: {}, status: "APPROVED", breadcrumb: breadcrumb(externalId) },
  });
  return e.id;
}

async function getEdge(id: string) {
  return prisma.entityEdge.findUniqueOrThrow({ where: { id } });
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

// ---------------------------------------------------------------------------
// reinforce
// ---------------------------------------------------------------------------

describe("S4 EntityEdge reinforce", () => {
  it("bumps weight (bounded) + stamps lastReinforcedAt; an untraversed edge is unchanged", async () => {
    const ws = await seedWs("reinforce");
    const e1 = await seedEntity(ws, "r-a", "r-a");
    const e2 = await seedEntity(ws, "r-b", "r-b");
    const e3 = await seedEntity(ws, "r-c", "r-c");
    const targetEdge = await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: e1, toEntityId: e2, kind: "RELATED", weight: 1 },
    });
    const otherEdge = await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: e1, toEntityId: e3, kind: "RELATED", weight: 1 },
    });

    const now = new Date("2026-06-05T12:00:00Z");
    const n = await reinforceEdges(prisma, ws.workspaceId, [targetEdge.id], now);
    expect(n).toBe(1);

    const after = await getEdge(targetEdge.id);
    expect(after.weight).toBeCloseTo(1 + REINFORCE_DELTA, 6);
    expect(after.lastReinforcedAt?.toISOString()).toBe(now.toISOString());

    // The untraversed edge is untouched (weight default, no lastReinforcedAt).
    const untouched = await getEdge(otherEdge.id);
    expect(untouched.weight).toBe(1);
    expect(untouched.lastReinforcedAt).toBeNull();
  });

  it("is bounded at WEIGHT_CAP under repeated reinforce (idempotent-safe climb)", async () => {
    const ws = await seedWs("reinforce-cap");
    const e1 = await seedEntity(ws, "c-a", "c-a");
    const e2 = await seedEntity(ws, "c-b", "c-b");
    const edge = await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: e1, toEntityId: e2, kind: "RELATED", weight: WEIGHT_CAP - 0.01 },
    });
    // Two reinforces would overshoot the cap; the bounded least() pins it.
    await reinforceEdges(prisma, ws.workspaceId, [edge.id]);
    await reinforceEdges(prisma, ws.workspaceId, [edge.id]);
    const after = await getEdge(edge.id);
    expect(after.weight).toBe(WEIGHT_CAP);
  });

  it("TENANCY: reinforcing in workspace A does NOT touch workspace B's edges", async () => {
    const wsA = await seedWs("reinf-A");
    const wsB = await seedWs("reinf-B");
    const a1 = await seedEntity(wsA, "ta-a", "ta-a");
    const a2 = await seedEntity(wsA, "ta-b", "ta-b");
    const b1 = await seedEntity(wsB, "tb-a", "tb-a");
    const b2 = await seedEntity(wsB, "tb-b", "tb-b");
    const aEdge = await prisma.entityEdge.create({
      data: { workspaceId: wsA.workspaceId, fromEntityId: a1, toEntityId: a2, kind: "RELATED", weight: 1 },
    });
    const bEdge = await prisma.entityEdge.create({
      data: { workspaceId: wsB.workspaceId, fromEntityId: b1, toEntityId: b2, kind: "RELATED", weight: 1 },
    });

    // Attempt to reinforce BOTH edge ids but BOUND to workspace A. The B edge id is
    // passed but must be REJECTED by the workspace predicate (defense: hand-scoped
    // workspaceId in the raw UPDATE).
    const n = await reinforceEdges(prisma, wsA.workspaceId, [aEdge.id, bEdge.id], new Date("2026-06-05T12:00:00Z"));
    expect(n).toBe(1); // only A's edge matched the A workspace predicate

    const aAfter = await getEdge(aEdge.id);
    const bAfter = await getEdge(bEdge.id);
    expect(aAfter.weight).toBeCloseTo(1 + REINFORCE_DELTA, 6);
    // B's edge is UNTOUCHED despite its id being passed: cross-tenant reinforce is impossible.
    expect(bAfter.weight).toBe(1);
    expect(bAfter.lastReinforcedAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// recall reinforce hook (the read-path seam)
// ---------------------------------------------------------------------------

describe("S4 recall reinforces a traversed edge", () => {
  it("a recall whose spreading activation traverses edge E reinforces E; an untraversed edge is unchanged; workspace B's edge is never touched", async () => {
    const wsA = await seedWs("hook-A");
    const wsB = await seedWs("hook-B");

    // A: a seed episode (direct shipping hit) whose participant is entity eSeed.
    const seedEp = await seedEpisode(wsA, "h-seed", new Date("2026-05-10T00:00:00Z"));
    await seedRawChunk(wsA, seedEp, "h-seed", "Shipping delays on the main order.", "shipping", 61);
    const eSeed = await seedEntity(wsA, "h-seed-ent", "h-seed-ent");
    // A LINKED episode (unrelated theme, only reachable via the entity edge) whose
    // participant is entity eLinked.
    const linkedEp = await seedEpisode(wsA, "h-linked", new Date("2026-05-09T00:00:00Z"));
    const linkedChunkId = await seedRawChunk(wsA, linkedEp, "h-linked", "A note about the quarterly picnic schedule.", "unrelated", 62);
    const eLinked = await seedEntity(wsA, "h-linked-ent", "h-linked-ent");
    // The EntityEdge bridging the two (bridge-2). This is the edge the recall traverses.
    const bridgeEdge = await prisma.entityEdge.create({
      data: { workspaceId: wsA.workspaceId, fromEntityId: eSeed, toEntityId: eLinked, kind: "RELATED", weight: 1 },
    });
    // An UNTRAVERSED edge from eSeed to a dangling entity with no episode.
    const eDangle = await seedEntity(wsA, "h-dangle-ent", "h-dangle-ent");
    const danglingEdge = await prisma.entityEdge.create({
      data: { workspaceId: wsA.workspaceId, fromEntityId: eSeed, toEntityId: eDangle, kind: "RELATED", weight: 1 },
    });
    // Participants resolving each episode to its entity (bridge-2 wiring).
    await prisma.episodeParticipant.createMany({
      data: [
        { workspaceId: wsA.workspaceId, episodeId: seedEp, participantHandle: "h-seed-h", personKey: "person:h-seed", participantEntityId: eSeed, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-10T00:00:00Z") },
        { workspaceId: wsA.workspaceId, episodeId: linkedEp, participantHandle: "h-linked-h", personKey: "person:h-linked", participantEntityId: eLinked, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-09T00:00:00Z") },
      ],
    });

    // Workspace B: an edge with the SAME entityKeys, to prove tenancy isolation of
    // the reinforce hook (B's edge must never be reinforced by A's recall).
    const bSeed = await seedEntity(wsB, "h-seed-ent", "hb-seed-ent");
    const bLinked = await seedEntity(wsB, "h-linked-ent", "hb-linked-ent");
    const bEdge = await prisma.entityEdge.create({
      data: { workspaceId: wsB.workspaceId, fromEntityId: bSeed, toEntityId: bLinked, kind: "RELATED", weight: 1 },
    });

    // Sanity: spreading activation DOES surface the linked chunk via the edge.
    const linked = await spreadingActivation(prisma, wsA.workspaceId, { seedEpisodeIds: [seedEp], limit: 25 });
    expect(linked.map((c) => c.chunkId)).toContain(linkedChunkId);

    // Run the FULL recall (it fires the reinforce fire-and-forget on the read path).
    const now = new Date("2026-06-05T12:00:00Z");
    const passages = await runWithWorkspace(wsA.workspaceId, () =>
      recall(wsA.workspaceId, { query: "shipping delays logistics", topK: 8 }, prisma, seedEmbedder, {}, now),
    );
    expect(passages.some((p) => p.chunkId === linkedChunkId)).toBe(true);

    // The reinforce is FIRE-AND-FORGET (not awaited on the read path), so poll for
    // the eventual write.
    const reinforced = await waitFor(async () => {
      const e = await getEdge(bridgeEdge.id);
      return e.weight > 1 ? e : null;
    });
    expect(reinforced).not.toBeNull();
    expect(reinforced!.weight).toBeCloseTo(1 + REINFORCE_DELTA, 6);
    expect(reinforced!.lastReinforcedAt?.toISOString()).toBe(now.toISOString());

    // The untraversed (dangling) edge is unchanged.
    const dangling = await getEdge(danglingEdge.id);
    expect(dangling.weight).toBe(1);
    expect(dangling.lastReinforcedAt).toBeNull();

    // Workspace B's same-key edge is NEVER touched by A's recall (tenancy).
    const bAfter = await getEdge(bEdge.id);
    expect(bAfter.weight).toBe(1);
    expect(bAfter.lastReinforcedAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// reinforce-failure isolation (FIX 3): the fire-and-forget reinforce hook must
// ISOLATE the read path. When the reinforce write rejects, recall() still returns
// its results and never throws (the .catch on the floating promise, recall.ts).
// ---------------------------------------------------------------------------

describe("S4 recall isolates the read path from a reinforce failure", () => {
  it("when the reinforce write-back REJECTS, recall() still returns its results and does not throw", async () => {
    const ws = await seedWs("iso");

    // A seed (direct shipping hit) + a linked episode reachable only via the edge, so
    // the recall TRAVERSES the bridge edge and the reinforce hook FIRES.
    const seedEp = await seedEpisode(ws, "iso-seed", new Date("2026-05-10T00:00:00Z"));
    await seedRawChunk(ws, seedEp, "iso-seed", "Shipping delays on the main order.", "shipping", 81);
    const eSeed = await seedEntity(ws, "iso-seed-ent", "iso-seed-ent");
    const linkedEp = await seedEpisode(ws, "iso-linked", new Date("2026-05-09T00:00:00Z"));
    const linkedChunkId = await seedRawChunk(ws, linkedEp, "iso-linked", "A note about the quarterly picnic schedule.", "unrelated", 82);
    const eLinked = await seedEntity(ws, "iso-linked-ent", "iso-linked-ent");
    await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: eSeed, toEntityId: eLinked, kind: "RELATED", weight: 1 },
    });
    await prisma.episodeParticipant.createMany({
      data: [
        { workspaceId: ws.workspaceId, episodeId: seedEp, participantHandle: "iso-seed-h", personKey: "person:iso-seed", participantEntityId: eSeed, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-10T00:00:00Z") },
        { workspaceId: ws.workspaceId, episodeId: linkedEp, participantHandle: "iso-linked-h", personKey: "person:iso-linked", participantEntityId: eLinked, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-09T00:00:00Z") },
      ],
    });

    // A FAILING client: every raw WRITE ($executeRaw, the reinforce + access write-back
    // path) REJECTS; every read ($queryRaw, findMany, ...) is delegated to the real
    // client so retrieval still works. Both write-backs are fire-and-forget with a
    // .catch (recall.ts), so a rejection here must NEVER surface on the read path.
    const failingClient = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === "$executeRaw" || prop === "$executeRawUnsafe") {
          return () => Promise.reject(new Error("injected reinforce/write-back failure"));
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as typeof prisma;

    const now = new Date("2026-06-05T12:00:00Z");
    // recall MUST resolve (not reject) despite the write-back path rejecting, and MUST
    // still surface the graph-linked supplement.
    const passages = await runWithWorkspace(ws.workspaceId, () =>
      recall(ws.workspaceId, { query: "shipping delays logistics", topK: 8 }, failingClient, seedEmbedder, {}, now),
    );
    expect(passages.some((p) => p.chunkId === linkedChunkId)).toBe(true);

    // Give the floating-promise .catch a tick to settle; the process must not have an
    // unhandled rejection and the test must reach this point cleanly.
    await new Promise((r) => setTimeout(r, 100));
  });
});

// ---------------------------------------------------------------------------
// decay
// ---------------------------------------------------------------------------

describe("S4 EntityEdge decay", () => {
  it("a stale edge loses weight after decay(); a fresh one barely moves", async () => {
    const ws = await seedWs("decay");
    const e1 = await seedEntity(ws, "d-a", "d-a");
    const e2 = await seedEntity(ws, "d-b", "d-b");
    const e3 = await seedEntity(ws, "d-c", "d-c");
    const now = new Date("2026-06-05T12:00:00Z");
    // STALE: last reinforced 60 days ago.
    const staleEdge = await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: e1, toEntityId: e2, kind: "RELATED", weight: 2, lastReinforcedAt: new Date("2026-04-06T12:00:00Z") },
    });
    // FRESH: reinforced a minute ago.
    const freshEdge = await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: e1, toEntityId: e3, kind: "RELATED", weight: 2, lastReinforcedAt: new Date("2026-06-05T11:59:00Z") },
    });

    await decayEdges(prisma, ws.workspaceId, now);

    const stale = await getEdge(staleEdge.id);
    const fresh = await getEdge(freshEdge.id);
    // The stale edge has clearly shed weight (60 days * ~5%/day compounding).
    expect(stale.weight).toBeLessThan(2 * 0.5);
    // The fresh edge barely moved (age ~0).
    expect(fresh.weight).toBeGreaterThan(2 * 0.999);
    expect(fresh.weight).toBeLessThanOrEqual(2);
  });

  it("a NEVER-reinforced edge (lastReinforcedAt IS NULL) decays from createdAt (the coalesce branch)", async () => {
    const ws = await seedWs("decay-null");
    const e1 = await seedEntity(ws, "dn-a", "dn-a");
    const e2 = await seedEntity(ws, "dn-b", "dn-b");
    // An edge with an OLD createdAt and NO lastReinforcedAt: decay must age it from
    // createdAt via coalesce("lastReinforcedAt", "createdAt"), exercising that branch.
    const oldCreatedAt = new Date("2026-04-06T12:00:00Z"); // 60 days before `now`
    const edge = await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: e1, toEntityId: e2, kind: "RELATED", weight: 2, createdAt: oldCreatedAt },
    });
    // Sanity: it really was never reinforced.
    expect((await getEdge(edge.id)).lastReinforcedAt).toBeNull();

    await decayEdges(prisma, ws.workspaceId, new Date("2026-06-05T12:00:00Z"));

    // It aged from createdAt (60 days * ~5%/day compounding), so it shed real weight.
    const after = await getEdge(edge.id);
    expect(after.weight).toBeLessThan(2 * 0.5);
    expect(after.lastReinforcedAt).toBeNull(); // decay does not stamp reinforce.
  });

  it("TENANCY: decay(A) does NOT touch workspace B's edges", async () => {
    const wsA = await seedWs("decay-A");
    const wsB = await seedWs("decay-B");
    const a1 = await seedEntity(wsA, "da-a", "da-a");
    const a2 = await seedEntity(wsA, "da-b", "da-b");
    const b1 = await seedEntity(wsB, "db-a", "db-a");
    const b2 = await seedEntity(wsB, "db-b", "db-b");
    const aEdge = await prisma.entityEdge.create({
      data: { workspaceId: wsA.workspaceId, fromEntityId: a1, toEntityId: a2, kind: "RELATED", weight: 2, lastReinforcedAt: new Date("2026-04-06T12:00:00Z") },
    });
    const bEdge = await prisma.entityEdge.create({
      data: { workspaceId: wsB.workspaceId, fromEntityId: b1, toEntityId: b2, kind: "RELATED", weight: 2, lastReinforcedAt: new Date("2026-04-06T12:00:00Z") },
    });
    await decayEdges(prisma, wsA.workspaceId, new Date("2026-06-05T12:00:00Z"));
    expect((await getEdge(aEdge.id)).weight).toBeLessThan(2);
    // B's stale edge is UNTOUCHED: decay is workspace-scoped.
    expect((await getEdge(bEdge.id)).weight).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// prune
// ---------------------------------------------------------------------------

describe("S4 EntityEdge prune", () => {
  it("deletes a sub-floor edge; keeps an above-floor one; workspace-scoped", async () => {
    const wsA = await seedWs("prune-A");
    const wsB = await seedWs("prune-B");
    const a1 = await seedEntity(wsA, "p-a", "p-a");
    const a2 = await seedEntity(wsA, "p-b", "p-b");
    const a3 = await seedEntity(wsA, "p-c", "p-c");
    const b1 = await seedEntity(wsB, "pb-a", "pb-a");
    const b2 = await seedEntity(wsB, "pb-b", "pb-b");

    const subFloor = await prisma.entityEdge.create({
      data: { workspaceId: wsA.workspaceId, fromEntityId: a1, toEntityId: a2, kind: "RELATED", weight: WEIGHT_FLOOR / 2 },
    });
    const aboveFloor = await prisma.entityEdge.create({
      data: { workspaceId: wsA.workspaceId, fromEntityId: a1, toEntityId: a3, kind: "RELATED", weight: WEIGHT_FLOOR * 2 },
    });
    // A sub-floor edge in B: prune(A) must NOT delete it.
    const bSubFloor = await prisma.entityEdge.create({
      data: { workspaceId: wsB.workspaceId, fromEntityId: b1, toEntityId: b2, kind: "RELATED", weight: WEIGHT_FLOOR / 2 },
    });

    const deleted = await pruneEdges(prisma, wsA.workspaceId);
    expect(deleted).toBe(1);

    expect(await prisma.entityEdge.findUnique({ where: { id: subFloor.id } })).toBeNull();
    expect(await prisma.entityEdge.findUnique({ where: { id: aboveFloor.id } })).not.toBeNull();
    // B's sub-floor edge survives (prune is workspace-scoped).
    expect(await prisma.entityEdge.findUnique({ where: { id: bSubFloor.id } })).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// self-tuning end-to-end (ties S4 back to S3)
// ---------------------------------------------------------------------------

describe("S4 self-tuning end-to-end", () => {
  it("reinforcing an edge makes S3 spreading activation rank that neighbor higher (the graph learned)", async () => {
    const ws = await seedWs("selftune");
    // ONE seed entity bridges to TWO competing neighbor entities by TWO edges of
    // EQUAL initial weight. Each neighbor entity owns one linked episode/chunk. With
    // equal weights the two neighbors have equal spread activation (a tie broken by
    // chunk id). After we reinforce ONLY edge->neighbor1, neighbor1's chunk must
    // strictly outrank neighbor2's (stronger conductance => more activation).
    const seedEp = await seedEpisode(ws, "st-seed", new Date("2026-05-10T00:00:00Z"));
    const eSeed = await seedEntity(ws, "st-seed-ent", "st-seed-ent");
    const n1Ep = await seedEpisode(ws, "st-n1", new Date("2026-05-09T00:00:00Z"));
    const n1Chunk = await seedRawChunk(ws, n1Ep, "st-n1", "Neighbor one unrelated note.", "unrelated", 71);
    const eN1 = await seedEntity(ws, "st-n1-ent", "st-n1-ent");
    const n2Ep = await seedEpisode(ws, "st-n2", new Date("2026-05-08T00:00:00Z"));
    const n2Chunk = await seedRawChunk(ws, n2Ep, "st-n2", "Neighbor two unrelated note.", "unrelated", 72);
    const eN2 = await seedEntity(ws, "st-n2-ent", "st-n2-ent");

    const edge1 = await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: eSeed, toEntityId: eN1, kind: "RELATED", weight: 1 },
    });
    await prisma.entityEdge.create({
      data: { workspaceId: ws.workspaceId, fromEntityId: eSeed, toEntityId: eN2, kind: "RELATED", weight: 1 },
    });

    await prisma.episodeParticipant.createMany({
      data: [
        { workspaceId: ws.workspaceId, episodeId: seedEp, participantHandle: "st-seed-h", personKey: "person:st-seed", participantEntityId: eSeed, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-10T00:00:00Z") },
        { workspaceId: ws.workspaceId, episodeId: n1Ep, participantHandle: "st-n1-h", personKey: "person:st-n1", participantEntityId: eN1, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-09T00:00:00Z") },
        { workspaceId: ws.workspaceId, episodeId: n2Ep, participantHandle: "st-n2-h", personKey: "person:st-n2", participantEntityId: eN2, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-08T00:00:00Z") },
      ],
    });

    // BEFORE: equal weights => equal activation for the two neighbors.
    const before = await spreadingActivation(prisma, ws.workspaceId, { seedEpisodeIds: [seedEp], limit: 25 });
    const beforeN1 = before.find((c) => c.chunkId === n1Chunk);
    const beforeN2 = before.find((c) => c.chunkId === n2Chunk);
    expect(beforeN1).toBeTruthy();
    expect(beforeN2).toBeTruthy();
    expect(beforeN1!.activation).toBeCloseTo(beforeN2!.activation, 6);

    // REINFORCE edge1 (seed->neighbor1) several times so its conductance clearly
    // exceeds edge2's.
    for (let i = 0; i < 5; i++) await reinforceEdges(prisma, ws.workspaceId, [edge1.id]);
    expect((await getEdge(edge1.id)).weight).toBeGreaterThan(1);

    // AFTER: neighbor1's chunk has STRICTLY higher spread activation (the graph
    // learned) and sorts ahead of neighbor2's.
    const after = await spreadingActivation(prisma, ws.workspaceId, { seedEpisodeIds: [seedEp], limit: 25 });
    const afterN1 = after.find((c) => c.chunkId === n1Chunk);
    const afterN2 = after.find((c) => c.chunkId === n2Chunk);
    expect(afterN1!.activation).toBeGreaterThan(afterN2!.activation);
    expect(after.findIndex((c) => c.chunkId === n1Chunk)).toBeLessThan(
      after.findIndex((c) => c.chunkId === n2Chunk),
    );
  });
});

// ---------------------------------------------------------------------------
// traversedEdgeIds tenancy (the hook input is itself workspace-scoped)
// ---------------------------------------------------------------------------

describe("S4 traversedEdgeIds tenancy", () => {
  it("only returns edges whose bridged episodes both belong to the bound workspace", async () => {
    const wsA = await seedWs("trav-A");
    const seedEp = await seedEpisode(wsA, "tv-seed", new Date("2026-05-10T00:00:00Z"));
    const linkedEp = await seedEpisode(wsA, "tv-linked", new Date("2026-05-09T00:00:00Z"));
    const eSeed = await seedEntity(wsA, "tv-seed-ent", "tv-seed-ent");
    const eLinked = await seedEntity(wsA, "tv-linked-ent", "tv-linked-ent");
    const edge = await prisma.entityEdge.create({
      data: { workspaceId: wsA.workspaceId, fromEntityId: eSeed, toEntityId: eLinked, kind: "RELATED", weight: 1 },
    });
    await prisma.episodeParticipant.createMany({
      data: [
        { workspaceId: wsA.workspaceId, episodeId: seedEp, participantHandle: "tv-s-h", personKey: "person:tv-s", participantEntityId: eSeed, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-10T00:00:00Z") },
        { workspaceId: wsA.workspaceId, episodeId: linkedEp, participantHandle: "tv-l-h", personKey: "person:tv-l", participantEntityId: eLinked, role: "ORIGINATOR", provider: "GMAIL", occurredAt: new Date("2026-05-09T00:00:00Z") },
      ],
    });
    const found = await traversedEdgeIds(prisma, wsA.workspaceId, [seedEp], [linkedEp]);
    expect(found).toEqual([edge.id]);

    // A different workspace bound to the SAME episode ids returns nothing.
    const wsB = await seedWs("trav-B");
    const foundB = await traversedEdgeIds(prisma, wsB.workspaceId, [seedEp], [linkedEp]);
    expect(foundB).toEqual([]);
  });
});

/** Poll an async producer until it returns a non-null value or a deadline elapses. */
async function waitFor<T>(produce: () => Promise<T | null>, timeoutMs = 5_000): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await produce();
    if (v !== null) return v;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 50));
  }
}

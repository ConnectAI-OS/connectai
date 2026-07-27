// GET /brain/graph integration tests.
//
// Stands up a throwaway pgvector container, applies migrations, then seeds TWO
// workspaces:
//   - workspace A: 3 episodes sharing a personKey (participant labels carry a
//     raw name/address that must NEVER egress), entities whose entityKey equals
//     deriveEntityKey(provider, participantsHash.hash) so PARTICIPATES edges
//     resolve, a self-loop EntityEdge (metadata, never an edge), and APPROVED
//     facts with episode provenance;
//   - workspace B: distinct rows that must never leak into A's graph.
// Drives the authed route via app.inject with a stubbed Firebase token.
//
// PRIVACY: asserts no participant label / raw name / address / personKey text
// appears in any payload (labels are entityKey, provider·kind, statement only).
//
// No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { deriveEntityKey } from "../../src/application/services/ingest/entity-resolve.js";
import { MAX_GRAPH_FACTS } from "../../src/application/services/graph/brain-graph.js";

// Stub Firebase token verification: "token:<authSubjectId>" -> { uid }.
vi.mock("../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (typeof token === "string" && token.startsWith("token:")) {
        return { uid: token.slice("token:".length) };
      }
      throw new Error("invalid token");
    },
  }),
}));

const CONTAINER_NAME = `connectai-graph-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55474;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_graph?schema=public`;
const SUBJECT = "graph-owner-subject";
const EMPTY_SUBJECT = "graph-empty-subject";

// Forbidden raw participant identity values seeded on the participant edges.
const RAW_NAME = "Jane Doe";
const RAW_ADDRESS = "jane.doe@acme.example";
const PERSON_KEY = "name:jane doe";

let prisma: PrismaClient;
let app: FastifyInstance;
let workspaceAId: string;
let episodeIds: string[] = [];
let entity1Id: string;
let entity2Id: string;
let factZebraId: string;
// Workspace B row ids: none may ever appear in an A-scoped payload.
let wsBIds: string[] = [];

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

function authed(url: string, subject: string = SUBJECT) {
  return app.inject({
    method: "GET",
    url,
    headers: { authorization: `Bearer token:${subject}` },
  });
}

/** Assert no forbidden raw participant field is anywhere in a JSON payload. */
function assertNoRawFields(payload: string): void {
  for (const forbidden of [RAW_NAME, RAW_ADDRESS, PERSON_KEY, "jane"]) {
    expect(payload.toLowerCase()).not.toContain(forbidden.toLowerCase());
  }
}

/** Assert no workspace-B row id leaked into an A-scoped payload. */
function assertNoWorkspaceB(payload: string): void {
  for (const id of wsBIds) {
    expect(payload).not.toContain(id);
  }
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_graph ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";

  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  // ---- Workspace A -------------------------------------------------------
  const wsA = await prisma.workspace.create({ data: { name: "Graph WS A" } });
  workspaceAId = wsA.id;
  await prisma.user.create({
    data: { workspaceId: wsA.id, authSubjectId: SUBJECT, email: "owner-a@example.com" },
  });
  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const connA = await prisma.connection.create({
    data: { workspaceId: wsA.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });

  // 3 episodes sharing one personKey; episode 1 and 2 carry participantsHash
  // values whose derived entityKey matches a seeded entity.
  const hashes = ["hash-a1", "hash-a2", "hash-a3"];
  for (let i = 0; i < 3; i++) {
    const episode = await prisma.episode.create({
      data: {
        workspaceId: wsA.id,
        connectionId: connA.id,
        provider: "gmail",
        externalId: `thread-a${i + 1}`,
        kind: "EMAIL_THREAD",
        occurredAt: new Date(`2026-06-0${i + 1}T12:00:00.000Z`),
        participantsHash: { hash: hashes[i] },
        breadcrumb: {
          provider: "gmail",
          externalId: `thread-a${i + 1}`,
          permalink: `https://mail.example/a${i + 1}`,
        },
      },
    });
    episodeIds.push(episode.id);
    // The shared participant. The label is the raw name/address (the identity
    // carve-out): it must NEVER be serialized by the graph.
    await prisma.episodeParticipant.create({
      data: {
        workspaceId: wsA.id,
        episodeId: episode.id,
        participantHandle: `handle-a${i + 1}`,
        role: "ORIGINATOR",
        isOwnerSide: false,
        label: `${RAW_NAME} <${RAW_ADDRESS}>`,
        personKey: PERSON_KEY,
        isBulk: false,
        provider: "gmail",
        occurredAt: new Date(`2026-06-0${i + 1}T12:00:00.000Z`),
      },
    });
  }

  // Entities matching episode 1 + 2 via the deterministic key derivation.
  const entity1 = await prisma.derivedEntity.create({
    data: {
      workspaceId: wsA.id,
      entityKey: deriveEntityKey("gmail", "hash-a1"),
      kind: "CUSTOMER",
      attributes: { role: "customer" },
      breadcrumb: { provider: "gmail", externalId: "thread-a1", permalink: "https://mail.example/a1" },
    },
  });
  entity1Id = entity1.id;
  const entity2 = await prisma.derivedEntity.create({
    data: {
      workspaceId: wsA.id,
      entityKey: deriveEntityKey("gmail", "hash-a2"),
      kind: "PERSON",
      attributes: {},
      breadcrumb: { provider: "gmail", externalId: "thread-a2", permalink: "https://mail.example/a2" },
    },
  });
  entity2Id = entity2.id;

  // Self-loop EntityEdges: graph metadata (entity weight), NEVER a serialized edge.
  await prisma.entityEdge.create({
    data: {
      workspaceId: wsA.id,
      fromEntityId: entity1.id,
      toEntityId: entity1.id,
      kind: "SELF",
      weight: 2.5,
    },
  });
  await prisma.entityEdge.create({
    data: {
      workspaceId: wsA.id,
      fromEntityId: entity2.id,
      toEntityId: entity2.id,
      kind: "SELF",
      weight: 1.5,
    },
  });

  // APPROVED, currently-valid facts with episode + entity provenance.
  const factZebra = await prisma.brainFact.create({
    data: {
      workspaceId: wsA.id,
      factKey: "acme.renewal",
      kind: "CONTEXT",
      statement: "Acme renews in Q4 at zebra-tier pricing.",
      confidence: 0.95,
      validFrom: new Date("2026-05-01T00:00:00.000Z"),
      episodeId: episodeIds[0],
      derivedEntityId: entity1.id,
      breadcrumb: { provider: "gmail", externalId: "thread-a1", permalink: "https://mail.example/a1" },
    },
  });
  factZebraId = factZebra.id;
  await prisma.brainFact.create({
    data: {
      workspaceId: wsA.id,
      factKey: "acme.tone",
      kind: "VOICE",
      statement: "Replies to this thread are short and informal.",
      confidence: 0.8,
      validFrom: new Date("2026-05-02T00:00:00.000Z"),
      episodeId: episodeIds[1],
      breadcrumb: { provider: "gmail", externalId: "thread-a2", permalink: "https://mail.example/a2" },
    },
  });

  // ---- Workspace B (isolation control) -----------------------------------
  const wsB = await prisma.workspace.create({ data: { name: "Graph WS B" } });
  const connB = await prisma.connection.create({
    data: { workspaceId: wsB.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  const episodeB = await prisma.episode.create({
    data: {
      workspaceId: wsB.id,
      connectionId: connB.id,
      provider: "gmail",
      externalId: "thread-b1",
      kind: "EMAIL_THREAD",
      occurredAt: new Date("2026-06-05T12:00:00.000Z"),
      participantsHash: { hash: "hash-b1" },
      breadcrumb: { provider: "gmail", externalId: "thread-b1", permalink: "https://mail.example/b1" },
    },
  });
  await prisma.episodeParticipant.create({
    data: {
      workspaceId: wsB.id,
      episodeId: episodeB.id,
      participantHandle: "handle-b1",
      role: "ORIGINATOR",
      personKey: "name:wallaby waters",
      isBulk: false,
      provider: "gmail",
      occurredAt: new Date("2026-06-05T12:00:00.000Z"),
    },
  });
  const entityB = await prisma.derivedEntity.create({
    data: {
      workspaceId: wsB.id,
      entityKey: deriveEntityKey("gmail", "hash-b1"),
      kind: "CUSTOMER",
      attributes: {},
      breadcrumb: { provider: "gmail", externalId: "thread-b1", permalink: "https://mail.example/b1" },
    },
  });
  const factB = await prisma.brainFact.create({
    data: {
      workspaceId: wsB.id,
      factKey: "wallaby.renewal",
      kind: "CONTEXT",
      statement: "Wallaby-secret renewal detail for workspace B.",
      confidence: 0.9,
      validFrom: new Date("2026-05-01T00:00:00.000Z"),
      episodeId: episodeB.id,
      derivedEntityId: entityB.id,
      breadcrumb: { provider: "gmail", externalId: "thread-b1", permalink: "https://mail.example/b1" },
    },
  });
  wsBIds = [wsB.id, episodeB.id, entityB.id, factB.id];

  // ---- Empty workspace (the zero-state) -----------------------------------
  const wsEmpty = await prisma.workspace.create({ data: { name: "Graph WS Empty" } });
  await prisma.user.create({
    data: {
      workspaceId: wsEmpty.id,
      authSubjectId: EMPTY_SUBJECT,
      email: "owner-empty@example.com",
    },
  });

  const serverModule = await import("../../src/index.js");
  app = serverModule.buildServer(prisma);
  await app.ready();
});

afterAll(async () => {
  try {
    if (app) await app.close();
  } catch {
    /* ignore */
  }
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

type Node = {
  id: string;
  type: string;
  label: string;
  kind: string;
  provider: string | null;
  occurredAt: string | null;
  weight: number;
  factCount: number;
};
type Edge = { source: string; target: string; kind: string; weight: number };

describe("GET /brain/graph (integration)", () => {
  it("401s with no Bearer token", async () => {
    const res = await app.inject({ method: "GET", url: "/brain/graph" });
    expect(res.statusCode).toBe(401);
  });

  it("returns the workspace graph with PARTICIPATES and SHARED_PARTICIPANT edges", async () => {
    const res = await authed("/brain/graph");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    const nodes = body.data.nodes as Node[];
    const edges = body.data.edges as Edge[];

    // All three node types are present.
    expect(nodes.some((n) => n.id === `entity:${entity1Id}`)).toBe(true);
    expect(nodes.some((n) => n.id === `episode:${episodeIds[0]}`)).toBe(true);
    expect(nodes.some((n) => n.id === `fact:${factZebraId}`)).toBe(true);

    // Entity labels are the opaque entityKey; episode labels are provider·kind.
    const entityNode = nodes.find((n) => n.id === `entity:${entity1Id}`)!;
    expect(entityNode.label).toBe(deriveEntityKey("gmail", "hash-a1"));
    const episodeNode = nodes.find((n) => n.id === `episode:${episodeIds[0]}`)!;
    expect(episodeNode.label).toBe("gmail · EMAIL_THREAD");
    expect(episodeNode.provider).toBe("gmail");
    expect(episodeNode.occurredAt).toBe("2026-06-01T12:00:00.000Z");

    // PARTICIPATES: entity1 <-> episode1 via the derived participants key, with
    // the self-loop weight carried onto the edge.
    const participates = edges.find(
      (e) =>
        e.kind === "PARTICIPATES" &&
        e.source === `entity:${entity1Id}` &&
        e.target === `episode:${episodeIds[0]}`,
    );
    expect(participates).toBeDefined();
    expect(participates!.weight).toBe(2.5);

    // SHARED_PARTICIPANT: the 3 episodes share one personKey -> 3 pair edges.
    const shared = edges.filter((e) => e.kind === "SHARED_PARTICIPANT");
    expect(shared.length).toBe(3);
    for (const e of shared) {
      expect(e.weight).toBe(1);
      expect(e.source.startsWith("episode:")).toBe(true);
      expect(e.target.startsWith("episode:")).toBe(true);
    }

    // HAS_FACT provenance edges exist (episode -> fact and entity -> fact).
    expect(
      edges.some(
        (e) =>
          e.kind === "HAS_FACT" &&
          e.source === `episode:${episodeIds[0]}` &&
          e.target === `fact:${factZebraId}`,
      ),
    ).toBe(true);
    expect(
      edges.some(
        (e) =>
          e.kind === "HAS_FACT" &&
          e.source === `entity:${entity1Id}` &&
          e.target === `fact:${factZebraId}`,
      ),
    ).toBe(true);

    // Small seed, nothing trimmed.
    expect(body.data.truncated).toBe(false);

    assertNoRawFields(res.payload);
    assertNoWorkspaceB(res.payload);
  });

  it("never serializes a self-loop EntityEdge", async () => {
    const res = await authed("/brain/graph");
    const edges = res.json().data.edges as Edge[];
    for (const e of edges) {
      expect(e.source).not.toBe(e.target);
    }
    expect(edges.some((e) => e.kind === "SELF")).toBe(false);
  });

  it("q filters candidates and pulls in one-hop neighbors of matches", async () => {
    const res = await authed("/brain/graph?q=zebra");
    expect(res.statusCode).toBe(200);
    const nodes = res.json().data.nodes as Node[];

    // The matched fact plus its one-hop neighbors (episode 1 + entity 1).
    expect(nodes.some((n) => n.id === `fact:${factZebraId}`)).toBe(true);
    expect(nodes.some((n) => n.id === `episode:${episodeIds[0]}`)).toBe(true);
    expect(nodes.some((n) => n.id === `entity:${entity1Id}`)).toBe(true);

    // Episode 3 matches neither the query nor a one-hop of any match.
    expect(nodes.some((n) => n.id === `episode:${episodeIds[2]}`)).toBe(false);

    assertNoRawFields(res.payload);
    assertNoWorkspaceB(res.payload);
  });

  it("q matching an episode kind keeps the episodes and their linked entities", async () => {
    const res = await authed("/brain/graph?q=email_thread");
    const nodes = res.json().data.nodes as Node[];
    expect(nodes.filter((n) => n.type === "episode").length).toBe(3);
    expect(nodes.some((n) => n.id === `entity:${entity1Id}`)).toBe(true);
    assertNoRawFields(res.payload);
  });

  it("seed returns the seed node plus its one-hop neighborhood", async () => {
    const res = await authed(`/brain/graph?seed=entity:${entity1Id}`);
    expect(res.statusCode).toBe(200);
    const nodes = res.json().data.nodes as Node[];
    const edges = res.json().data.edges as Edge[];

    expect(nodes.some((n) => n.id === `entity:${entity1Id}`)).toBe(true);
    // Linked episode + attached fact are guaranteed present.
    expect(nodes.some((n) => n.id === `episode:${episodeIds[0]}`)).toBe(true);
    expect(nodes.some((n) => n.id === `fact:${factZebraId}`)).toBe(true);
    expect(
      edges.some(
        (e) =>
          e.kind === "PARTICIPATES" &&
          e.source === `entity:${entity1Id}` &&
          e.target === `episode:${episodeIds[0]}`,
      ),
    ).toBe(true);

    assertNoRawFields(res.payload);
    assertNoWorkspaceB(res.payload);
  });

  it("rejects a malformed seed with a 400", async () => {
    const res = await authed("/brain/graph?seed=not-a-node-id");
    expect(res.statusCode).toBe(400);
  });

  it("caps the fact set and reports truncated:true (MAX_GRAPH_FACTS + 1 facts)", async () => {
    // Push the workspace over the fact cap. The 2 existing facts + these make
    // MAX_GRAPH_FACTS + 3 currently-valid APPROVED facts.
    const seedFacts = Array.from({ length: MAX_GRAPH_FACTS + 1 }, (_, i) => ({
      workspaceId: workspaceAId,
      factKey: `bulk.fact.${i}`,
      kind: "CONTEXT" as const,
      statement: `Bulk graph fact number ${i}.`,
      confidence: 0.5,
      validFrom: new Date("2026-04-01T00:00:00.000Z"),
      breadcrumb: { provider: "gmail", externalId: `bulk-${i}`, permalink: `https://mail.example/bulk-${i}` },
    }));
    await prisma.brainFact.createMany({ data: seedFacts });

    const res = await authed("/brain/graph");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.truncated).toBe(true);
    const factNodes = (body.data.nodes as Node[]).filter((n) => n.type === "fact");
    expect(factNodes.length).toBe(MAX_GRAPH_FACTS);
    assertNoRawFields(res.payload);
    assertNoWorkspaceB(res.payload);
  });

  it("returns an empty graph for an empty workspace", async () => {
    const res = await authed("/brain/graph", EMPTY_SUBJECT);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ nodes: [], edges: [], truncated: false });
  });

  it("entity2 links episode 2 (second derived-key match) and carries its self-loop weight", async () => {
    const res = await authed(`/brain/graph?seed=episode:${episodeIds[1]}`);
    const edges = res.json().data.edges as Edge[];
    const participates = edges.find(
      (e) =>
        e.kind === "PARTICIPATES" &&
        e.source === `entity:${entity2Id}` &&
        e.target === `episode:${episodeIds[1]}`,
    );
    expect(participates).toBeDefined();
    expect(participates!.weight).toBe(1.5);
  });
});

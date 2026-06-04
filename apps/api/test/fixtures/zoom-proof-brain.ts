import {
  EMBEDDING_DIM,
  type PrismaClient,
} from "@connectai/database";
import {
  embedFixtureQuery,
  fixtureThemeVector,
  seedFixtureBrain,
  type FixtureBrain,
} from "../eval/fixture-brain.js";

export const ZOOM_PROOF_MODEL = "qwen2.5:latest";

export const ZOOM_PROOF_QUESTIONS = {
  zoomOnly:
    "What did the Zoom meeting transcript decide about the pilot discount follow-up?",
  mixed:
    "What do connected sources say about the Q3 board offsite and the Zoom pilot discount follow-up?",
} as const;

export interface ZoomProofBrain extends FixtureBrain {
  zoom: {
    workspaceId: string;
    connectionId: string;
    episodeId: string;
    salesChunkId: string;
  };
}

export function zoomProofThemeVector(jitter = 0): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  for (let i = 0; i < 8; i++) v[64 + i] = 1;
  if (jitter !== 0) v[700 + (jitter % 200)] = 0.01 * jitter;
  return normalize(v);
}

export function vectorDistance(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += (a[i] ?? 0) * (b[i] ?? 0);
  return 1 - dot;
}

function normalize(v: readonly number[]): number[] {
  const norm = Math.sqrt(v.reduce((sum, value) => sum + value * value, 0)) || 1;
  return v.map((value) => value / norm);
}

function mixVectors(vectors: readonly number[][]): number[] {
  const out = new Array<number>(EMBEDDING_DIM).fill(0);
  for (const vector of vectors) {
    for (let i = 0; i < EMBEDDING_DIM; i++) out[i] += vector[i] ?? 0;
  }
  return normalize(out);
}

export function embedZoomProofQuery(query: string): number[] {
  const q = query.toLowerCase();
  const wantsZoom =
    /zoom|meeting transcript|pilot discount|pricing recap|sales call|follow.?up/.test(q);
  const wantsBoard = /board|offsite|off-site|q3 planning|leadership/.test(q);

  if (wantsZoom && wantsBoard) {
    return mixVectors([zoomProofThemeVector(), fixtureThemeVector("board_offsite")]);
  }
  if (wantsZoom) return zoomProofThemeVector();
  return embedFixtureQuery(query);
}

async function insertProofEmbedding(
  client: PrismaClient,
  args: { id: string; workspaceId: string; chunkId: string; vector: number[] },
): Promise<void> {
  const literal = `[${args.vector.join(",")}]`;
  await client.$executeRaw`
    INSERT INTO "Embedding" ("id", "workspaceId", "chunkId", "vector", "model", "createdAt")
    VALUES (${args.id}, ${args.workspaceId}, ${args.chunkId}, ${literal}::vector, ${ZOOM_PROOF_MODEL}, now())
  `;
}

function zoomBreadcrumb(externalId: string) {
  return {
    provider: "ZOOM",
    externalId,
    permalink: `https://zoom.us/rec/share/${externalId}`,
  };
}

export async function seedZoomProofBrain(client: PrismaClient): Promise<ZoomProofBrain> {
  const base = await seedFixtureBrain(client);

  const zoomType = await client.connectorType.create({
    data: {
      key: "zoom",
      mechanism: "API",
      capabilities: { read: ["meeting_transcript"], act: [] },
      tosRisk: "LOW",
      displayName: "Zoom",
    },
  });
  const zoomConnection = await client.connection.create({
    data: {
      workspaceId: base.acme.workspaceId,
      connectorTypeId: zoomType.id,
      status: "READY",
      lastSyncAt: new Date("2026-05-22T00:00:00Z"),
      config: {},
    },
  });

  const externalId = "zoom-proof-transcript-1";
  const zoomEpisode = await client.episode.create({
    data: {
      workspaceId: base.acme.workspaceId,
      connectionId: zoomConnection.id,
      provider: "ZOOM",
      externalId,
      kind: "MEETING_TRANSCRIPT",
      occurredAt: new Date("2026-05-22T16:30:00Z"),
      breadcrumb: zoomBreadcrumb(externalId),
      coverageState: "RECENT_WINDOW",
      participantsHash: { hash: "ph_zoom_proof" },
    },
  });

  const derivedText =
    "A Zoom meeting transcript summary says the pilot discount was approved, renewal risk was reduced, and a pricing recap follow-up is due after the sales call.";
  const zoomChunk = await client.chunk.create({
    data: {
      workspaceId: base.acme.workspaceId,
      episodeId: zoomEpisode.id,
      derivedText,
      breadcrumb: zoomBreadcrumb(externalId),
      tokenCount: derivedText.split(/\s+/).length,
    },
  });
  await insertProofEmbedding(client, {
    id: `emb_${zoomChunk.id}`,
    workspaceId: base.acme.workspaceId,
    chunkId: zoomChunk.id,
    vector: zoomProofThemeVector(1),
  });

  return {
    ...base,
    zoom: {
      workspaceId: base.acme.workspaceId,
      connectionId: zoomConnection.id,
      episodeId: zoomEpisode.id,
      salesChunkId: zoomChunk.id,
    },
  };
}

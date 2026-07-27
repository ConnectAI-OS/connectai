// Brain graph service. Builds the node/edge payload for the graph visualization
// page (GET /brain/graph): derived entities, ranked episodes, and approved facts
// linked by participant co-occurrence. ALL queries are typed Prisma calls with an
// explicit workspaceId in every where (never $queryRaw), so the graph can never
// cross a tenant boundary even if RLS were misconfigured.
//
// PRIVACY (BINDING, .claude/rules/database.md section 2): the serialized labels
// are the opaque entityKey (entities), a "<provider> · <kind>" derived string
// (episodes), and the derived BrainFact.statement truncated to 120 chars (facts).
// EpisodeParticipant.label, personKey, and DerivedEntity.attributes are NEVER
// serialized; personKey is read server-side ONLY to compute co-occurrence.
// Breadcrumbs are projected to { provider, externalId, permalink } before
// egress so unknown future breadcrumb keys never leave the server.
//
// No em dashes (CLAUDE.md).

import type { PrismaClient } from "@connectai/database";
import { deriveEntityKey } from "../ingest/entity-resolve.js";

export const MAX_GRAPH_ENTITIES = 200;
export const MAX_GRAPH_EPISODES = 150;
export const MAX_GRAPH_FACTS = 150;
export const MAX_GRAPH_EDGES = 600;
// EntityEdge scan budget: a few multiples of MAX_GRAPH_EDGES so co-occurrence
// and adjacency still have enough edges to work with after node trimming.
export const MAX_EDGE_SCAN = MAX_GRAPH_EDGES * 3;
export const MAX_EPISODE_SCAN = 500;
export const MAX_PARTICIPANT_SCAN = 3000;
export const HUB_PERSONKEY_CAP = 30;

const FACT_LABEL_MAX = 120;

export type GraphNodeType = "entity" | "episode" | "fact";

export interface GraphNode {
  id: string;
  type: GraphNodeType;
  label: string;
  kind: string;
  provider: string | null;
  occurredAt: string | null;
  weight: number;
  factCount: number;
  breadcrumb: unknown;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: string;
  weight: number;
}

export interface BrainGraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested without a database).
// ---------------------------------------------------------------------------

/**
 * Defensive read of Episode.participantsHash. The ingest sink writes the JSON
 * shape `{ hash: string }` (brain-sinks.persistEpisode); anything else (null,
 * a bare string, a malformed object) yields null and the episode simply has no
 * entity link.
 */
export function parseParticipantsHash(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const hash = (value as Record<string, unknown>)["hash"];
  if (typeof hash !== "string" || hash.trim().length === 0) return null;
  return hash;
}

/** Truncate a derived fact statement to the graph label budget. */
export function truncateFactLabel(statement: string): string {
  if (statement.length <= FACT_LABEL_MAX) return statement;
  return `${statement.slice(0, FACT_LABEL_MAX - 1)}…`;
}

/** Defensive read of the { provider } field off a breadcrumb JSON value. */
export function providerFromBreadcrumb(breadcrumb: unknown): string | null {
  if (!breadcrumb || typeof breadcrumb !== "object" || Array.isArray(breadcrumb)) {
    return null;
  }
  const provider = (breadcrumb as Record<string, unknown>)["provider"];
  return typeof provider === "string" && provider.length > 0 ? provider : null;
}

/** The only breadcrumb keys that ever egress (database.md section 2). */
export interface ProjectedBreadcrumb {
  provider?: string;
  externalId?: string;
  permalink?: string;
}

/**
 * Project a breadcrumb JSON value to the documented { provider, externalId,
 * permalink } shape, each key kept only when it is a string, so unknown future
 * breadcrumb keys never egress. Malformed values project to null.
 */
export function projectBreadcrumb(breadcrumb: unknown): ProjectedBreadcrumb | null {
  if (!breadcrumb || typeof breadcrumb !== "object" || Array.isArray(breadcrumb)) {
    return null;
  }
  const source = breadcrumb as Record<string, unknown>;
  const projected: ProjectedBreadcrumb = {};
  const provider = source["provider"];
  if (typeof provider === "string") projected.provider = provider;
  const externalId = source["externalId"];
  if (typeof externalId === "string") projected.externalId = externalId;
  const permalink = source["permalink"];
  if (typeof permalink === "string") projected.permalink = permalink;
  return projected;
}

export interface RankableEpisode {
  id: string;
  importance: number;
  occurredAt: Date;
}

/**
 * Keep the top `max` episodes by importance (participant count + fact count),
 * tiebreak occurredAt desc. `forceIds` (the seed neighborhood) are always kept
 * first and consume budget. Returns the kept ids plus whether anything was
 * trimmed.
 */
export function rankEpisodes(
  candidates: readonly RankableEpisode[],
  max: number,
  forceIds: ReadonlySet<string> = new Set(),
): { keptIds: Set<string>; trimmed: boolean } {
  const kept = new Set<string>();
  for (const c of candidates) {
    if (forceIds.has(c.id)) kept.add(c.id);
  }
  const ranked = [...candidates].sort(
    (a, b) => b.importance - a.importance || b.occurredAt.getTime() - a.occurredAt.getTime(),
  );
  for (const c of ranked) {
    if (kept.size >= max) break;
    kept.add(c.id);
  }
  return { keptIds: kept, trimmed: kept.size < candidates.length };
}

export interface ParticipantRow {
  episodeId: string;
  personKey: string;
}

export interface SharedParticipantEdge {
  a: string;
  b: string;
  weight: number;
}

/**
 * Episode<->episode co-occurrence: two episodes share an edge weighted by how
 * many personKeys they have in common. Hub keys touching more than `hubCap`
 * episodes are SKIPPED (a newsletter-like sender would otherwise produce a
 * near-complete graph). personKey stays server-side; only the pair edges leave.
 */
export function buildSharedParticipantEdges(
  rows: readonly ParticipantRow[],
  hubCap: number = HUB_PERSONKEY_CAP,
): SharedParticipantEdge[] {
  const byPerson = new Map<string, Set<string>>();
  for (const row of rows) {
    let set = byPerson.get(row.personKey);
    if (!set) {
      set = new Set();
      byPerson.set(row.personKey, set);
    }
    set.add(row.episodeId);
  }
  const pairWeights = new Map<string, SharedParticipantEdge>();
  for (const episodeIds of byPerson.values()) {
    if (episodeIds.size < 2 || episodeIds.size > hubCap) continue;
    const ids = [...episodeIds].sort();
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = `${ids[i]}|${ids[j]}`;
        const existing = pairWeights.get(key);
        if (existing) {
          existing.weight += 1;
        } else {
          pairWeights.set(key, { a: ids[i]!, b: ids[j]!, weight: 1 });
        }
      }
    }
  }
  return [...pairWeights.values()].sort((x, y) => y.weight - x.weight);
}

/**
 * Symmetric entity adjacency built ONCE from the edge rows (self-loops are
 * metadata, not adjacency), so neighbor lookups are O(1) per entity instead of
 * a scan of the full edge list per matched entity.
 */
export function buildEntityAdjacency(
  rows: readonly { fromEntityId: string; toEntityId: string }[],
): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>();
  const link = (from: string, to: string): void => {
    let set = adjacency.get(from);
    if (!set) {
      set = new Set();
      adjacency.set(from, set);
    }
    set.add(to);
  };
  for (const row of rows) {
    if (row.fromEntityId === row.toEntityId) continue;
    link(row.fromEntityId, row.toEntityId);
    link(row.toEntityId, row.fromEntityId);
  }
  return adjacency;
}

// ---------------------------------------------------------------------------
// Graph build
// ---------------------------------------------------------------------------

interface EpisodeCandidate {
  id: string;
  provider: string;
  kind: string;
  occurredAt: Date;
  breadcrumb: unknown;
  // The raw participantsHash JSON, held server-side only for entity matching.
  participantsRaw: unknown;
  entityKey: string | null;
  participantCount: number;
  factCount: number;
  importance: number;
}

interface EntityCandidate {
  id: string;
  entityKey: string;
  kind: string;
  breadcrumb: unknown;
  selfLoopWeight: number;
  factCount: number;
  linkedEpisodeIds: Set<string>;
}

interface FactCandidate {
  id: string;
  kind: string;
  statement: string;
  confidence: number;
  validFrom: Date;
  episodeId: string | null;
  derivedEntityId: string | null;
  breadcrumb: unknown;
}

interface ParsedSeed {
  type: GraphNodeType;
  rowId: string;
}

function parseSeed(seed: string | undefined): ParsedSeed | null {
  if (!seed) return null;
  const match = /^(entity|episode|fact):(\S+)$/.exec(seed);
  if (!match) return null;
  return { type: match[1] as GraphNodeType, rowId: match[2]! };
}

function edgeKey(e: GraphEdge): string {
  return `${e.source}|${e.target}|${e.kind}`;
}

/**
 * Build the workspace's brain graph. `q` filters candidates case-insensitively
 * (entity entityKey, fact statement, episode provider/kind) BEFORE ranking and
 * pulls in the one-hop neighbors of every match; `seed` (a click-to-expand node
 * id) guarantees the seed node plus its full one-hop neighborhood within the
 * scanned candidate universe before the remaining budget is filled with the
 * top-ranked nodes.
 */
export async function buildBrainGraph(
  prisma: PrismaClient,
  workspaceId: string,
  opts: { q?: string; seed?: string } = {},
): Promise<BrainGraphData> {
  let truncated = false;
  const seed = parseSeed(opts.seed);

  // (a) Scan the most recent episodes; take one over the cap so a full page is
  // distinguishable from a trimmed one.
  const episodeRows = await prisma.episode.findMany({
    where: { workspaceId },
    select: {
      id: true,
      provider: true,
      kind: true,
      occurredAt: true,
      participantsHash: true,
      breadcrumb: true,
    },
    orderBy: { occurredAt: "desc" },
    take: MAX_EPISODE_SCAN + 1,
  });
  if (episodeRows.length > MAX_EPISODE_SCAN) {
    truncated = true;
    episodeRows.length = MAX_EPISODE_SCAN;
  }

  const scannedEpisodeIds = episodeRows.map((r) => r.id);

  // (b) Current (non-superseded) entities, newest-first so the page under the
  // cap is deterministic.
  const entityRows = await prisma.derivedEntity.findMany({
    where: { workspaceId, supersededAt: null },
    select: { id: true, entityKey: true, kind: true, breadcrumb: true },
    orderBy: { createdAt: "desc" },
    take: MAX_GRAPH_ENTITIES + 1,
  });
  if (entityRows.length > MAX_GRAPH_ENTITIES) {
    truncated = true;
    entityRows.length = MAX_GRAPH_ENTITIES;
  }
  const scannedEntityIds = entityRows.map((r) => r.id);

  // (c) Importance inputs, scoped to the scanned candidates (never the whole
  // workspace): non-bulk participant count + APPROVED fact count per scanned
  // episode, plus APPROVED fact count per scanned entity.
  const [participantCounts, factCountsByEpisode, factCountsByEntity] = await Promise.all([
    prisma.episodeParticipant.groupBy({
      by: ["episodeId"],
      where: { workspaceId, isBulk: false, episodeId: { in: scannedEpisodeIds } },
      _count: { episodeId: true },
    }),
    prisma.brainFact.groupBy({
      by: ["episodeId"],
      where: { workspaceId, status: "APPROVED", episodeId: { in: scannedEpisodeIds } },
      _count: { episodeId: true },
    }),
    prisma.brainFact.groupBy({
      by: ["derivedEntityId"],
      where: { workspaceId, status: "APPROVED", derivedEntityId: { in: scannedEntityIds } },
      _count: { derivedEntityId: true },
    }),
  ]);
  const participantCountByEpisode = new Map(
    participantCounts.map((r) => [r.episodeId, r._count.episodeId]),
  );
  const factCountByEpisode = new Map(
    factCountsByEpisode.flatMap((r) =>
      r.episodeId != null ? [[r.episodeId, r._count.episodeId] as const] : [],
    ),
  );
  const factCountByEntity = new Map(
    factCountsByEntity.flatMap((r) =>
      r.derivedEntityId != null ? [[r.derivedEntityId, r._count.derivedEntityId] as const] : [],
    ),
  );

  // (d) Entity edges, heaviest-first under the scan cap so co-occurrence and
  // adjacency keep the strongest links when a workspace exceeds the budget.
  const entityEdgeRows = await prisma.entityEdge.findMany({
    where: { workspaceId },
    select: { fromEntityId: true, toEntityId: true, kind: true, weight: true },
    orderBy: { weight: "desc" },
    take: MAX_EDGE_SCAN + 1,
  });
  if (entityEdgeRows.length > MAX_EDGE_SCAN) {
    truncated = true;
    entityEdgeRows.length = MAX_EDGE_SCAN;
  }

  // (e) Top currently-valid APPROVED facts. Facts whose episode gets trimmed
  // stay in the graph (unattached is fine).
  const factRows = await prisma.brainFact.findMany({
    where: { workspaceId, status: "APPROVED", validTo: null },
    select: {
      id: true,
      kind: true,
      statement: true,
      confidence: true,
      validFrom: true,
      episodeId: true,
      derivedEntityId: true,
      breadcrumb: true,
    },
    orderBy: [{ confidence: "desc" }, { createdAt: "desc" }],
    take: MAX_GRAPH_FACTS + 1,
  });
  if (factRows.length > MAX_GRAPH_FACTS) {
    truncated = true;
    factRows.length = MAX_GRAPH_FACTS;
  }

  // Per-entity self-loop weight (metadata, never a serialized edge) and the
  // symmetric adjacency map, both built ONCE from the edge rows.
  const selfLoopWeightByEntity = new Map<string, number>();
  for (const edge of entityEdgeRows) {
    if (edge.fromEntityId === edge.toEntityId) {
      selfLoopWeightByEntity.set(edge.fromEntityId, edge.weight);
    }
  }
  const entityAdjacency = buildEntityAdjacency(entityEdgeRows);

  // Candidate constructors, shared by the scan pools and the seed re-fetch.
  const toEpisodeCandidate = (row: {
    id: string;
    provider: string;
    kind: string;
    occurredAt: Date;
    participantsHash: unknown;
    breadcrumb: unknown;
  }): EpisodeCandidate => ({
    id: row.id,
    provider: row.provider,
    kind: row.kind,
    occurredAt: row.occurredAt,
    breadcrumb: row.breadcrumb,
    participantsRaw: row.participantsHash,
    entityKey: null,
    participantCount: participantCountByEpisode.get(row.id) ?? 0,
    factCount: factCountByEpisode.get(row.id) ?? 0,
    importance: 0,
  });
  const toEntityCandidate = (row: {
    id: string;
    entityKey: string;
    kind: string;
    breadcrumb: unknown;
  }): EntityCandidate => ({
    id: row.id,
    entityKey: row.entityKey,
    kind: row.kind,
    breadcrumb: row.breadcrumb,
    selfLoopWeight: selfLoopWeightByEntity.get(row.id) ?? 1,
    factCount: factCountByEntity.get(row.id) ?? 0,
    linkedEpisodeIds: new Set(),
  });
  const toFactCandidate = (row: {
    id: string;
    kind: string;
    statement: string;
    confidence: number;
    validFrom: Date;
    episodeId: string | null;
    derivedEntityId: string | null;
    breadcrumb: unknown;
  }): FactCandidate => ({
    id: row.id,
    kind: row.kind,
    statement: row.statement,
    confidence: row.confidence,
    validFrom: row.validFrom,
    episodeId: row.episodeId,
    derivedEntityId: row.derivedEntityId,
    breadcrumb: row.breadcrumb,
  });

  // Candidate pools.
  const episodes = new Map<string, EpisodeCandidate>();
  for (const row of episodeRows) episodes.set(row.id, toEpisodeCandidate(row));
  const entities = new Map<string, EntityCandidate>();
  for (const row of entityRows) entities.set(row.id, toEntityCandidate(row));
  const facts = new Map<string, FactCandidate>();
  for (const row of factRows) facts.set(row.id, toFactCandidate(row));

  // Seed guarantee, part 1: the seed row itself must be in the pool even when
  // the scan / top-N missed it. Every fetch stays workspace-scoped.
  if (seed) {
    if (seed.type === "episode" && !episodes.has(seed.rowId)) {
      const row = await prisma.episode.findFirst({
        where: { workspaceId, id: seed.rowId },
        select: {
          id: true,
          provider: true,
          kind: true,
          occurredAt: true,
          participantsHash: true,
          breadcrumb: true,
        },
      });
      if (row) {
        episodes.set(row.id, toEpisodeCandidate(row));
      }
    } else if (seed.type === "entity" && !entities.has(seed.rowId)) {
      const row = await prisma.derivedEntity.findFirst({
        where: { workspaceId, id: seed.rowId, supersededAt: null },
        select: { id: true, entityKey: true, kind: true, breadcrumb: true },
      });
      if (row) {
        entities.set(row.id, toEntityCandidate(row));
      }
    } else if (seed.type === "fact" && !facts.has(seed.rowId)) {
      const row = await prisma.brainFact.findFirst({
        where: { workspaceId, id: seed.rowId, status: "APPROVED", validTo: null },
        select: {
          id: true,
          kind: true,
          statement: true,
          confidence: true,
          validFrom: true,
          episodeId: true,
          derivedEntityId: true,
          breadcrumb: true,
        },
      });
      if (row) {
        facts.set(row.id, toFactCandidate(row));
      }
    }
  }

  // Entity<->episode links via the deterministic participants-hash key. The
  // participantsHash JSON is `{ hash }`; read defensively and skip when absent.
  const entityByKey = new Map<string, EntityCandidate>();
  for (const entity of entities.values()) entityByKey.set(entity.entityKey, entity);
  const linkedEntityByEpisode = new Map<string, EntityCandidate>();
  for (const episode of episodes.values()) {
    const hash = parseParticipantsHash(episode.participantsRaw);
    if (!hash) continue;
    const key = deriveEntityKey(episode.provider, hash);
    episode.entityKey = key;
    const entity = entityByKey.get(key);
    if (!entity) continue;
    entity.linkedEpisodeIds.add(episode.id);
    linkedEntityByEpisode.set(episode.id, entity);
  }

  // (f) q filter: match candidates case-insensitively BEFORE ranking, then pull
  // in the one-hop neighbors of every match.
  const q = opts.q?.trim().toLowerCase() ?? "";
  if (q.length > 0) {
    const keepEntities = new Set<string>();
    const keepEpisodes = new Set<string>();
    const keepFacts = new Set<string>();

    for (const entity of entities.values()) {
      if (entity.entityKey.toLowerCase().includes(q)) keepEntities.add(entity.id);
    }
    for (const episode of episodes.values()) {
      if (
        episode.provider.toLowerCase().includes(q) ||
        episode.kind.toLowerCase().includes(q)
      ) {
        keepEpisodes.add(episode.id);
      }
    }
    for (const fact of facts.values()) {
      if (fact.statement.toLowerCase().includes(q)) keepFacts.add(fact.id);
    }

    // One-hop neighbors of the direct matches (computed over the candidate
    // links, before any of the sets below are mutated).
    const matchedEntities = new Set(keepEntities);
    const matchedEpisodes = new Set(keepEpisodes);
    const matchedFacts = new Set(keepFacts);
    for (const entityId of matchedEntities) {
      const entity = entities.get(entityId)!;
      for (const episodeId of entity.linkedEpisodeIds) keepEpisodes.add(episodeId);
      for (const neighborId of entityAdjacency.get(entityId) ?? []) {
        keepEntities.add(neighborId);
      }
    }
    for (const fact of facts.values()) {
      if (matchedFacts.has(fact.id)) {
        if (fact.episodeId) keepEpisodes.add(fact.episodeId);
        if (fact.derivedEntityId) keepEntities.add(fact.derivedEntityId);
        continue;
      }
      if (
        (fact.episodeId && matchedEpisodes.has(fact.episodeId)) ||
        (fact.derivedEntityId && matchedEntities.has(fact.derivedEntityId))
      ) {
        keepFacts.add(fact.id);
      }
    }
    for (const episodeId of matchedEpisodes) {
      const entity = linkedEntityByEpisode.get(episodeId);
      if (entity) keepEntities.add(entity.id);
    }
    // The seed neighborhood survives the filter (applied below); everything
    // else outside the match + neighbor sets is dropped.
    for (const id of [...entities.keys()]) {
      if (!keepEntities.has(id) && !(seed?.type === "entity" && seed.rowId === id)) {
        entities.delete(id);
      }
    }
    for (const id of [...episodes.keys()]) {
      if (!keepEpisodes.has(id) && !(seed?.type === "episode" && seed.rowId === id)) {
        episodes.delete(id);
      }
    }
    for (const id of [...facts.keys()]) {
      if (!keepFacts.has(id) && !(seed?.type === "fact" && seed.rowId === id)) {
        facts.delete(id);
      }
    }
  }

  // Seed guarantee, part 2: the one-hop neighborhood of the seed is force-kept
  // through the ranking budget.
  const forcedEpisodeIds = new Set<string>();
  const forcedEntityIds = new Set<string>();
  const forcedFactIds = new Set<string>();
  if (seed) {
    if (seed.type === "episode" && episodes.has(seed.rowId)) {
      forcedEpisodeIds.add(seed.rowId);
      const entity = linkedEntityByEpisode.get(seed.rowId);
      if (entity) forcedEntityIds.add(entity.id);
      for (const fact of facts.values()) {
        if (fact.episodeId === seed.rowId) forcedFactIds.add(fact.id);
      }
    } else if (seed.type === "entity" && entities.has(seed.rowId)) {
      forcedEntityIds.add(seed.rowId);
      const entity = entities.get(seed.rowId)!;
      for (const episodeId of entity.linkedEpisodeIds) forcedEpisodeIds.add(episodeId);
      for (const fact of facts.values()) {
        if (fact.derivedEntityId === seed.rowId) forcedFactIds.add(fact.id);
      }
      for (const neighborId of entityAdjacency.get(seed.rowId) ?? []) {
        if (entities.has(neighborId)) forcedEntityIds.add(neighborId);
      }
    } else if (seed.type === "fact" && facts.has(seed.rowId)) {
      forcedFactIds.add(seed.rowId);
      const fact = facts.get(seed.rowId)!;
      if (fact.episodeId && episodes.has(fact.episodeId)) {
        forcedEpisodeIds.add(fact.episodeId);
      }
      if (fact.derivedEntityId && entities.has(fact.derivedEntityId)) {
        forcedEntityIds.add(fact.derivedEntityId);
      }
    }
  }

  // Rank the episodes: importance = non-bulk participant count + approved fact
  // count, tiebreak occurredAt desc; the seed neighborhood is force-kept.
  for (const episode of episodes.values()) {
    episode.importance = episode.participantCount + episode.factCount;
  }
  const { keptIds: keptEpisodeIds, trimmed: episodesTrimmed } = rankEpisodes(
    [...episodes.values()],
    MAX_GRAPH_EPISODES,
    forcedEpisodeIds,
  );
  if (episodesTrimmed) truncated = true;

  // (d) Episode<->episode co-occurrence over the KEPT episodes. personKey is
  // read server-side only; hub keys are skipped.
  let sharedEdges: SharedParticipantEdge[] = [];
  if (keptEpisodeIds.size > 1) {
    const participantRows = await prisma.episodeParticipant.findMany({
      where: { workspaceId, isBulk: false, episodeId: { in: [...keptEpisodeIds] } },
      select: { episodeId: true, personKey: true },
      take: MAX_PARTICIPANT_SCAN + 1,
    });
    if (participantRows.length > MAX_PARTICIPANT_SCAN) {
      truncated = true;
      participantRows.length = MAX_PARTICIPANT_SCAN;
    }
    sharedEdges = buildSharedParticipantEdges(participantRows, HUB_PERSONKEY_CAP);
  }

  // Serialize nodes.
  const nodes: GraphNode[] = [];
  const nodeIds = new Set<string>();
  for (const entity of entities.values()) {
    const id = `entity:${entity.id}`;
    nodeIds.add(id);
    nodes.push({
      id,
      type: "entity",
      // The opaque derived handle, never a display name or address.
      label: entity.entityKey,
      kind: entity.kind,
      provider: providerFromBreadcrumb(entity.breadcrumb),
      occurredAt: null,
      weight: entity.linkedEpisodeIds.size + entity.selfLoopWeight,
      factCount: entity.factCount,
      breadcrumb: projectBreadcrumb(entity.breadcrumb),
    });
  }
  for (const episodeId of keptEpisodeIds) {
    const episode = episodes.get(episodeId);
    if (!episode) continue;
    const id = `episode:${episode.id}`;
    nodeIds.add(id);
    nodes.push({
      id,
      type: "episode",
      // A derived provider/kind string, never a subject or participant name.
      label: `${episode.provider} · ${episode.kind}`,
      kind: episode.kind,
      provider: episode.provider,
      occurredAt: episode.occurredAt.toISOString(),
      weight: episode.importance,
      factCount: episode.factCount,
      breadcrumb: projectBreadcrumb(episode.breadcrumb),
    });
  }
  for (const fact of facts.values()) {
    const id = `fact:${fact.id}`;
    nodeIds.add(id);
    nodes.push({
      id,
      type: "fact",
      label: truncateFactLabel(fact.statement),
      kind: fact.kind,
      provider: providerFromBreadcrumb(fact.breadcrumb),
      occurredAt: fact.validFrom.toISOString(),
      weight: fact.confidence,
      factCount: 0,
      breadcrumb: projectBreadcrumb(fact.breadcrumb),
    });
  }

  // Serialize edges. Order: PARTICIPATES, entity<->entity pass-throughs,
  // HAS_FACT, then SHARED_PARTICIPANT (already weight-desc); the overall list
  // is capped at MAX_GRAPH_EDGES. Self-loop EntityEdges are NEVER serialized.
  const edges: GraphEdge[] = [];
  const seenEdges = new Set<string>();
  const pushEdge = (edge: GraphEdge): void => {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) return;
    const key = edgeKey(edge);
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    edges.push(edge);
  };

  for (const [episodeId, entity] of linkedEntityByEpisode) {
    pushEdge({
      source: `entity:${entity.id}`,
      target: `episode:${episodeId}`,
      kind: "PARTICIPATES",
      weight: entity.selfLoopWeight,
    });
  }
  for (const edge of entityEdgeRows) {
    if (edge.fromEntityId === edge.toEntityId) continue; // self-loops are metadata, not edges
    pushEdge({
      source: `entity:${edge.fromEntityId}`,
      target: `entity:${edge.toEntityId}`,
      kind: edge.kind,
      weight: edge.weight,
    });
  }
  for (const fact of facts.values()) {
    if (fact.episodeId) {
      pushEdge({
        source: `episode:${fact.episodeId}`,
        target: `fact:${fact.id}`,
        kind: "HAS_FACT",
        weight: fact.confidence,
      });
    }
    if (fact.derivedEntityId) {
      pushEdge({
        source: `entity:${fact.derivedEntityId}`,
        target: `fact:${fact.id}`,
        kind: "HAS_FACT",
        weight: fact.confidence,
      });
    }
  }
  for (const shared of sharedEdges) {
    pushEdge({
      source: `episode:${shared.a}`,
      target: `episode:${shared.b}`,
      kind: "SHARED_PARTICIPANT",
      weight: shared.weight,
    });
  }
  if (edges.length > MAX_GRAPH_EDGES) {
    truncated = true;
    edges.length = MAX_GRAPH_EDGES;
  }

  return { nodes, edges, truncated };
}

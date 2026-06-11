// Workspace-scoped HYBRID retrieval primitive (TASK-7, M2; S3 governed-raw).
//
// hybridSearch fuses a DENSE leg (pgvector HNSW cosine over the raw-chunk
// embedding) and a LEXICAL leg (Postgres full-text ts_rank over Chunk.rawText)
// with Reciprocal Rank Fusion. It is the body behind the `semantic_search` tool
// and the loop's recall path.
//
// GOVERNED-RAW (S3, .claude/rules/database.md section 2): retrieval is RAW-ONLY.
// Governed-raw is the DEFAULT substrate, so BOTH legs run over durable raw:
//   - DENSE: ANN over `Embedding` WHERE `embeddingSource = 'raw'` (the S2
//     discriminator), JOINed to its Chunk. A 'derived' embedding is NOT a
//     retrieval source and is excluded by this predicate.
//   - LEXICAL: FTS over `Chunk.rawText`, using the BYTE-EXACT S1 GIN expression
//     `to_tsvector('english', coalesce("rawText", ''))` so the planner uses the
//     `Chunk_rawText_fts_idx` Bitmap Index Scan (a drift would silently seq-scan).
// derivedText is loop ENRICHMENT, NOT a retrieval source: there is NO
// coalesce-to-derived fallback here.
//
// TENANCY (load-bearing, SR-2): `workspaceId` is the NON-optional first arg.
// Both legs are raw `$queryRaw` queries, and the @connectai/database `$extends`
// tenancy backstop does NOT intercept `$queryRaw`/`$executeRaw` (documented in
// packages/database/src/index.ts). So each leg HAND-SCOPES the tenant with an
// explicit `"Embedding"."workspaceId" = ${workspaceId}` predicate, the
// workspaceId (and the query vector, and every filter value) bound as a
// PARAMETER via Prisma's tagged-template `$queryRaw` (never string-concatenated,
// so there is no injection surface). The hybrid-tenancy integration test is the
// non-vacuous proof that a cross-tenant near-match never leaks through either
// leg or the fused set.
//
// PRIVACY (.claude/rules/database.md section 2): every returned passage is the
// durable governed `Chunk.rawText` plus its `breadcrumb`. Grounding now cites the
// durable raw chunk directly (id + breadcrumb). The query embedding is computed
// over the OWNER's free-text query string through the @connectai/inference
// `embed()` chokepoint; the tool layer redacts that query to a sentinel before
// any ledger hash.
//
// DEDUPE: a single episode can produce N raw chunks; without dedupe an episode
// with many chunks would get N-fold weight in the fused set. We dedupe to the
// best-ranked chunk per episodeId so one episode contributes one passage.
//
// DIM: the embedding dimension is read from the resolved D5 value
// (EMBEDDING_DIM, exported by @connectai/database, which equals the inference
// catalog `dimensions` and the schema `vector(1024)`). It is never re-hardcoded
// here. The vector is bound as a `::vector` cast parameter.

import { prisma, Prisma, EMBEDDING_DIM, type PrismaClient } from '@connectai/database';
import { embed } from '@connectai/inference';
import { isNonProdEnv } from '../../../lib/env-mode.js';
import { reciprocalRankFusion } from './rrf.js';

/**
 * The query-embedding function. Defaults to the real @connectai/inference embed()
 * chokepoint (which carries the budget gate, audit, dim assertion, and routes to
 * the configured provider). Injectable so a hermetic integration test can supply
 * a deterministic theme-keyed vector without standing up the inference
 * singleton's budget read against a throwaway DB. The production path NEVER
 * passes this; it uses embed() (so the no-SDK-import chokepoint rule holds).
 */
export type QueryEmbedder = (workspaceId: string, query: string) => Promise<number[]>;

export async function defaultQueryEmbedder(
  workspaceId: string,
  query: string,
): Promise<number[]> {
  const embedded = await embed({ workspaceId, texts: [query] });
  if (!embedded.ok) {
    throw new Error(
      `hybridSearch: query embedding failed (${embedded.error.code}): ${embedded.error.message}`,
    );
  }
  const v = embedded.data.vectors[0];
  if (!v) throw new Error('hybridSearch: embed() returned no vector for the query');
  return v;
}

/** The ingest source types (matches the `semantic_search` tool schema). */
export type RetrievalSourceType =
  | "GMAIL"
  | "CALENDAR"
  | "GOOGLE_CALENDAR"
  | "SLACK"
  | "GRANOLA"
  | "GITHUB"
  | "INTERCOM"
  | "QUICKBOOKS_ONLINE"
  | "JIRA"
  | "ZOOM"
  | "STRIPE"
  | "ATTIO"
  | "HUBSPOT";

export interface HybridSearchArgs {
  /** The owner's natural-language query (already validated non-empty upstream). */
  readonly query: string;
  /** Number of fused passages to return. */
  readonly topK?: number;
  /** Optional provider filter, applied to BOTH legs. */
  readonly sourceTypes?: readonly RetrievalSourceType[];
  /** Optional lower bound on Episode.occurredAt (ISO string), applied to BOTH legs. */
  readonly dateFrom?: string;
  /** Optional upper bound on Episode.occurredAt (ISO string), applied to BOTH legs. */
  readonly dateTo?: string;
}

/** A ranked passage returned by hybrid search. Governed raw text + breadcrumb. */
export interface RetrievedPassage {
  /** The Chunk id (the fusion key, surfaced so the router can map citations). */
  readonly chunkId: string;
  /** The durable governed `Chunk.rawText` passage (the recall substrate). */
  readonly text: string;
  /** Fused RRF score (higher is more relevant). */
  readonly score: number;
  /** The provider the underlying episode came from (e.g. "GMAIL"). */
  readonly sourceType: string;
  /** When the underlying episode occurred. */
  readonly occurredAt: Date;
  /** The breadcrumb { provider, externalId, permalink } for re-fetch / citation. */
  readonly citation: unknown;
  /** The owning episode id (the dedupe key: one passage per episode). */
  readonly episodeId: string;
  /**
   * The dense cosine SIMILARITY in [0,1] (1 - cosineDistance) from the dense leg,
   * or 0 for a lexical-only candidate (no dense match). Surfaced so the ACT-R
   * re-rank can blend memory activation against true semantic similarity rather
   * than the rank-based RRF score.
   */
  readonly sim: number;
}

// One row from either DB leg (the columns both legs select). `rawText` is the
// governed-raw substrate (the returned passage); episodeId is the dedupe key.
interface LegRow {
  chunkId: string;
  episodeId: string;
  rawText: string;
  breadcrumb: unknown;
  provider: string;
  occurredAt: Date;
}

interface DenseLegRow extends LegRow {
  distance: number;
}

// How many candidates to pull from each leg before fusing. A small multiple of
// topK gives RRF room to reward candidates that rank in both legs without
// scanning the whole table.
const PER_LEG_CANDIDATES = 50;

// Dense-leg cosine-DISTANCE floor (0 = identical direction, 1 = orthogonal, 2 = opposite). HNSW returns
// the k nearest regardless of how far they are, so without a floor an unrelated query still surfaces its
// nearest (irrelevant) chunk, defeating the router's ground-or-decline. The floor is TWO-TIER so it does
// not depend on a single absolute distance that an embedding model's cosine scale must happen to match
// (different models put genuinely-related pairs at different absolute distances; openai-3-small sits
// ~0.07-0.11 HIGHER than the dev mxbai model that the old single 0.6 ceiling was tuned on, which silently
// over-dropped relevant docs to ZERO on the prod embed path):
//   - CEILING (0.5): a TIGHT, high-precision cut. Every candidate within it is kept unconditionally.
//   - RESCUE (top-K within a looser RESCUE_DISTANCE): keep the nearest DENSE_RESCUE_TOPK candidates that
//     are still below the looser threshold, so a MODERATELY-related set is never starved to zero. An
//     off-topic query (everything beyond RESCUE_DISTANCE) still yields an EMPTY dense leg, so the
//     ground-or-decline contract holds at the orthogonal extreme. NOTE on the rescue band (0.5..0.75): the
//     deterministic faithfulness gate is NOT a relevance backstop here. It only checks that every cited id
//     EXISTS in the retrieved set (it cannot tell a rescued-but-loosely-related chunk from a relevant one),
//     so the precision arbiter on a rescued borderline passage is the COMPOSE model's grounding discipline
//     ("answer ONLY from the evidence"), which is probabilistic, not the gate. That is an accepted
//     precision/recall trade for model-agnostic recall (founder-approved: lower the ceiling, add a top-K
//     rescue); a learned rerank that scores relevance is the deferred follow-on that closes the gap.
// The retrieval-floor DEFAULTS. Kept as named exports for back-compat, and used as the defaults
// the runtime config falls back to.
export const DENSE_DISTANCE_CEILING = 0.5;
export const DENSE_RESCUE_DISTANCE = 0.75;
// S2 (D2 broad-first): raised 4 -> 8 so MORE borderline (CEILING..RESCUE_DISTANCE band) candidates
// survive the floor and compete for the top-topK slots. RESCUE_DISTANCE is unchanged, so a fully
// off-topic (orthogonal) query still yields an EMPTY dense leg (ground-or-decline holds); the wider
// rescue only admits more NEAR candidates, whose relevance is arbitrated by the compose model's
// "answer ONLY from evidence -> INSUFFICIENT_EVIDENCE" discipline, bounded by the evidence-byte budget.
export const DENSE_RESCUE_TOPK = 8;
// S2 (D2 broad-first): raised 8 -> 12 so more passages reach compose. Bounded downstream by the
// post-expand evidenceByteBudget (recall), so a wider topK cannot blow up compose input. Env-tunable.
export const DEFAULT_TOPK = 12;
// The default post-expand evidence-byte budget (S2): the maximum total UTF-8 bytes of passage text
// recall hands downstream to compose, per recall (per hop). Bounds the cost of the wider candidate
// set; the loop's MAX_STEPS cap bounds the accumulated total across hops. Env COBRAIN_EVIDENCE_BYTE_BUDGET.
export const DEFAULT_EVIDENCE_BYTE_BUDGET = 16000;

/**
 * The tunable retrieval knobs (S0.5). Lifted out of bare module constants so the recall floor and
 * fan-out can be calibrated WITHOUT a code edit + redeploy: read at call time from env, with a
 * test-only override seam (mirrors runtime-deps' __set*ForTests). The per-workspace override is a
 * documented follow-on (the signature already accepts a workspaceId so callers do not change when it
 * lands); for now every workspace reads the same env/default config.
 */
export interface RetrievalConfig {
  readonly denseCeiling: number;
  readonly denseRescueDistance: number;
  readonly denseRescueTopK: number;
  readonly topK: number;
  /**
   * S2: the maximum total UTF-8 bytes of passage TEXT recall hands downstream to compose (per recall /
   * per hop). Bounds the cost of the wider candidate set (rescueTopK/topK). A non-positive value
   * disables the budget. The loop's MAX_STEPS cap bounds the accumulated total across hops; a single
   * global accumulated budget is a documented follow-on.
   */
  readonly evidenceByteBudget: number;
}

let _retrievalConfigOverride: Partial<RetrievalConfig> | null = null;

function envNum(key: string): number | undefined {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * The live retrieval config. Precedence per knob: test override, else env (read at CALL time), else
 * default. `??` (not `||`) so a legitimate 0 from env/override is honored. The `_workspaceId` is
 * accepted now so the per-workspace override follow-on does not change any caller; today it is
 * provider-uniform (every workspace reads the same env/default config).
 */
export function getRetrievalConfig(_workspaceId?: string): RetrievalConfig {
  const o = _retrievalConfigOverride ?? {};
  return {
    denseCeiling: o.denseCeiling ?? envNum("COBRAIN_DENSE_CEILING") ?? DENSE_DISTANCE_CEILING,
    denseRescueDistance:
      o.denseRescueDistance ?? envNum("COBRAIN_DENSE_RESCUE_DISTANCE") ?? DENSE_RESCUE_DISTANCE,
    denseRescueTopK: o.denseRescueTopK ?? envNum("COBRAIN_DENSE_RESCUE_TOPK") ?? DENSE_RESCUE_TOPK,
    topK: o.topK ?? envNum("COBRAIN_RETRIEVAL_TOPK") ?? DEFAULT_TOPK,
    evidenceByteBudget:
      o.evidenceByteBudget ?? envNum("COBRAIN_EVIDENCE_BYTE_BUDGET") ?? DEFAULT_EVIDENCE_BYTE_BUDGET,
  };
}

/**
 * S2 post-expand evidence-byte budget (PURE). Bounds the total UTF-8 bytes of passage `.text` handed
 * to compose: keeps passages in rank order, accumulating byte length, until the budget is reached;
 * drops the lowest-ranked WHOLE passages that do not fit. A single LEADING passage whose text alone
 * exceeds the budget is truncated byte-safely (so a non-empty input never yields zero passages). A
 * non-positive budget disables the cap (returns the input unchanged). Order and every kept passage's
 * non-text fields are preserved.
 */
export function enforceEvidenceByteBudget<T extends { text: string }>(
  rows: readonly T[],
  budgetBytes: number,
): T[] {
  if (budgetBytes <= 0) return [...rows];
  const kept: T[] = [];
  let used = 0;
  for (const r of rows) {
    const size = Buffer.byteLength(r.text, "utf8");
    if (used + size <= budgetBytes) {
      kept.push(r);
      used += size;
      continue;
    }
    // This row does not fit. If nothing has been kept yet, keep it TRUNCATED so a non-empty input never
    // yields zero passages; otherwise stop (drop it and every lower-ranked row after it).
    if (kept.length === 0) {
      kept.push({ ...r, text: truncateToBytes(r.text, budgetBytes) });
    }
    break;
  }
  return kept;
}

/** Truncate a string so its UTF-8 byte length is <= maxBytes, never splitting a codepoint. */
function truncateToBytes(s: string, maxBytes: number): string {
  if (Buffer.byteLength(s, "utf8") <= maxBytes) return s;
  // Array spread iterates by codepoint, so a prefix slice never splits a multi-byte char. Binary-search
  // the largest codepoint-prefix whose UTF-8 byte length still fits (each codepoint is >= 1 byte, so at
  // most maxBytes codepoints can fit).
  const cps = [...s];
  let lo = 0;
  let hi = Math.min(cps.length, maxBytes);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(cps.slice(0, mid).join(""), "utf8") <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return cps.slice(0, lo).join("");
}

/** Test-only: pin retrieval knobs for a deterministic calibration test. Pass null to restore. */
export function __setRetrievalConfigForTests(cfg: Partial<RetrievalConfig> | null): void {
  if (!isNonProdEnv()) {
    throw new Error("__setRetrievalConfigForTests must not be called in production");
  }
  _retrievalConfigOverride = cfg;
}

/**
 * The two-tier dense relevance floor, extracted as a PURE function so its precision/recall boundary is
 * hermetically testable (the call site in hybridSearch applies it to the DB rows). `rowsByDistanceAsc` MUST
 * be ordered by distance ascending (the dense query is ORDER BY distance, nearest first), so the rescue
 * tier's `i < DENSE_RESCUE_TOPK` is a NEAREST-rank within the within-RESCUE_DISTANCE prefix. A row is kept
 * iff: it is within the tight CEILING (kept UNCONDITIONALLY), OR it is among the nearest DENSE_RESCUE_TOPK
 * rows that are within the looser RESCUE_DISTANCE. Because ceiling rows are also the nearest, they OCCUPY
 * those rescue ranks: in the common prod-embed case where nothing is within the ceiling this keeps exactly
 * the nearest DENSE_RESCUE_TOPK; when the ceiling already holds N rows, all N are kept and they fill the
 * rescue ranks (so fewer pure-rescue rows are admitted). Everything beyond RESCUE_DISTANCE is dropped, so a
 * fully off-topic query (all distances > RESCUE_DISTANCE) yields an EMPTY result and the dense leg grounds
 * nothing (ground-or-decline).
 */
export function applyDenseRelevanceFloor<T extends { distance: number }>(
  rowsByDistanceAsc: readonly T[],
  cfg: RetrievalConfig = getRetrievalConfig(),
): T[] {
  const withinRescue = rowsByDistanceAsc.filter((r) => Number(r.distance) <= cfg.denseRescueDistance);
  return withinRescue.filter(
    (r, i) => Number(r.distance) <= cfg.denseCeiling || i < cfg.denseRescueTopK,
  );
}

function normalizeSourceType(sourceType: RetrievalSourceType): string {
  return sourceType === "CALENDAR" ? "GOOGLE_CALENDAR" : sourceType;
}

/**
 * Build the shared filter predicates that apply identically to BOTH legs:
 * the mandatory workspace scope, plus the optional provider / date-window
 * filters. Returns an array of `Prisma.Sql` fragments AND'd into each leg's
 * WHERE clause. Every value is a bound parameter (no string concatenation).
 */
// Exported only for source-filter-predicate.unit.test.ts (a DB-free pin on the source-type filter);
// not a public API. The end-to-end behavior is also covered live by scripts/dev/prove-qur-s0.ts.
export function sharedPredicates(workspaceId: string, args: HybridSearchArgs): Prisma.Sql[] {
  const preds: Prisma.Sql[] = [
    // LOAD-BEARING tenancy line: the raw query is NOT covered by the $extends
    // backstop, so the workspace scope is enforced here, bound as a parameter.
    Prisma.sql`"Embedding"."workspaceId" = ${workspaceId}`,
  ];

  if (args.sourceTypes && args.sourceTypes.length > 0) {
    // Normalize provider aliases (e.g. CALENDAR -> GOOGLE_CALENDAR) and filter on the
    // canonical set ONLY. A prior second predicate over the raw, un-normalized aliases
    // AND'd with this one to the empty set whenever normalization changed a value, which
    // deterministically zeroed out every source-scoped query (e.g. calendar "meetings").
    const sourceTypes = [...new Set(args.sourceTypes.map(normalizeSourceType))];
    preds.push(
      Prisma.sql`"Episode"."provider" IN (${Prisma.join(sourceTypes)})`,
    );
  }
  if (args.dateFrom) {
    preds.push(Prisma.sql`"Episode"."occurredAt" >= ${new Date(args.dateFrom)}`);
  }
  if (args.dateTo) {
    preds.push(Prisma.sql`"Episode"."occurredAt" <= ${new Date(args.dateTo)}`);
  }
  return preds;
}

/** Serialize a JS number[] into the pgvector text literal `[v1,v2,...]`. */
function toVectorLiteral(vector: readonly number[]): string {
  if (vector.length !== EMBEDDING_DIM) {
    throw new Error(
      `hybridSearch: query embedding has ${vector.length} dims but the pinned dim is ${EMBEDDING_DIM}`,
    );
  }
  return `[${vector.join(',')}]`;
}

/**
 * Workspace-scoped hybrid search: dense (HNSW cosine) + lexical (FTS ts_rank),
 * both over governed RAW (embeddingSource='raw' / Chunk.rawText), fused with RRF.
 * `workspaceId` is NON-optional and enforced inside BOTH legs (each hand-scopes it
 * in raw SQL). Returns ranked raw-text passages with breadcrumbs, deduped to one
 * passage per episode.
 *
 * The `client` arg lets integration tests pass a throwaway-bound PrismaClient;
 * it defaults to the process-wide scoped singleton.
 */
/**
 * Per-stage candidate counts for hybridSearch (S0.5 observability). Lets a caller distinguish "no
 * data matched the predicates" (denseCandidates === 0 && lexicalCandidates === 0) from "data existed
 * but a narrowing stage cut it" (e.g. denseCandidates > 0 but denseAfterFloor === 0 = the dense floor
 * was too tight; or zero candidates WITH hadSourceOrDateFilter = the provider/date filter, not absence
 * of data). Today the router collapses every silent-narrowing cause into one decline; this is the
 * instrument that tells them apart.
 *
 * NOTE on `passages`: this is the count hybridSearch RETURNS (post-fuse, post-per-episode-dedupe,
 * capped at the topK passed in). It is NOT the caller's final answer count: recall over-fetches
 * (topK*3) then ACT-R-slices + parent-expands + spreading-supplements, so recall returns fewer.
 *
 * The counts cannot, by themselves, separate a CORRECT decline from a wrong one: the dense ANN always
 * returns its k nearest neighbors, so denseCandidates > 0 with passages === 0 is the NORMAL off-topic
 * decline (the floor correctly cut far neighbors), not necessarily a wrongly-filtered relevant result.
 * The trace is therefore an on-demand INSPECTION instrument (a caller/operator reads a specific query's
 * funnel to see WHERE it narrowed), not an automatic alarm. Supply onTrace to capture it; set
 * COBRAIN_TRACE_RETRIEVAL to firehose every recall trace at debug for floor calibration.
 */
export interface NarrowingTrace {
  readonly denseCandidates: number;
  readonly denseAfterFloor: number;
  readonly lexicalCandidates: number;
  readonly fused: number;
  readonly passages: number;
  readonly hadSourceOrDateFilter: boolean;
}

export async function hybridSearch(
  workspaceId: string,
  args: HybridSearchArgs,
  client: PrismaClient = prisma,
  embedder: QueryEmbedder = defaultQueryEmbedder,
  precomputedQueryVector?: readonly number[],
  onTrace?: (trace: NarrowingTrace) => void,
): Promise<RetrievedPassage[]> {
  const cfg = getRetrievalConfig(workspaceId);
  const topK = args.topK ?? cfg.topK;
  const shared = sharedPredicates(workspaceId, args);
  const whereShared = Prisma.join(shared, ' AND ');

  // ---- DENSE leg: embed the query through the chokepoint, then HNSW cosine.
  // The embedding must complete before the dense SQL (it supplies the query vector),
  // but the LEXICAL leg only needs the query string, so the two $queryRaw legs are
  // INDEPENDENT and run concurrently (Promise.all) to halve retrieval-leg latency.
  // `precomputedQueryVector` lets recall() embed the query ONCE and reuse it for both the dense leg
  // and the S8 parent-expansion distance query, avoiding a duplicate embedding round-trip.
  const queryVector = precomputedQueryVector ?? (await embedder(workspaceId, args.query));
  const vectorLiteral = toVectorLiteral(queryVector);

  // GOVERNED-RAW: filter to embeddingSource='raw' so the dense leg runs over the
  // raw substrate only (a 'derived' embedding is excluded; it is not a retrieval
  // source). The passage is Chunk.rawText.
  const densePromise = client.$queryRaw<DenseLegRow[]>(Prisma.sql`
    SELECT
      "Chunk"."id"          AS "chunkId",
      "Chunk"."episodeId"   AS "episodeId",
      "Chunk"."rawText"     AS "rawText",
      "Chunk"."breadcrumb"  AS "breadcrumb",
      "Episode"."provider"  AS "provider",
      "Episode"."occurredAt" AS "occurredAt",
      ("Embedding"."vector" <=> ${vectorLiteral}::vector) AS "distance"
    FROM "Embedding"
    JOIN "Chunk"   ON "Chunk"."id" = "Embedding"."chunkId"
    JOIN "Episode" ON "Episode"."id" = "Chunk"."episodeId"
    WHERE ${whereShared}
      AND "Embedding"."embeddingSource" = 'raw'
    ORDER BY "Embedding"."vector" <=> ${vectorLiteral}::vector
    LIMIT ${PER_LEG_CANDIDATES}
  `);

  // ---- LEXICAL leg: ts_rank over the raw-text FTS index, same shared predicates.
  // The to_tsvector expression is BYTE-EXACT to the S1 GIN index
  // (`Chunk_rawText_fts_idx`): `to_tsvector('english', coalesce("rawText", ''))`.
  // Any drift (a different language config, a missing coalesce) makes the planner
  // seq-scan instead of using the index, which still passes a naive proof. The
  // raw-embedding join keeps the leg raw-only and consistent with the dense leg.
  const lexicalPromise = client.$queryRaw<LegRow[]>(Prisma.sql`
    SELECT
      "Chunk"."id"          AS "chunkId",
      "Chunk"."episodeId"   AS "episodeId",
      "Chunk"."rawText"     AS "rawText",
      "Chunk"."breadcrumb"  AS "breadcrumb",
      "Episode"."provider"  AS "provider",
      "Episode"."occurredAt" AS "occurredAt"
    FROM "Chunk"
    JOIN "Embedding" ON "Embedding"."chunkId" = "Chunk"."id"
    JOIN "Episode"   ON "Episode"."id" = "Chunk"."episodeId"
    WHERE ${whereShared}
      AND "Embedding"."embeddingSource" = 'raw'
      AND to_tsvector('english', coalesce("Chunk"."rawText", '')) @@ plainto_tsquery('english', ${args.query})
    ORDER BY ts_rank(to_tsvector('english', coalesce("Chunk"."rawText", '')), plainto_tsquery('english', ${args.query})) DESC
    LIMIT ${PER_LEG_CANDIDATES}
  `);

  // Run the two independent legs concurrently.
  const [denseRowsRaw, lexicalRows] = await Promise.all([densePromise, lexicalPromise]);

  // Apply the two-tier relevance floor (denseRowsRaw is ORDER BY distance, nearest first). See
  // applyDenseRelevanceFloor: keep every candidate within the tight CEILING, PLUS the nearest
  // DENSE_RESCUE_TOPK within the looser RESCUE_DISTANCE; beyond RESCUE_DISTANCE everything is dropped so an
  // off-topic query still yields an empty dense leg. Robust across embedding models without per-model tuning.
  const denseRows: LegRow[] = applyDenseRelevanceFloor(denseRowsRaw, cfg);

  // ---- FUSE with RRF (rank-based; no score normalization across the legs).
  const denseRanked = denseRows.map((r) => r.chunkId);
  const lexicalRanked = lexicalRows.map((r) => r.chunkId);
  const fused = reciprocalRankFusion([denseRanked, lexicalRanked], { topK: PER_LEG_CANDIDATES });

  // Build a lookup of the row data (either leg may carry a given chunk).
  const byId = new Map<string, LegRow>();
  for (const r of denseRows) if (!byId.has(r.chunkId)) byId.set(r.chunkId, r);
  for (const r of lexicalRows) if (!byId.has(r.chunkId)) byId.set(r.chunkId, r);

  // Per-chunk cosine SIMILARITY (1 - distance) from the dense leg, for ACT-R.
  const simById = new Map<string, number>();
  for (const r of denseRowsRaw) {
    simById.set(r.chunkId, Math.max(0, 1 - Number(r.distance)));
  }

  // DEDUPE by episodeId: one episode's N raw chunks would otherwise get N-fold
  // weight in the result. Keep only the BEST-ranked (first-seen, since `fused` is
  // already RRF-sorted) chunk per episode, then truncate to topK.
  const passages: RetrievedPassage[] = [];
  const seenEpisodes = new Set<string>();
  for (const cand of fused) {
    const row = byId.get(cand.id);
    if (!row) continue;
    if (seenEpisodes.has(row.episodeId)) continue;
    seenEpisodes.add(row.episodeId);
    passages.push({
      chunkId: row.chunkId,
      text: row.rawText,
      score: cand.score,
      sourceType: row.provider,
      occurredAt: row.occurredAt,
      citation: row.breadcrumb,
      episodeId: row.episodeId,
      sim: simById.get(row.chunkId) ?? 0,
    });
    if (passages.length >= topK) break;
  }

  if (onTrace) {
    onTrace({
      denseCandidates: denseRowsRaw.length,
      denseAfterFloor: denseRows.length,
      lexicalCandidates: lexicalRows.length,
      fused: fused.length,
      passages: passages.length,
      hadSourceOrDateFilter: Boolean(
        (args.sourceTypes && args.sourceTypes.length > 0) || args.dateFrom || args.dateTo,
      ),
    });
  }
  return passages;
}

/**
 * The LEXICAL-only leg, exposed for the router's "semantic beats keyword" proof
 * (the acceptance asserts a query whose answer shares NO keyword with a chunk
 * returns EMPTY from the lexical leg alone while the dense leg finds it). Same
 * workspace scope + filters as `hybridSearch`'s lexical leg.
 */
export async function lexicalOnlySearch(
  workspaceId: string,
  args: HybridSearchArgs,
  client: PrismaClient = prisma,
): Promise<RetrievedPassage[]> {
  // Track the config default (S2 raised it to DEFAULT_TOPK), not a hardcoded literal, so this
  // proof-only helper stays consistent with the live topK.
  const topK = args.topK ?? getRetrievalConfig(workspaceId).topK;
  const shared = sharedPredicates(workspaceId, args);
  const whereShared = Prisma.join(shared, ' AND ');
  const rows = await client.$queryRaw<LegRow[]>(Prisma.sql`
    SELECT
      "Chunk"."id"          AS "chunkId",
      "Chunk"."episodeId"   AS "episodeId",
      "Chunk"."rawText"     AS "rawText",
      "Chunk"."breadcrumb"  AS "breadcrumb",
      "Episode"."provider"  AS "provider",
      "Episode"."occurredAt" AS "occurredAt"
    FROM "Chunk"
    JOIN "Embedding" ON "Embedding"."chunkId" = "Chunk"."id"
    JOIN "Episode"   ON "Episode"."id" = "Chunk"."episodeId"
    WHERE ${whereShared}
      AND "Embedding"."embeddingSource" = 'raw'
      AND to_tsvector('english', coalesce("Chunk"."rawText", '')) @@ plainto_tsquery('english', ${args.query})
    ORDER BY ts_rank(to_tsvector('english', coalesce("Chunk"."rawText", '')), plainto_tsquery('english', ${args.query})) DESC
    LIMIT ${topK}
  `);
  return rows.map((r) => ({
    chunkId: r.chunkId,
    text: r.rawText,
    score: 0,
    sourceType: r.provider,
    occurredAt: r.occurredAt,
    citation: r.breadcrumb,
    episodeId: r.episodeId,
    sim: 0,
  }));
}

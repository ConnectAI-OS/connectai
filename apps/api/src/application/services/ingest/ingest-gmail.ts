// Gmail ingest: read -> derive facts -> BrainFacts (gmail-live).
//
// The missing read->brain pipeline. For each LakeRecord the live GmailConnector
// returns (a DERIVED thread summary + a {provider, externalId, permalink}
// breadcrumb, with raw bodies already dropped at the read boundary), this calls
// the F3 inference chokepoint (dispatchLLMCall, Ollama in local dev) to extract
// 0..3 ATOMIC, durable facts as DERIVED statements, then writes each as a
// BrainFact (and a per-thread Episode) for the workspace.
//
// PRIVACY (.claude/rules/database.md section 2): the ONLY input to the
// extractor is the connector's already-derived `record.derived` summary. Raw
// bodies / subjects / sender names / email addresses NEVER reach this module
// (they were synthesize-and-discarded inside GmailConnector.read). The system
// prompt additionally forbids the model from echoing any name/address/subject/
// raw quote, so the persisted statements stay derived-only. Each BrainFact /
// Episode carries the thread breadcrumb so an agent can re-fetch the live
// original (we never store it).
//
// TESTABILITY: the core (ingestGmailRecords) is injected with a `read` source, a
// `dispatch` inference fn, and a `persistFact` / `persistEpisode` sink, so the
// fact-extraction is unit-testable with a MOCKED connector + MOCKED inference
// returning a canned fact, no DB and no network. The DB-bound wiring
// (ingestGmailForAccount) composes the live connector + prisma around it.

import { z } from "zod";
import { ok, type AppResult } from "@connectai/result";
import type { LakeRecord, ParticipantRef } from "@connectai/connectors-core";
import { synthesizeChunks, windowRawChunks, type ChunkToPersist } from "./chunk-synthesize.js";
import { embedRawFitting } from "./embed-fit.js";
import { resolveEntities, type EntityToPersist } from "./entity-resolve.js";
import { synthesizeSummary, type SummaryToPersist } from "./summary-synthesize.js";
import { extractProcedures, type ProcedureToPersist } from "./procedural-synthesize.js";
import { extractPreferences } from "./preference-synthesize.js";

/** The inference dispatch surface this module depends on (a subset of dispatchLLMCall). */
export type IngestDispatch = (input: {
  workspaceId: string;
  system: string;
  messages: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
  kind: "synthesis" | "query";
  maxTokens: number;
}) => Promise<AppResult<{ finalText: string }>>;

/** The embedding surface this module depends on (a subset of @connectai/inference embed()). */
export type IngestEmbed = (input: {
  workspaceId: string;
  texts: readonly string[];
}) => Promise<AppResult<{ vectors: number[][]; model: string; dimensions: number }>>;

/**
 * GOVERNED-RAW embedding surface (a subset of @connectai/inference embedRaw()). Same shape as
 * IngestEmbed, but the implementation skips the email tripwire for raw chunk text (database rules
 * section 2). Injected separately so the raw path is explicit at the call site; when omitted,
 * ingestGmailBrain falls back to the derived-only path (no raw chunks persisted).
 */
export type IngestEmbedRaw = IngestEmbed;

/** An extracted atomic fact (DERIVED statement + a brain fact kind + confidence). */
export interface ExtractedFact {
  readonly statement: string;
  readonly kind:
    | "VOICE"
    | "POLICY"
    | "PREFERENCE"
    | "DECISION"
    | "PATTERN"
    | "CONTEXT";
  readonly confidence: number;
}

/** A fact ready to persist: the extracted fact + its source thread breadcrumb + a stable key. */
export interface FactToPersist extends ExtractedFact {
  /** Stable dedupe key derived from the thread + a hash of the statement. */
  readonly factKey: string;
  readonly breadcrumb: LakeRecord["breadcrumb"];
  readonly occurredAt: Date | null;
  /**
   * Owner-approval status (ED-10). The general extractor leaves it to
   * statusForExtractedFact (PROPOSED for an inferred PREFERENCE/POLICY, otherwise
   * the sink's APPROVED default). The preference miner sets PROPOSED explicitly, and
   * commit-learning sets APPROVED for an owner-edit-derived preference. PROPOSED is
   * surfaced for approval but never auto-trusted (query_facts reads APPROVED only).
   */
  readonly status?: "PROPOSED" | "APPROVED" | "REJECTED";
}

/**
 * The inferred fact kinds the general extractor must NEVER auto-trust (ED-10/SR-5).
 * An extractor-inferred PREFERENCE or POLICY is a MINED belief, not an owner-confirmed
 * one, so it is born PROPOSED, exactly like the dedicated preference miner: it is
 * surfaced for approval and stays out of the APPROVED-only read paths (query_facts,
 * reply-draft preference reads, lookup_policy authority) until an owner approves it.
 * The other kinds (VOICE / DECISION / PATTERN / CONTEXT) are factual observations the
 * loop does not act on as owner policy, so they keep the sink's APPROVED default.
 */
const MINED_FACT_KINDS = new Set<ExtractedFact["kind"]>(["PREFERENCE", "POLICY"]);

/**
 * Resolve the owner-approval status for a fact about to be persisted. An explicit
 * caller status always wins (the preference miner's PROPOSED, commit-learning's
 * APPROVED). Otherwise an inferred PREFERENCE/POLICY is demoted to PROPOSED so it is
 * never silently auto-trusted; every other kind returns undefined so the sink applies
 * its APPROVED default (behavior unchanged for factual kinds). The deference invariant
 * (a PROPOSED write never clobbers an open APPROVED interval of the same factKey) is
 * enforced downstream in supersedeFact, so demoting here can never demote a confirmed
 * fact: it only governs the status a NEW interval is born with.
 */
export function statusForExtractedFact(
  kind: ExtractedFact["kind"],
  explicitStatus?: FactToPersist["status"],
): FactToPersist["status"] | undefined {
  if (explicitStatus) return explicitStatus;
  return MINED_FACT_KINDS.has(kind) ? "PROPOSED" : undefined;
}

/** An episode (thread unit) to persist for a read record. */
export interface EpisodeToPersist {
  readonly externalId: string;
  readonly provider: string;
  /**
   * The connector read `kind` for the source record (e.g. "email.thread" /
   * "calendar.event"). The sink maps it to the durable Episode.kind enum
   * (EMAIL_THREAD / CALENDAR_EVENT). Optional + additive: when omitted the sink
   * defaults to EMAIL_THREAD (the pre-M6 behavior), so existing callers are
   * unchanged. This is what makes ONE pipeline serve two sources.
   */
  readonly recordKind?: string;
  readonly breadcrumb: LakeRecord["breadcrumb"];
  readonly occurredAt: Date | null;
  readonly participantsHash?: string;
  // DERIVED thread metadata (M4): the most-recent-message direction + the message count, carried
  // from the LakeRecord so persistEpisode can store them durably for the proffered-insight detectors.
  // No raw subject / body / name (the connector already dropped raw). Both optional + additive.
  readonly lastMessageDirection?: "INBOUND" | "OUTBOUND";
  readonly messageCount?: number;
  // Per-person activity-graph edges (Task 4): opaque role-tagged handles for this episode unit. The
  // sink persists each as an EpisodeParticipant row (delete-then-insert per episode, so a re-sync does
  // not duplicate). Opaque handles + role + isOwnerSide only (database rules section 2), never a
  // name/address. Optional + additive: when omitted the sink writes no participant rows.
  readonly participants?: ParticipantRef[];
}

export interface IngestSummary {
  readonly threadsRead: number;
  readonly factsExtracted: number;
  readonly factsWritten: number;
  readonly episodesWritten: number;
}

// The extractor MUST return ONLY derived statements: never a name, address,
// subject line, or a raw quote. The connector already dropped raw bodies; this
// is the second guard (the model only sees a derived summary anyway).
export const INGEST_SYSTEM_PROMPT =
  "You extract durable company facts from a DERIVED email-thread summary. " +
  "Return ONLY a JSON array (no prose, no code fences) of 0 to 3 objects, each " +
  '{ "statement": string, "kind": one of ' +
  '["VOICE","POLICY","PREFERENCE","DECISION","PATTERN","CONTEXT"], ' +
  '"confidence": number between 0 and 1 }. ' +
  "Each statement must be ATOMIC (one fact), durable (a commitment, date, " +
  "decision, amount, policy, or preference worth remembering), and DERIVED: " +
  "NEVER copy a raw body, subject line, person's name, email address, or verbatim " +
  "quote. If the summary contains nothing durable, return []. Output JUST the JSON array.";

function buildUserMessage(derived: string): string {
  return `Thread summary:\n${derived}\n\nExtract durable facts as a JSON array:`;
}

const ExtractedFactSchema = z.object({
  statement: z.string().min(1),
  kind: z.enum([
    "VOICE",
    "POLICY",
    "PREFERENCE",
    "DECISION",
    "PATTERN",
    "CONTEXT",
  ]),
  confidence: z.number().min(0).max(1),
});

const ExtractedFactArraySchema = z.array(ExtractedFactSchema).max(3);

/**
 * Parse the model's fact-extraction output. Tolerant of a leading/trailing code
 * fence or surrounding prose: extracts the first top-level JSON array substring,
 * then zod-validates. Returns [] (not an error) when the model produced no
 * durable facts or unparseable junk, so one noisy thread does not abort ingest.
 */
export function parseExtractedFacts(finalText: string): ExtractedFact[] {
  const text = finalText.trim();
  // Find the first '[' .. matching ']' span (cheap: first '[' to last ']').
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const validated = ExtractedFactArraySchema.safeParse(parsed);
  if (!validated.success) return [];
  return validated.data;
}

/**
 * Stable, deterministic fact key so re-running ingest is idempotent-ish: keyed
 * on the source thread id plus a short hash of the (lowercased, trimmed)
 * statement. Two runs that extract the same statement for the same thread
 * collide on this key (the persist sink upserts on it).
 */
export function deriveFactKey(
  externalId: string,
  statement: string,
  connectorId = "gmail",
): string {
  const normalized = statement.trim().toLowerCase();
  // Tiny FNV-1a hash; collisions across distinct statements are vanishingly
  // unlikely at MVP volume and a collision merely de-dupes, never corrupts.
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const suffix = (hash >>> 0).toString(36);
  // The connectorId namespaces the key so a Gmail thread and a Calendar event can
  // never collide on the same externalId across sources (one ingest pipeline, two
  // sources). Defaults to "gmail" so existing keys / tests are unchanged.
  return `${connectorId}:${externalId}:${suffix}`;
}

/**
 * Core ingest: drain the `read` source, extract facts per record via `dispatch`,
 * and hand each fact + episode to the `persist*` sinks. Pure of DB/network: all
 * effects are injected. Returns a summary count.
 *
 * A per-record inference failure is logged via `onWarn` and skipped (ingest of
 * the remaining threads continues); a read failure is terminal.
 */
export async function ingestGmailRecords(args: {
  workspaceId: string;
  read: () => Promise<AppResult<LakeRecord[]>>;
  dispatch: IngestDispatch;
  persistEpisode: (episode: EpisodeToPersist) => Promise<void>;
  persistFact: (fact: FactToPersist) => Promise<{ written: boolean }>;
  onWarn?: (message: string) => void;
}): Promise<AppResult<IngestSummary>> {
  const onWarn = args.onWarn ?? (() => {});

  const read = await args.read();
  if (!read.ok) return read;

  let factsExtracted = 0;
  let factsWritten = 0;
  let episodesWritten = 0;

  for (const record of read.data) {
    // Persist the episode (thread unit) first so facts can reference its breadcrumb.
    await args.persistEpisode({
      externalId: record.breadcrumb.externalId,
      provider: record.breadcrumb.provider,
      breadcrumb: record.breadcrumb,
      occurredAt: record.occurredAt,
      ...(record.participantsHash
        ? { participantsHash: record.participantsHash }
        : {}),
      ...(record.lastMessageDirection
        ? { lastMessageDirection: record.lastMessageDirection }
        : {}),
      ...(record.messageCount !== undefined
        ? { messageCount: record.messageCount }
        : {}),
    });
    episodesWritten++;

    const llm = await args.dispatch({
      workspaceId: args.workspaceId,
      system: INGEST_SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildUserMessage(record.derived) }],
      kind: "synthesis",
      maxTokens: 768,
    });
    if (!llm.ok) {
      onWarn(
        `fact extraction failed for thread ${record.breadcrumb.externalId}: ${llm.error.code}: ${llm.error.message}`,
      );
      continue;
    }

    const facts = parseExtractedFacts(llm.data.finalText);
    factsExtracted += facts.length;

    for (const fact of facts) {
      const result = await args.persistFact({
        ...fact,
        factKey: deriveFactKey(record.breadcrumb.externalId, fact.statement),
        breadcrumb: record.breadcrumb,
        occurredAt: record.occurredAt,
        // ED-10/SR-5: an inferred PREFERENCE/POLICY is born PROPOSED, never
        // auto-trusted. Other kinds keep the APPROVED default (status undefined).
        status: statusForExtractedFact(fact.kind),
      });
      if (result.written) factsWritten++;
    }
  }

  return ok({
    threadsRead: read.data.length,
    factsExtracted,
    factsWritten,
    episodesWritten,
  });
}

/** Guard: an extractor result with no usable statement is rejected before persist. */
export function isPersistableStatement(statement: string): boolean {
  return statement.trim().length > 0;
}

// ===========================================================================
// M1: the FULL derive pipeline. ingestGmailRecords above is the flat-fact spike
// floor (kept for its unit tests + the simple path). ingestGmailBrain below is
// the generalized derive step: per record it produces the full derived brain
// (Chunk + Embedding + bi-temporal BrainFact + DerivedEntity/EntityEdge +
// Summary), all derived, all breadcrumbed, with EpisodeRaw written-then-dropped.
//
// All effects are INJECTED (the testability win): the read source, the dispatch
// + embed inference fns, and per-stage persist sinks. The caller (the dev script
// / the integration test) wires the DB + runWithWorkspace + the EpisodeRaw buffer.
// ===========================================================================

/** A chunk + its embedding vector, ready to persist together. */
export interface ChunkWithEmbedding extends ChunkToPersist {
  readonly breadcrumb: LakeRecord["breadcrumb"];
  /**
   * PARENT RETRIEVAL (S7): 0-based order of this chunk within its parent Episode's reconstructed
   * raw (from the shared windower's RawChunkRef.seq on the raw path, or the chunk-loop ordinal on
   * the legacy derived path). Persisted to Chunk.seq so recall can reassemble the parent in order.
   */
  readonly seq: number;
  /**
   * GOVERNED-RAW (database rules section 2, allowed durable: chunked raw provider
   * content). The raw chunk text persisted to Chunk.rawText (the retrieval
   * substrate). Optional + additive: a derived-only ingest (a connector that has
   * not adopted governed-raw, or a fixture with no rawChunks) omits it and the
   * Chunk.rawText stays null. When present, the embedding below is computed over
   * THIS raw text (embedRaw), not the derived summary.
   */
  readonly rawText?: string;
  /**
   * The embedding vector. Under governed-raw it is over `rawText` when present
   * (the substrate), else over `derivedText` (the legacy derived-only path).
   * dimensions equals the catalog dim.
   */
  readonly vector: number[];
  readonly embeddingModel: string;
}

/** Per-record derive sinks. Each runs inside runWithWorkspace at the call site. */
export interface BrainPersistSinks {
  /** Persist the episode (thread unit) first; returns its durable id for FK linkage. */
  persistEpisode: (episode: EpisodeToPersist) => Promise<{ episodeId: string }>;
  /** Wrap the per-episode derive in the EpisodeRaw synthesize-and-discard buffer. */
  withRawBuffer: <T>(
    args: { episodeId: string; objectRef: string },
    fn: () => Promise<T>,
  ) => Promise<T>;
  /**
   * Delete the prior derived Chunk (and the cascaded Embedding) rows for an
   * episode before re-deriving, so a re-ingest replaces chunks cleanly instead of
   * accumulating duplicate Chunk+Embedding rows (each persistChunk mints a fresh
   * chunkId, so insertEmbedding's ON CONFLICT(chunkId) would never fire on a
   * re-run). Called ONCE per episode before the chunk loop.
   */
  clearEpisodeChunks: (args: { episodeId: string }) => Promise<void>;
  /** Persist a derived chunk + its embedding vector. Returns the chunk id. */
  persistChunk: (chunk: ChunkWithEmbedding & { episodeId: string }) => Promise<{ chunkId: string }>;
  /** Persist (append-and-supersede) a resolved entity + its co-occurrence edge. */
  persistEntity: (entity: EntityToPersist & { episodeId: string }) => Promise<void>;
  /** Persist a fact via bi-temporal interval-splitting supersession. Returns whether a row was written. */
  persistFact: (
    fact: FactToPersist & { episodeId: string; validFrom: Date },
  ) => Promise<{ written: boolean }>;
  /** Persist the per-episode summary (granularity EPISODE). */
  persistSummary: (summary: SummaryToPersist & { episodeId: string }) => Promise<void>;
  /**
   * Persist (append-and-supersede, AC-7-deference-aware) a DERIVED policy/
   * procedure draft (status PROPOSED, SR-5). Returns whether a row was written
   * (false on a defer no-op against an owner-confirmed version). Optional so the
   * pre-M10 flat-fact path + older callers that build sinks without it still type.
   */
  persistProcedural?: (
    procedure: ProcedureToPersist,
  ) => Promise<{ written: boolean }>;
}

export interface BrainIngestSummary {
  readonly threadsRead: number;
  readonly episodesWritten: number;
  readonly chunksWritten: number;
  readonly embeddingsWritten: number;
  readonly entitiesWritten: number;
  readonly factsExtracted: number;
  readonly factsWritten: number;
  readonly summariesWritten: number;
  /** Policy/procedure drafts (PROPOSED) written by the M10 procedural extractor. */
  readonly proceduresWritten: number;
  /**
   * Proposed PREFERENCE facts (status PROPOSED) mined from comms by the T6/ED-10
   * preference miner. Counted separately from factsWritten (the general extractor)
   * so the two paths stay distinguishable.
   */
  readonly proposedPreferencesWritten: number;
  /** Records whose derive stage threw and were skipped (logged via onWarn, no-PII). */
  readonly recordsSkipped: number;
  /**
   * GOVERNED-RAW (S9 embed-fit): raw chunks whose embed INPUT was truncated to fit the model context
   * window (the FULL rawText is still stored; only the vector is over a prefix). This is the expected,
   * benign backstop (not a failure), so it is surfaced as an aggregate COUNT here rather than a
   * per-chunk error-level warn, which would trip error-rate alerts on a healthy token-dense re-ingest.
   */
  readonly chunksTruncated: number;
  /**
   * SELF-HEALING (FIX-9): chunks whose embed call FAILED (the gateway returned an error, e.g. an
   * out-of-credits / overload condition), so the chunk was NOT written. Distinct from chunksTruncated
   * (a benign success where the FULL rawText is stored and only the vector is over a prefix). A non-zero
   * count means the episode is durable but has missing retrievable chunks; the sync layer HOLDS the
   * cursor on this signal so the next tick re-reads the window and re-embeds once the gateway recovers.
   */
  readonly embedFailures: number;
}

/**
 * The full derive pipeline. For each LakeRecord, in order:
 *   episode -> raw buffer { chunks -> embeddings -> entities -> facts(supersede)
 *   -> summary } -> drop raw.
 * A per-record stage failure is logged via onWarn and the record is skipped (the
 * remaining threads continue); a read failure is terminal.
 */
export async function ingestGmailBrain(args: {
  workspaceId: string;
  read: () => Promise<AppResult<LakeRecord[]>>;
  dispatch: IngestDispatch;
  embed: IngestEmbed;
  /**
   * GOVERNED-RAW (database rules section 2). The raw-chunk embedder (embedRaw). When present AND a
   * record carries rawChunks, the chunk substrate is the RAW text: each Chunk gets rawText set and its
   * embedding is computed over raw (the recall substrate). When absent, ingest takes the legacy
   * derived-only path (embedding over derivedText, no rawText). Optional + additive so existing
   * callers / fixtures with no rawChunks are unchanged.
   */
  embedRaw?: IngestEmbedRaw;
  validFrom?: Date;
  sinks: BrainPersistSinks;
  onWarn?: (message: string) => void;
}): Promise<AppResult<BrainIngestSummary>> {
  const onWarn = args.onWarn ?? (() => {});
  const validFrom = args.validFrom ?? new Date();

  const read = await args.read();
  if (!read.ok) return read;

  let episodesWritten = 0;
  let chunksWritten = 0;
  let embeddingsWritten = 0;
  let entitiesWritten = 0;
  let factsExtracted = 0;
  let factsWritten = 0;
  let summariesWritten = 0;
  let proceduresWritten = 0;
  let proposedPreferencesWritten = 0;
  let recordsSkipped = 0;
  let chunksTruncated = 0;
  let embedFailures = 0;

  for (const record of read.data) {
    // PER-RECORD FAILURE ISOLATION: any throw from a sink (a DB error, a
    // constraint violation, etc.) is caught here so one bad thread does not abort
    // the whole run. We log a NO-PII warn (the breadcrumb provider/externalId
    // only, never raw content), count the skip, and continue to the next record.
    // The withRawBuffer finally still drops that record's EpisodeRaw buffer.
    try {
      // Episode first (durable anchor; chunks/facts/summaries FK to it).
      const { episodeId } = await args.sinks.persistEpisode({
        externalId: record.breadcrumb.externalId,
        provider: record.breadcrumb.provider,
        recordKind: record.kind,
        breadcrumb: record.breadcrumb,
        occurredAt: record.occurredAt,
        ...(record.participantsHash ? { participantsHash: record.participantsHash } : {}),
        ...(record.lastMessageDirection ? { lastMessageDirection: record.lastMessageDirection } : {}),
        ...(record.messageCount !== undefined ? { messageCount: record.messageCount } : {}),
        ...(record.participants ? { participants: record.participants } : {}),
      });
      episodesWritten++;

      // The objectRef is a NON-SENSITIVE lifecycle marker (breadcrumb ref), never
      // a raw body. The raw payload was already discarded at the connector boundary.
      const objectRef = record.breadcrumb.permalink ?? `${record.breadcrumb.provider}:${record.breadcrumb.externalId}`;

      await args.sinks.withRawBuffer({ episodeId, objectRef }, async () => {
        // --- Chunks + embeddings ---
        // Clear the prior chunks (and cascaded embeddings) for this episode FIRST,
        // so a re-ingest replaces them cleanly instead of accumulating duplicate
        // Chunk+Embedding rows (each persistChunk mints a fresh chunkId).
        await args.sinks.clearEpisodeChunks({ episodeId });

        // GOVERNED-RAW (database rules section 2): when the record carries rawChunks AND a raw embedder
        // is wired, the chunk substrate is the RAW text (one Chunk per raw window, rawText set, embedded
        // over raw via embedRaw). The derived summary is carried on derivedText as additive enrichment,
        // so derived stays queryable but never holds a raw-only line. When there are no rawChunks (a
        // connector that has not adopted governed-raw, or a derived-only fixture), ingest falls back to
        // the legacy derived-only path (derivedText chunks embedded over derived).
        //
        // S2 NOTE (DEFERRED): synthesis stays SYNCHRONOUS here (raw is added additively). Moving the
        // per-episode LLM synthesis off the hot path into an async enrichment queue, plus the
        // read-after-write consistency contract for the derived tables, is the documented S2-follow-up
        // (IMPLEMENTATION_PLAN.md section 6), NOT in the S2 "IN" list (S2-verification.md DEFERRED).
        const useRaw = !!args.embedRaw && !!record.rawChunks && record.rawChunks.length > 0;
        if (useRaw) {
          const rawChunks = windowRawChunks(record.rawChunks!);
          let ordinal = 0;
          for (const rawChunk of rawChunks) {
            const i = ordinal++;
            // Embed over RAW (the substrate). embedRaw skips the email tripwire (database rules
            // section 2); the dim assertion + budget gate + audit still apply. S9: embedRawFitting
            // shrinks the embed INPUT on a context-window overflow (token-dense or long windows) so
            // an oversized chunk is NEVER silently dropped; the FULL rawText is still stored below.
            const embedded = await embedRawFitting(args.embedRaw!, args.workspaceId, rawChunk.rawText);
            if (!embedded.ok) {
              // SELF-HEALING (FIX-9): a failed embed (e.g. the inference gateway is out of credits)
              // leaves this chunk un-written. We count it so the sync layer can HOLD the cursor and
              // re-read this window next tick, instead of stranding a chunkless episode forever.
              embedFailures++;
              onWarn(
                `embedRaw failed for chunk ${i} of ${record.breadcrumb.externalId}: ${embedded.error.code}: ${embedded.error.message}`,
              );
              continue;
            }
            if (embedded.data.truncatedFrom !== null) {
              // Truncation is the EXPECTED, benign backstop (the full rawText is stored; only the
              // vector is over a prefix), so it is COUNTED for the summary rather than warned per-chunk:
              // onWarn maps to logger.error in prod, and a healthy token-dense re-ingest can truncate
              // hundreds of chunks, which would trip error-rate alerts and bury a real embed failure.
              chunksTruncated++;
            }
            const vector = embedded.data.vector;
            await args.sinks.persistChunk({
              // derivedText carries the episode's derived summary (additive enrichment); rawText is
              // the substrate the embedding + FTS run over. The derived summary is body-free, so the
              // raw-only content lives ONLY in rawText, never in derivedText.
              //
              // NOTE (S2 intentional duplication, S3 must dedupe): this sets the SAME episode-level
              // derived summary on EVERY raw chunk of the episode (N chunks => the same summary stored
              // N times). That is intended for S2 (additive enrichment, so a derived summary is
              // available alongside each raw chunk), but it inflates the episode's derived
              // representation N-fold in any ranking over derivedText. S3 retrieval MUST dedupe by
              // episodeId when ranking over derivedText so one episode does not get N-fold weight. See
              // S2-verification.md (DEFERRED -> S3 dedup requirement).
              derivedText: record.derived,
              rawText: rawChunk.rawText,
              tokenCount: rawChunk.tokenCount,
              // PARENT RETRIEVAL (S7): the windower's authoritative 0-based order within the episode.
              seq: rawChunk.seq,
              breadcrumb: record.breadcrumb,
              vector,
              embeddingModel: embedded.data.model,
              episodeId,
            });
            chunksWritten++;
            embeddingsWritten++;
          }
        } else {
          // Legacy derived-only path: chunk the derived summary, embed over derivedText.
          const chunks = synthesizeChunks(record.derived);
          let chunkIndex = 0;
          for (const chunk of chunks) {
            const ordinal = chunkIndex++;
            const embedded = await args.embed({
              workspaceId: args.workspaceId,
              texts: [chunk.derivedText],
            });
            if (!embedded.ok) {
              // SELF-HEALING (FIX-9): see the raw-path note. A failed embed leaves the chunk
              // un-written, so it is counted to hold the cursor for a re-read next tick.
              embedFailures++;
              onWarn(
                `embed failed for chunk ${ordinal} of ${record.breadcrumb.externalId}: ${embedded.error.code}: ${embedded.error.message}`,
              );
              continue;
            }
            const vector = embedded.data.vectors[0];
            if (!vector) {
              embedFailures++;
              onWarn(`embed returned no vector for chunk ${ordinal} of ${record.breadcrumb.externalId}`);
              continue;
            }
            await args.sinks.persistChunk({
              ...chunk,
              // PARENT RETRIEVAL (S7): the derived-chunk loop ordinal is the in-episode order here.
              seq: ordinal,
              breadcrumb: record.breadcrumb,
              vector,
              embeddingModel: embedded.data.model,
              episodeId,
            });
            chunksWritten++;
            embeddingsWritten++;
          }
        }

        // --- Per-episode synthesis (ASYNC-ENRICHMENT SEAM, CON-188) ---
        // The blocking per-episode LLM synthesis (entity resolution, bi-temporal
        // facts, summary, procedural draft, preference mining) is factored into
        // enrichEpisodeFromRecord so it can be lifted OFF the ingest hot path into
        // the async `sync.enrich` queue (CON-197): the sync core above persists the
        // episode + raw chunks + embeddings (the raw-groundable substrate) with no
        // text-synthesis LLM call, and enrichment fills the derived tables behind
        // it. Here it STILL runs inline, so behavior is unchanged for the existing
        // synchronous callers + tests; the async queue calls the same seam.
        const enriched = await enrichEpisodeFromRecord({
          workspaceId: args.workspaceId,
          record,
          episodeId,
          validFrom,
          dispatch: args.dispatch,
          sinks: args.sinks,
          onWarn,
        });
        entitiesWritten += enriched.entitiesWritten;
        factsExtracted += enriched.factsExtracted;
        factsWritten += enriched.factsWritten;
        summariesWritten += enriched.summariesWritten;
        proceduresWritten += enriched.proceduresWritten;
        proposedPreferencesWritten += enriched.proposedPreferencesWritten;
      });
    } catch (e) {
      // NO-PII: only the breadcrumb provider/externalId + the error message reach
      // the log. Never the derived text, never a raw body.
      recordsSkipped++;
      onWarn(
        `derive stage failed for thread ${record.breadcrumb.provider}:${record.breadcrumb.externalId}; skipping record: ${(e as Error).message}`,
      );
      continue;
    }
  }

  return ok({
    threadsRead: read.data.length,
    episodesWritten,
    chunksWritten,
    embeddingsWritten,
    entitiesWritten,
    factsExtracted,
    factsWritten,
    summariesWritten,
    proceduresWritten,
    proposedPreferencesWritten,
    recordsSkipped,
    chunksTruncated,
    embedFailures,
  });
}

// ===========================================================================
// CON-188: the async-enrichment SEAM. enrichEpisodeFromRecord runs the per-episode
// LLM synthesis (entity resolution, bi-temporal facts, episode summary, procedural
// draft, preference mining) for a SINGLE episode. It is the block that used to live
// inline in ingestGmailBrain's per-record loop, extracted verbatim so it can be
// invoked from the async `sync.enrich` queue (CON-197) instead of on the ingest hot
// path. ingestGmailBrain still calls it inline (behavior unchanged); the queue calls
// it with a record reconstructed from the persisted Episode + its raw chunks.
//
// PRIVACY: identical to the inline path. The ONLY inputs are the record's DERIVED
// summary + breadcrumb + opaque participantsHash; no raw body reaches the extractors,
// and every persisted statement stays derived-only (the system prompts forbid echoes).
//
// IDEMPOTENCY: every write goes through the SAME sinks as the inline path, so a
// re-enrich is a clean replace: facts supersede by factKey (bi-temporal), the summary
// is a per-episode upsert, the entity is append-and-supersede. A pg-boss retry of an
// enrich job therefore never duplicates derived rows.
// ===========================================================================

/** Per-episode synthesis counts returned by enrichEpisodeFromRecord (folded into BrainIngestSummary). */
export interface EnrichEpisodeCounts {
  readonly entitiesWritten: number;
  readonly factsExtracted: number;
  readonly factsWritten: number;
  readonly summariesWritten: number;
  readonly proceduresWritten: number;
  readonly proposedPreferencesWritten: number;
}

/** The sink subset enrichment needs (no episode/chunk writers: those already ran on the sync core). */
export type EnrichSinks = Pick<
  BrainPersistSinks,
  "persistEntity" | "persistFact" | "persistSummary" | "persistProcedural"
>;

export async function enrichEpisodeFromRecord(args: {
  workspaceId: string;
  record: LakeRecord;
  episodeId: string;
  /** The run floor used for valid-time when a record / fact carries no occurredAt. */
  validFrom: Date;
  dispatch: IngestDispatch;
  sinks: EnrichSinks;
  onWarn?: (message: string) => void;
}): Promise<EnrichEpisodeCounts> {
  const onWarn = args.onWarn ?? (() => {});
  const { workspaceId, record, episodeId, validFrom } = args;

  let entitiesWritten = 0;
  let factsExtracted = 0;
  let factsWritten = 0;
  let summariesWritten = 0;
  let proceduresWritten = 0;
  let proposedPreferencesWritten = 0;

  // --- Entity resolution (from the opaque participantsHash) ---
  const entity = await resolveEntities({
    workspaceId,
    record,
    dispatch: args.dispatch,
    onWarn,
  });
  if (entity) {
    await args.sinks.persistEntity({ ...entity, episodeId });
    entitiesWritten++;
  }

  // --- Bi-temporal facts (interval-splitting supersession) ---
  const llm = await args.dispatch({
    workspaceId,
    system: INGEST_SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildUserMessage(record.derived) }],
    kind: "synthesis",
    maxTokens: 768,
  });
  if (llm.ok) {
    const facts = parseExtractedFacts(llm.data.finalText);
    factsExtracted += facts.length;
    for (const fact of facts) {
      const result = await args.sinks.persistFact({
        ...fact,
        factKey: deriveFactKey(record.breadcrumb.externalId, fact.statement, record.connectorId),
        breadcrumb: record.breadcrumb,
        occurredAt: record.occurredAt,
        // valid-time = the episode's event time when known (so out-of-order
        // backfill orders by event time, not ingest time), else the run floor.
        validFrom: record.occurredAt ?? validFrom,
        episodeId,
        // ED-10/SR-5: an inferred PREFERENCE/POLICY is born PROPOSED, never
        // auto-trusted. Other kinds keep the APPROVED default (status undefined).
        status: statusForExtractedFact(fact.kind),
      });
      if (result.written) factsWritten++;
    }
  } else {
    onWarn(
      `fact extraction failed for thread ${record.breadcrumb.externalId}: ${llm.error.code}: ${llm.error.message}`,
    );
  }

  // --- Summary (granularity EPISODE) ---
  const summary = await synthesizeSummary({
    workspaceId,
    record,
    dispatch: args.dispatch,
    onWarn,
  });
  await args.sinks.persistSummary({ ...summary, episodeId });
  summariesWritten++;

  // --- Procedural extraction (M10, AC-5): derive 0/1 PROPOSED policy draft from the
  // derived summary, conservatively (the two-gate classifier). The sink applies the
  // AC-7 deference rule (a derived draft never clobbers an owner-confirmed APPROVED
  // version). Skipped when no persistProcedural sink is wired (older callers).
  if (args.sinks.persistProcedural) {
    const procedures = await extractProcedures({
      workspaceId,
      record,
      dispatch: args.dispatch,
      validFrom: record.occurredAt ?? validFrom,
      onWarn,
    });
    for (const procedure of procedures) {
      const result = await args.sinks.persistProcedural(procedure);
      if (result.written) proceduresWritten++;
    }
  }

  // --- Preference mining (T6, ED-10): mine 0..2 PROPOSED owner-preference facts (kind
  // PREFERENCE) from the derived summary, conservatively (the two-gate classifier).
  // Written through the SAME bi-temporal persistFact sink as every other fact (so they
  // are versioned + reversible), but with status PROPOSED: query_facts reads only
  // APPROVED, so a mined preference is surfaced for approval and never auto-trusted, and
  // persistFact defers a re-mine against an owner-APPROVED version (never demotes a
  // confirmed one). Feeds T4 (voice-conditioned reply drafting). The two-gate miner
  // spends no LLM on a non-preference passage, so the common email stays quiet.
  const preferences = await extractPreferences({
    workspaceId,
    record,
    dispatch: args.dispatch,
    validFrom: record.occurredAt ?? validFrom,
    onWarn,
  });
  for (const preference of preferences) {
    const result = await args.sinks.persistFact({
      statement: preference.statement,
      kind: "PREFERENCE",
      confidence: preference.confidence,
      factKey: preference.preferenceKey,
      breadcrumb: preference.breadcrumb,
      occurredAt: preference.occurredAt,
      status: "PROPOSED",
      validFrom: preference.occurredAt ?? validFrom,
      episodeId,
    });
    if (result.written) proposedPreferencesWritten++;
  }

  return {
    entitiesWritten,
    factsExtracted,
    factsWritten,
    summariesWritten,
    proceduresWritten,
    proposedPreferencesWritten,
  };
}

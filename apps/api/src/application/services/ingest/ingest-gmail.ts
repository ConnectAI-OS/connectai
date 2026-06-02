// Gmail ingest: read -> derive facts -> BrainFacts (gmail-live).
//
// The missing read->brain pipeline. For each LakeRecord the live GmailConnector
// returns (a DERIVED thread summary + a {provider, externalId, permalink}
// breadcrumb, with raw bodies already dropped at the read boundary), this calls
// the F3 inference chokepoint (dispatchLLMCall, Ollama in local dev) to extract
// 0..3 ATOMIC, durable facts as DERIVED statements, then writes each as a
// BrainFact (and a per-thread Episode) for the workspace.
//
// PRIVACY (.claude/rules/database.md sections 2/3): the ONLY input to the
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
import { ok, type AppResult } from "@cobrain/result";
import type { LakeRecord } from "@cobrain/connectors-core";

/** The inference dispatch surface this module depends on (a subset of dispatchLLMCall). */
export type IngestDispatch = (input: {
  workspaceId: string;
  system: string;
  messages: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
  kind: "synthesis" | "query";
  maxTokens: number;
}) => Promise<AppResult<{ finalText: string }>>;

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
}

/** An episode (thread unit) to persist for a read record. */
export interface EpisodeToPersist {
  readonly externalId: string;
  readonly provider: string;
  readonly breadcrumb: LakeRecord["breadcrumb"];
  readonly occurredAt: Date | null;
  readonly participantsHash?: string;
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
export function deriveFactKey(externalId: string, statement: string): string {
  const normalized = statement.trim().toLowerCase();
  // Tiny FNV-1a hash; collisions across distinct statements are vanishingly
  // unlikely at MVP volume and a collision merely de-dupes, never corrupts.
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const suffix = (hash >>> 0).toString(36);
  return `gmail:${externalId}:${suffix}`;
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

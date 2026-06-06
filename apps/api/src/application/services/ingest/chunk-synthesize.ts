// Chunk synthesis (M1). Turn a connector's already-derived thread summary into
// 1..N DERIVED passages suitable for embedding (Chunk.derivedText). For MVP-0
// the simplest correct chunker is "the derived summary is one chunk"; optional
// sub-passage splitting on blank lines / sentences is supported when the
// summary is long, but we deliberately keep chunking simple (M1 risk note: a
// 1-chunk-per-episode default keeps embed volume low on backfill).
//
// PRIVACY (.claude/rules/database.md, load-bearing). TWO paths with DIFFERENT
// posture:
//   - DERIVED path (synthesizeChunks): the input is the connector's `derived`
//     text, ALREADY post-synthesis + post-stripEmails. As defense in depth EVERY
//     emitted passage is run through stripEmails AGAIN before it can become a
//     Chunk.derivedText, so no email address reaches a durable derivedText even if
//     the upstream contract regressed. This double-strip is intentional and stays.
//   - GOVERNED-RAW path (windowRawChunks): under governed-raw (database rules
//     section 2, allowed durable: chunked raw provider content) raw chunk text is
//     persisted to Chunk.rawText as the retrieval substrate. This path does NOT
//     stripEmails: exact addresses / invoice numbers / SKUs must stay intact for
//     lexical recall. The two paths are deliberately separate so the derived
//     double-strip is never accidentally applied to (and never silently weakens)
//     the raw path, and the raw no-strip is never applied to derived.

import { stripEmails } from "./gmail-synthesize.js";
import type { RawChunkRef } from "@connectai/connectors-core";

/**
 * A derived passage ready to become a Chunk. derivedText is post-stripEmails.
 * No `ordinal`: the Chunk table has no ordinal column at MVP-0 (out of M1 scope),
 * so a persisted ordinal would be dead data. Chunk order, where a warn message
 * needs it, is a LOCAL loop index at the call site.
 */
export interface ChunkToPersist {
  readonly derivedText: string;
  readonly tokenCount: number;
}

/** Rough token estimate (4 chars/token heuristic) for Chunk.tokenCount. */
function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Synthesize chunks from a derived summary. Deterministic (no model call): the
 * connector already did the raw->derived synthesis, so chunking is a pure
 * transform of the derived text. This keeps the per-episode embed volume
 * bounded and avoids a second LLM round-trip per thread.
 *
 * Splitting: if the derived text is short (<= maxCharsPerChunk) it is a single
 * chunk. Otherwise it is split on paragraph (blank-line) boundaries, and any
 * paragraph still over the cap is hard-wrapped at the cap. Each passage is
 * stripEmails-guarded and trimmed; empty passages are dropped.
 */
export function synthesizeChunks(
  derived: string,
  opts: { maxCharsPerChunk?: number } = {},
): ChunkToPersist[] {
  const maxChars = opts.maxCharsPerChunk ?? 1200;
  const cleaned = stripEmails(derived).trim();
  if (cleaned.length === 0) return [];

  const rawPassages =
    cleaned.length <= maxChars
      ? [cleaned]
      : cleaned
          .split(/\n\s*\n/)
          .flatMap((para) => hardWrap(para.trim(), maxChars));

  const passages: ChunkToPersist[] = [];
  for (const passage of rawPassages) {
    // stripEmails again per-passage (defense in depth) and trim.
    const text = stripEmails(passage).trim();
    if (text.length === 0) continue;
    passages.push({ derivedText: text, tokenCount: estimateTokens(text) });
  }
  // Guarantee at least one chunk when there was meaningful derived text.
  if (passages.length === 0) {
    passages.push({ derivedText: cleaned, tokenCount: estimateTokens(cleaned) });
  }
  return passages;
}

/** A raw chunk ready to become a Chunk.rawText row. NO stripEmails (governed-raw substrate). */
export interface RawChunkToPersist {
  /** The raw chunk content (NOT stripped). The durable retrieval substrate. */
  readonly rawText: string;
  /** 0-based order within the episode unit. */
  readonly seq: number;
  readonly tokenCount: number;
}

/**
 * GOVERNED-RAW windowing (database rules section 2). Turn an episode's raw chunk
 * refs (already token-windowed by the connector) into RawChunkToPersist rows, or,
 * given a single raw string, token-window it here WITHOUT stripping. This is the
 * raw counterpart to synthesizeChunks: it deliberately does NOT call stripEmails,
 * because raw is the recall substrate (exact addresses / invoice numbers / SKUs
 * must survive for lexical recall). Empty chunks are dropped; seq is re-derived
 * contiguously from 0 over the surviving chunks so a dropped empty never leaves a
 * gap.
 */
export function windowRawChunks(
  input: readonly RawChunkRef[] | string,
  opts: { maxCharsPerChunk?: number } = {},
): RawChunkToPersist[] {
  const refs: RawChunkRef[] =
    typeof input === "string" ? windowRawString(input, opts.maxCharsPerChunk ?? 2048) : [...input];
  const out: RawChunkToPersist[] = [];
  let seq = 0;
  for (const ref of refs) {
    const text = ref.text; // NO stripEmails on the raw path (governed-raw substrate).
    if (typeof text !== "string" || text.trim().length === 0) continue;
    out.push({ rawText: text, seq: seq++, tokenCount: estimateTokens(text) });
  }
  return out;
}

/** Token-window a raw string with NO stripping (the ingest-side fallback windower). */
function windowRawString(raw: string, maxChars: number): RawChunkRef[] {
  if (raw.trim().length === 0) return [];
  if (raw.length <= maxChars) return [{ text: raw, seq: 0, startOffset: 0, endOffset: raw.length }];
  const out: RawChunkRef[] = [];
  let start = 0;
  let seq = 0;
  while (start < raw.length) {
    let end = Math.min(start + maxChars, raw.length);
    if (end < raw.length) {
      const ws = raw.lastIndexOf(" ", end);
      if (ws > start) end = ws;
    }
    out.push({ text: raw.slice(start, end), seq: seq++, startOffset: start, endOffset: end });
    if (end >= raw.length) break;
    start = end;
  }
  return out;
}

/** Hard-wrap a long passage into <= maxChars slices at whitespace where possible. */
function hardWrap(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return text.length === 0 ? [] : [text];
  const out: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    let cut = remaining.lastIndexOf(" ", maxChars);
    if (cut <= 0) cut = maxChars;
    out.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining.length > 0) out.push(remaining);
  return out;
}

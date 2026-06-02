// Chunk synthesis (M1). Turn a connector's already-derived thread summary into
// 1..N DERIVED passages suitable for embedding (Chunk.derivedText). For MVP-0
// the simplest correct chunker is "the derived summary is one chunk"; optional
// sub-passage splitting on blank lines / sentences is supported when the
// summary is long, but we deliberately keep chunking simple (M1 risk note: a
// 1-chunk-per-episode default keeps embed volume low on backfill).
//
// PRIVACY (.claude/rules/database.md, load-bearing): the input is the
// connector's `derived` text, which is ALREADY post-synthesis + post-stripEmails
// (synthesize-and-discard happened at the connector read boundary). As defense
// in depth EVERY emitted passage is run through stripEmails again before it can
// become a Chunk.derivedText, so no email address can reach a durable Chunk even
// if the upstream contract regressed. No raw body is ever seen here.

import { stripEmails } from "./gmail-synthesize.js";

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

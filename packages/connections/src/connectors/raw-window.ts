// Shared GOVERNED-RAW raw windower (database rules section 2, allowed durable: chunked raw provider
// content). ONE windower for every connector: each connector imports windowRawText from here and emits
// its raw on the LakeRecord rawChunks field, so the windowing params (chunk size, overlap, NO email
// stripping) are identical across Gmail, Calendar, Slack, Notion, and Granola. Previously this lived on
// gmail-connector.ts and was the Gmail-only seam; S5 hoists it so no connector cross-imports from
// another connector.
//
// TOKEN-AWARE windowing (S10). Window the cleaned raw into chunks bounded by an actual TOKEN count, not
// a fixed char budget. The old "4 chars/token" heuristic (2048 chars ~= 512 tokens) was the root of the
// embed-context drops S9 backstopped: token-DENSE content (base64 tracking blobs, long no-whitespace
// URLs) packs far more tokens per char than prose, so a 2048-char window of dense content blew past the
// embedding model's 512-token context and was dropped. Counting tokens accounts for density directly.
//
// The tokenizer is js-tiktoken cl100k_base: an APPROXIMATION (mxbai-embed-large uses a BERT WordPiece
// tokenizer, not BPE), but close enough to size chunks safely under the 512-token context with a margin,
// and far better than a flat char ratio. The S9 embed-fit backstop still catches the rare case where the
// approximation undercounts vs the real tokenizer, so this is a frequency reduction, not a hard
// guarantee. NO email stripping (raw is the durable substrate; stripping defeats lexical recall of exact
// addresses / invoice numbers / SKUs). Each connector windows in-process from the raw it already holds.

import { getEncoding, type Tiktoken } from "js-tiktoken";
import type { RawChunkRef } from "@connectai/connectors-core";
import { cleanRawText } from "./raw-clean.js";

// Target tokens per chunk. DELIBERATELY model-agnostic and conservative: the windower runs in the
// CONNECTOR, which must not couple to whichever embedding model the downstream ingest uses, so the budget
// is sized to fit the SMALLEST supported embed context (mxbai-embed-large's 512 tokens, the local-dev
// model) with margin. The margin also absorbs the cl100k-vs-WordPiece discrepancy (the BERT WordPiece
// tokenizer mxbai uses tends to emit MORE tokens than the cl100k BPE we approximate with). A
// larger-context production embed model (e.g. OpenAI text-embedding-3-small, ~8191 tokens) simply gets
// FINER chunks than it could hold; that is harmless for recall because parent retrieval (S8) reassembles
// an episode's chunks for context, and the S9 embed-fit backstop covers any residual overflow. Override
// per call via opts.maxTokens if a caller knows its embed model's context.
const RAW_CHUNK_TOKENS = 400;
// A small token overlap so a fact straddling a window boundary is not split out of both chunks.
const RAW_CHUNK_OVERLAP_TOKENS = 40;

// The encoding bundles a few hundred KB of BPE ranks; lazily initialize it once on first window so module
// import stays cheap for callers that never window.
let _enc: Tiktoken | undefined;
function encoding(): Tiktoken {
  if (!_enc) _enc = getEncoding("cl100k_base");
  return _enc;
}

export function windowRawText(
  raw: string,
  opts: { maxTokens?: number; overlapTokens?: number } = {},
): RawChunkRef[] {
  const maxTokens = opts.maxTokens ?? RAW_CHUNK_TOKENS;
  const overlap = Math.min(opts.overlapTokens ?? RAW_CHUNK_OVERLAP_TOKENS, Math.floor(maxTokens / 2));
  // S6: clean the raw FIRST (decode quoted-printable, strip HTML, collapse whitespace), then window.
  // This is the universal clean-text seam: because every connector emits rawChunks through this one
  // windower (S5), each connector's durable raw substrate is cleaned automatically. NOTE: cleaning the
  // SAME raw does not move it anywhere else; the cleaned text still goes ONLY into rawChunks, so the
  // governed-raw privacy property is intact. Still NO stripEmails: exact addresses / invoice numbers /
  // SKUs stay intact for lexical recall (database rules section 2).
  const text = cleanRawText(raw);
  if (text.trim().length === 0) return [];

  const enc = encoding();
  const tokens = enc.encode(text);
  if (tokens.length <= maxTokens) {
    return [{ text, seq: 0 }];
  }
  // Window in TOKEN space, decoding each token slice back to text. The cl100k tokenizer is BYTE-level, so
  // a single multi-byte UTF-8 char (emoji / CJK / a combining cluster) can span several tokens; a window
  // boundary that lands inside such a char makes enc.decode emit a U+FFFD replacement char at the cut. We
  // TRIM any leading/trailing U+FFFD run from each chunk so a split char is never written into the durable
  // rawText (FTS + embed + reassembly substrate). The overlap (40 tokens) guarantees the full char still
  // appears intact in the adjacent chunk, so trimming the partial does not lose content. startOffset/
  // endOffset are omitted (optional navigational hints; a token->char position is not meaningful with
  // overlap, and no downstream consumer reads them; the ingest re-derives seq from array order).
  // Strip a leading/trailing run of U+FFFD (the replacement char a byte-level token boundary emits when
  // it splits a multi-byte char). Built from an escape so the source carries no literal U+FFFD.
  const trimReplacementChars = new RegExp("^\\uFFFD+|\\uFFFD+$", "g");
  const chunks: RawChunkRef[] = [];
  let start = 0;
  let seq = 0;
  while (start < tokens.length) {
    const end = Math.min(start + maxTokens, tokens.length);
    const chunkText = enc.decode(tokens.slice(start, end)).replace(trimReplacementChars, "");
    if (chunkText.length > 0) chunks.push({ text: chunkText, seq: seq++ });
    if (end >= tokens.length) break;
    // Advance with overlap, but always make forward progress.
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

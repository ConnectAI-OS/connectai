// Shared GOVERNED-RAW raw windower (database rules section 2, allowed durable: chunked raw provider
// content). ONE windower for every connector: each connector imports windowRawText from here and emits
// its raw on the LakeRecord rawChunks field, so the windowing params (chunk size, overlap, NO email
// stripping) are identical across Gmail, Calendar, Slack, Notion, and Granola. Previously this lived on
// gmail-connector.ts and was the Gmail-only seam; S5 hoists it so no connector cross-imports from
// another connector.
//
// Token-window the raw text into ~512-token chunks with a small overlap, with NO email stripping (raw
// is the durable substrate; stripping defeats lexical recall of exact addresses / invoice numbers /
// SKUs). The token estimate is the same 4-chars/token heuristic the derived chunker uses, so ~512
// tokens is ~2048 chars. Windowing on whitespace where possible keeps tokens intact. Each connector
// does the windowing in-process from the raw it already holds (the same bodies it feeds the
// synthesizer), so raw is built and emitted on rawChunks without a separate fetch.

import type { RawChunkRef } from "@connectai/connectors-core";

const RAW_CHUNK_CHARS = 2048; // ~512 tokens at 4 chars/token
const RAW_CHUNK_OVERLAP_CHARS = 200; // small overlap so a fact at a window boundary is not split out

export function windowRawText(
  raw: string,
  opts: { maxChars?: number; overlapChars?: number } = {},
): RawChunkRef[] {
  const maxChars = opts.maxChars ?? RAW_CHUNK_CHARS;
  const overlap = Math.min(opts.overlapChars ?? RAW_CHUNK_OVERLAP_CHARS, Math.floor(maxChars / 2));
  const text = raw; // NO stripEmails: this is the governed raw path.
  if (text.trim().length === 0) return [];
  if (text.length <= maxChars) {
    return [{ text, seq: 0, startOffset: 0, endOffset: text.length }];
  }
  const chunks: RawChunkRef[] = [];
  let start = 0;
  let seq = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    // Prefer to cut on whitespace within the window (avoid splitting a token) when not at the very end.
    if (end < text.length) {
      const ws = text.lastIndexOf(" ", end);
      if (ws > start) end = ws;
    }
    const slice = text.slice(start, end);
    chunks.push({ text: slice, seq: seq++, startOffset: start, endOffset: end });
    if (end >= text.length) break;
    // Advance with overlap, but always make forward progress.
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

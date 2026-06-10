// Shared GOVERNED-RAW clean-text extractor (S6). ONE stripper for every connector: it runs inside
// windowRawText (raw-window.ts), so every connector's rawChunks are cleaned the same way before they
// become the durable retrieval substrate (database rules section 2, allowed durable: chunked raw
// provider content). NOTE: this is purely a cleaning pass on the SAME raw. It does not move raw into
// any other field and does not weaken the privacy property: cleaned output still flows ONLY into
// rawChunks. The motivation: live-mailbox raw arrived undecoded (quoted-printable, e.g. `=C2=A0`) and
// un-stripped (HTML/CSS), which poisoned embeddings, FTS, and compose. Dependency-free by design.
//
// `cleanRawText` is a best-effort, idempotent normalizer:
//   1. Decode quoted-printable (when detected): drop soft line breaks, decode `=XX` byte runs as UTF-8.
//   2. Strip HTML (only when a genuine HTML tag is detected): drop script/style/head/comment blocks,
//      map block boundaries to newlines, strip remaining tags.
//   3. Decode HTML entities once (unconditionally, after any strip): `&amp;` to `&`, `&lt;` to `<`, etc.
//   4. Collapse whitespace: nbsp to space, space/tab runs to one, 3+ newlines to two, trim.
// Already-clean plain text (including prose with incidental angle brackets like `List<String>`, a JSX
// `<Component>`, or a `<placeholder>`) passes through unchanged, and re-cleaning it is a no-op. Best
// effort: a token shaped EXACTLY like a real HTML tag (`<div>`, `</p>`, `<o:p>`) is inherently
// ambiguous and is treated as markup, so it is not preserved across a re-clean. The idempotence
// guarantee is over non-HTML-tag-name tokens, which is where the lexical-recall value lives.

// Detect quoted-printable: an `=XX` hex escape, or a trailing soft-break `=` at end of a line.
const QP_ESCAPE = /=[0-9A-Fa-f]{2}/;
const QP_SOFT_BREAK = /=\r?\n/;

// Detect a GENUINE HTML body, not incidental angle brackets in plain prose. A bare `<letter` opener is
// too loose: it fires on `List<String>`, a JSX `<Component>`, or a placeholder `<your-name>`, and then
// stripHtml deletes those distinctive plain-text tokens the recall substrate depends on (and, because a
// decoded `<name>` from `&lt;name&gt;` looks tag-like, re-cleaning would re-strip it, breaking
// idempotence). Real HTML email bodies always carry a STRUCTURAL signal: a recognized HTML tag name (a
// closing `</td>`, an opening `<div ...>`, a `<br>`), a doctype, or an `<html>`/`<body>` declaration.
// We trigger stripHtml only on that signal, so non-HTML angle-bracket tokens survive and the pass is
// idempotent. (A known tag NAME, not any `<letter>`, is the discriminator.)
const HTML_DOCTYPE = /<!doctype\b/i;
const HTML_KNOWN_TAG =
  /<\/?(?:html|head|body|title|meta|link|base|div|p|br|span|a|img|table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col|ul|ol|li|dl|dt|dd|h[1-6]|b|i|u|s|strong|em|font|blockquote|q|hr|center|pre|code|small|big|sup|sub|mark|figure|figcaption|section|article|header|footer|nav|aside|main|style|script|button|form|input|label)\b[^>]*>/i;
// A CLOSING tag (`</td>`, `</o:p>`) is itself a strong HTML signal: plain prose does not write `</word>`,
// but every real HTML body (including ones whose only tags are namespaced/uncommon, e.g. Outlook
// `<o:p>...</o:p>`) carries closers. This catches HTML the known-tag allowlist misses, without
// re-triggering on a plain-text `<Component>` / `List<String>` (which has no closer, keeping cleanRawText
// idempotent on its own decoded output).
const HTML_CLOSING_TAG = /<\/[a-zA-Z][\w:-]*\s*>/;

function looksLikeHtml(s: string): boolean {
  return HTML_DOCTYPE.test(s) || HTML_CLOSING_TAG.test(s) || HTML_KNOWN_TAG.test(s);
}

/**
 * Decode quoted-printable content.
 *
 * Soft line breaks (`=\r?\n`) are removed first (they are line-wrap artifacts, not content). Then each
 * maximal run of consecutive `=XX` hex escapes is collected into a Buffer of raw bytes and decoded as
 * UTF-8, so a multi-byte sequence like `=C2=A0` (the two UTF-8 bytes of U+00A0) becomes a single
 * non-breaking space, and `=E2=82=AC` becomes the euro sign. A literal `=` that is not part of an
 * `=XX` escape (for example `2 = 2`) is left untouched.
 */
function decodeQuotedPrintable(input: string): string {
  // Remove soft line breaks first.
  const noSoftBreaks = input.replace(/=\r?\n/g, "");

  let out = "";
  let i = 0;
  const len = noSoftBreaks.length;
  while (i < len) {
    const ch = noSoftBreaks[i]!;
    if (
      ch === "=" &&
      i + 2 < len &&
      /[0-9A-Fa-f]/.test(noSoftBreaks[i + 1] ?? "") &&
      /[0-9A-Fa-f]/.test(noSoftBreaks[i + 2] ?? "")
    ) {
      // Collect a maximal run of consecutive =XX escapes into a byte buffer, then UTF-8-decode the run
      // as a unit so multi-byte sequences reassemble correctly.
      const bytes: number[] = [];
      while (
        i + 2 < len &&
        noSoftBreaks[i] === "=" &&
        /[0-9A-Fa-f]/.test(noSoftBreaks[i + 1] ?? "") &&
        /[0-9A-Fa-f]/.test(noSoftBreaks[i + 2] ?? "")
      ) {
        bytes.push(parseInt(noSoftBreaks.slice(i + 1, i + 3), 16));
        i += 3;
      }
      out += Buffer.from(bytes).toString("utf8");
    } else {
      // A literal character (including a literal `=` that is not an escape).
      out += ch;
      i += 1;
    }
  }
  return out;
}

/**
 * Decode the small set of HTML entities that show up in email bodies: the named entities plus numeric
 * decimal (`&#NN;`) and hex (`&#xHH;`) references. Unknown entities are left as-is.
 */
function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
  };
  let out = input;
  for (const [entity, char] of Object.entries(named)) {
    out = out.split(entity).join(char);
  }
  // Numeric references: decimal and hex. `&amp;` is already decoded above, so a literal `&#NN;` here
  // is a genuine numeric entity.
  out = out.replace(/&#x([0-9A-Fa-f]+);/g, (_m, hex: string) =>
    safeFromCodePoint(parseInt(hex, 16)),
  );
  out = out.replace(/&#(\d+);/g, (_m, dec: string) => safeFromCodePoint(parseInt(dec, 10)));
  return out;
}

function safeFromCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

/**
 * Strip HTML markup to readable text. Script/style/head blocks and comments are removed entirely (their
 * content is not prose). Block-level closers and `<br>` become newlines so paragraph structure survives.
 * All remaining tags are removed. Entity decoding is NOT done here: cleanRawText decodes entities once,
 * unconditionally, AFTER this, so a decoded `<x>` (from `&lt;x&gt;`) is never re-fed into a tag strip.
 */
function stripHtml(input: string): string {
  let out = input;
  // Remove non-content blocks entirely (case-insensitive, across newlines).
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ");
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
  out = out.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ");
  out = out.replace(/<!--[\s\S]*?-->/g, " ");

  // Map block boundaries to newlines so structure is preserved as line breaks.
  out = out.replace(/<br\s*\/?>/gi, "\n");
  out = out.replace(/<\/(p|div|tr|li|h[1-6]|blockquote)\s*>/gi, "\n");

  // Remove SGML declarations / doctypes (`<!doctype html>`); these are not content.
  out = out.replace(/<![^>]*>/g, "");

  // Strip every remaining name-led tag with a single LINEAR scan (no regex). This is quote-aware (a
  // `>` inside a quoted attribute value, e.g. `<a title="a > b">`, does not terminate the tag early)
  // and tolerant of an unterminated tag (a `<a ...` with no later `>` is skipped to end-of-input). A
  // single left-to-right pass is O(n), so a crafted body with a long no-`>` tail cannot trigger the
  // catastrophic O(n^2) backtracking a quote-aware REGEX would on the per-message ingest hot path
  // (cor-5). A bare `<` not starting a name-led tag (e.g. `a < b`, `List<String>`) is preserved.
  out = stripTagsLinear(out);
  return out;
}

/**
 * Linear, quote-aware tag stripper. Removes `<tag ...>` / `</tag>` (name-led tags), treating a `>`
 * inside a single- or double-quoted attribute value as part of the tag, and dropping an unterminated
 * tag through to the end of input. O(n) single pass: no backtracking, so it is not a ReDoS surface.
 */
function stripTagsLinear(s: string): string {
  let out = "";
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i]!;
    const next = s[i + 1];
    const isTagStart = c === "<" && next !== undefined && (next === "/" || /[a-zA-Z]/.test(next));
    if (!isTagStart) {
      out += c;
      i += 1;
      continue;
    }
    // Skip to the tag's closing `>`, honoring quoted attribute values. A `"`/`'` opens a quoted region
    // ONLY when it directly follows `=` (an attribute-value position), mirroring how browsers parse:
    // this way a `>` inside `title="a > b"` stays in the tag (cor-2), while a lone apostrophe in an
    // UNQUOTED value like `alt=Joi's photo` is a literal and does NOT swallow the rest of the input
    // (cor-3).
    i += 1; // past `<`
    let quote = "";
    let lastNonSpace = "";
    while (i < n) {
      const ch = s[i]!;
      if (quote) {
        if (ch === quote) quote = "";
        i += 1;
      } else if ((ch === '"' || ch === "'") && lastNonSpace === "=") {
        quote = ch;
        i += 1;
      } else if (ch === ">") {
        i += 1;
        break;
      } else {
        i += 1;
      }
      if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") lastNonSpace = ch;
    }
  }
  return out;
}

// Strip ASCII control characters. The load-bearing case is a literal NUL (0x00): a Postgres `text`
// column rejects it ("invalid byte sequence for encoding UTF8: 0x00", error 22021), so an embedded NUL
// in a raw provider body crashes the durable Chunk write and drops the record. We preserve tab (0x09),
// newline (0x0A), and carriage return (0x0D) (collapseWhitespace normalizes those) and drop the rest of
// the C0 range plus DEL (0x7F), which are noise that also poisons embeddings and FTS. Runs AFTER the
// quoted-printable decode in cleanRawText so a `=00` escape that decodes to a NUL byte is also removed.
// Idempotent. The class uses \u escapes (no raw control byte is embedded in this source file).
// The \u escapes keep this byte-clean in source (same style as collapseWhitespace's /\u00A0/g below).
// Class = C0 controls (0x00-0x1F) minus tab/LF/CR, plus DEL (0x7F).
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
function stripControlChars(input: string): string {
  return input.replace(CONTROL_CHARS, "");
}

/**
 * Collapse and normalize whitespace: non-breaking spaces to normal spaces, runs of spaces/tabs to one
 * space, 3-or-more newlines to two, trim each line, trim the ends.
 */
function collapseWhitespace(input: string): string {
  let out = input.replace(/\u00A0/g, " ");
  // Normalize CRLF to LF so the newline-run collapse is uniform.
  out = out.replace(/\r\n?/g, "\n");
  // Runs of spaces/tabs to a single space.
  out = out.replace(/[ \t]+/g, " ");
  // Trim each line.
  out = out
    .split("\n")
    .map((line) => line.trim())
    .join("\n");
  // 3+ newlines to two.
  out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}

/**
 * Clean a raw provider body into readable text for the governed-raw retrieval substrate.
 *
 * Best-effort and idempotent: quoted-printable and HTML are only decoded/stripped when detected, and
 * already-clean plain text passes through unchanged (modulo whitespace normalization). The output still
 * goes ONLY into rawChunks; this never relocates raw to another field (database rules section 2).
 */
export function cleanRawText(raw: string): string {
  if (typeof raw !== "string" || raw.length === 0) return "";
  let text = raw;
  if (QP_ESCAPE.test(text) || QP_SOFT_BREAK.test(text)) {
    text = decodeQuotedPrintable(text);
  }
  if (looksLikeHtml(text)) {
    text = stripHtml(text);
  }
  // Decode entities ONCE, unconditionally and AFTER any HTML strip. Doing it here (not inside
  // stripHtml) is what makes the pass idempotent: a `&lt;name&gt;` becomes the literal `<name>`, which
  // a second clean leaves alone (it carries no known tag name, so looksLikeHtml is false and stripHtml
  // never runs on it). Entities in genuinely plain text (a stray `&amp;`) are still decoded.
  text = decodeHtmlEntities(text);
  // After QP decode + HTML strip + entity decode, drop control chars (incl. a NUL from a `=00` escape)
  // so the durable substrate is text a Postgres `text` column can store and embeddings/FTS stay clean.
  text = stripControlChars(text);
  return collapseWhitespace(text);
}

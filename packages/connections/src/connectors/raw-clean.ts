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
//   2. Strip HTML (when detected): drop script/style/head/comment blocks, map block boundaries to
//      newlines, strip remaining tags, decode HTML entities.
//   3. Collapse whitespace: nbsp to space, space/tab runs to one, 3+ newlines to two, trim.
// Already-clean plain text passes through essentially unchanged.

// Detect quoted-printable: an `=XX` hex escape, or a trailing soft-break `=` at end of a line.
const QP_ESCAPE = /=[0-9A-Fa-f]{2}/;
const QP_SOFT_BREAK = /=\r?\n/;

// Detect an HTML tag opener (`<` followed by a letter or `/`). Comments/scripts also imply HTML, but
// this opener check is sufficient as the trigger.
const HTML_TAG = /<[a-zA-Z/]/;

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
      i + 2 < len + 1 &&
      /[0-9A-Fa-f]/.test(noSoftBreaks[i + 1] ?? "") &&
      /[0-9A-Fa-f]/.test(noSoftBreaks[i + 2] ?? "")
    ) {
      // Collect a maximal run of consecutive =XX escapes into a byte buffer, then UTF-8-decode the run
      // as a unit so multi-byte sequences reassemble correctly.
      const bytes: number[] = [];
      while (
        i + 2 < len + 1 &&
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
 * All remaining tags are removed, then entities are decoded.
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

  // Strip every remaining tag.
  out = out.replace(/<[^>]+>/g, "");

  // Decode entities after tags are gone.
  out = decodeHtmlEntities(out);
  return out;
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
  if (HTML_TAG.test(text)) {
    text = stripHtml(text);
  }
  return collapseWhitespace(text);
}

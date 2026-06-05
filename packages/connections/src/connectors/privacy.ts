// Privacy helpers shared by the connectors (database rules section 2, allowed durable:
// opaque participant handles for entity resolution, never display names or addresses).
//
// participantsHash: an opaque, stable handle over participant identities for entity resolution. It
// is a one-way SHA-256 digest of the normalized, sorted participant set, so the durable record can
// correlate episodes by participant WITHOUT ever storing a display name or email address. The raw
// inputs are consumed here and never returned.

import { createHash } from "node:crypto";

// Reduce a raw participant identifier to a stable entity-resolution key. When the identifier carries
// an email address (a bare "a@b" or a "Name <a@b>" form), the email substring is the identity that
// matters, so we extract and lowercase it; "Name <a@b>" and "a@b" then collapse to the same key. A
// display-name-only identifier (no email present) is just trimmed + lowercased as-is. This only
// improves stability of the one-way handle; it never relaxes the privacy guarantee (the raw value is
// still consumed here and only its digest survives).
export function normalizeParticipantIdentifier(raw: string): string {
  const angled = raw.match(/<([^>]+)>/);
  const candidate = angled ? angled[1]! : raw;
  const trimmed = candidate.trim().toLowerCase();
  // Treat it as an email only when the (possibly de-angled) candidate looks like one.
  if (/^[^\s@]+@[^\s@]+$/.test(trimmed)) return trimmed;
  return raw.trim().toLowerCase();
}

// Decode a single RFC-2047 encoded-word (e.g. "=?UTF-8?Q?Jane=20Doe?=") when it is well-contained
// and uses the Q (quoted-printable) or B (base64) encoding over a charset we can render as UTF-8.
// Returns undefined when the token is not a clean single encoded-word we can decode, so the caller
// falls back to the email rather than ever surfacing the literal "=?...?=" marker or mojibake. This
// is a deliberately small, self-contained decoder: it never reaches out and never throws.
function decodeEncodedWord(token: string): string | undefined {
  const match = token.match(/^=\?([^?]+)\?([BbQq])\?([^?]*)\?=$/);
  if (!match) return undefined;
  const charset = match[1]!.toLowerCase();
  const encoding = match[2]!.toUpperCase();
  const payload = match[3]!;
  // Limit to charsets Buffer can render directly; anything exotic falls back to the email.
  if (charset !== "utf-8" && charset !== "us-ascii" && charset !== "ascii") {
    return undefined;
  }
  try {
    if (encoding === "B") {
      const decoded = Buffer.from(payload, "base64").toString("utf8");
      return decoded.length > 0 ? decoded : undefined;
    }
    // Q encoding: '_' is a space, '=XX' is a hex byte. Decode the hex bytes as one buffer so a
    // multi-byte UTF-8 sequence reassembles correctly.
    const withSpaces = payload.replace(/_/g, " ");
    const bytes: number[] = [];
    for (let i = 0; i < withSpaces.length; i += 1) {
      const ch = withSpaces[i]!;
      if (ch === "=" && i + 2 < withSpaces.length) {
        const hex = withSpaces.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16));
          i += 2;
          continue;
        }
      }
      bytes.push(ch.charCodeAt(0));
    }
    const decoded = Buffer.from(bytes).toString("utf8");
    // A decode that still contains the encoded-word marker (or a U+FFFD replacement) is not clean.
    if (decoded.includes("=?") || decoded.includes("�")) return undefined;
    return decoded.length > 0 ? decoded : undefined;
  } catch {
    return undefined;
  }
}

// Extract a per-person DISPLAY LABEL from the same raw "Name <email>" identifier the builders
// already consume (the participant display-label carve-out, database rules section 3, founder
// decision 2026-06-04). Scope is strict: the returned value is ONLY the display-name token or the
// email token from the identifier, never a raw body / subject. Rules:
//   "Jane Doe <jane@acme.com>"  -> "Jane Doe"      (display-name token, angle-stripped, unquoted)
//   '"Doe, Jane" <jane@acme.com>' -> "Doe, Jane"   (quoted comma name, surrounding quotes stripped)
//   "jane@acme.com"             -> "jane@acme.com" (bare address: the email IS the label)
//   "" / whitespace / null      -> undefined       (callers omit the field)
// An RFC-2047 encoded-word display name is decoded when a small well-contained decoder can; if not,
// it falls back to the email rather than ever returning the literal "=?UTF-8?...?=" or mojibake. A
// display-name slot that is itself the email returns the email (does not double).
export function extractParticipantLabel(
  raw: string | null | undefined,
): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;

  const angled = trimmed.match(/<([^>]+)>/);
  if (angled) {
    const email = angled[1]!.trim();
    // The portion before the angle brackets is the display-name slot.
    const namePart = trimmed.slice(0, trimmed.indexOf("<")).trim();
    // Strip a single pair of surrounding quotes (a quoted comma name: "Doe, Jane").
    const unquoted = namePart.replace(/^"(.*)"$/, "$1").trim();
    if (unquoted.length === 0) {
      // No usable name slot: the email is the label.
      return email.length > 0 ? email : undefined;
    }
    // A name slot that is itself the email: return the email once (do not double).
    if (unquoted.toLowerCase() === email.toLowerCase()) {
      return email.length > 0 ? email : undefined;
    }
    // An RFC-2047 encoded-word name: decode it, else fall back to the email (never mojibake).
    if (/^=\?[^?]+\?[BbQq]\?[^?]*\?=$/.test(unquoted)) {
      const decoded = decodeEncodedWord(unquoted);
      if (decoded) return decoded;
      return email.length > 0 ? email : undefined;
    }
    return unquoted;
  }

  // No angle brackets: the whole identifier is the label (a bare email or a display-name-only form).
  // Strip a single pair of surrounding quotes for symmetry with the angled quoted-name case.
  return trimmed.replace(/^"(.*)"$/, "$1").trim() || undefined;
}

// Normalize a display name for use as a merge key: trim, collapse internal whitespace to a single
// space, casefold (lowercase), and strip surrounding punctuation (quotes / commas / dots). So
// "  Doe,  Jane  " and '"doe, jane"' and "Doe,Jane" agree only modulo whitespace/case/edge
// punctuation, NOT on internal structure. The result is a derived merge token, never surfaced as a
// label (the rendered label stays the verbatim display label). Returns "" for an empty input.
function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    // Strip surrounding punctuation (quotes, commas, periods, semicolons, surrounding angle/space).
    .replace(/^[\s"'`.,;]+/, "")
    .replace(/[\s"'`.,;]+$/, "")
    .trim();
}

// CLEARLY-AUTOMATED local-part patterns. A sender whose email local-part matches one of these (or a
// "+"-tagged list address, or a "via" relay name) is a non-person automated / no-reply sender and
// must NEVER merge with anything: it gets its own handle-keyed bucket and is excluded from the human
// ranking (database.md section 3 person-merge; IDENTITY_LABELS_FOLLOWUP.md Phase 2 case 1).
// DELIBERATELY NOT INCLUDED: ambiguous human aliases (support, help, info, hello, team). At a small
// business (the target segment) these are common REAL-PERSON shared inboxes, so excluding them would
// wrongly drop a real top contact from "who emails me most". Only unambiguous machine senders below.
const BULK_LOCALPARTS: ReadonlySet<string> = new Set([
  "noreply",
  "no-reply",
  "donotreply",
  "do-not-reply",
  "notification",
  "notifications",
  "notify",
  "mailer-daemon",
  "bounce",
  "postmaster",
]);

// Pull the email substring out of a raw identifier (the angle-addressed form, or a bare email), else
// undefined. Mirrors normalizeParticipantIdentifier's email extraction so bulk detection sees the
// same email the handle is keyed on.
function emailOf(raw: string): string | undefined {
  const angled = raw.match(/<([^>]+)>/);
  const candidate = (angled ? angled[1]! : raw).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+$/.test(candidate) ? candidate : undefined;
}

// True when a raw identifier (or its extracted display label) names a clearly-automated / no-reply
// sender that must never be a merge target. Checks the email local-part against BULK_LOCALPARTS, a
// "+"-tagged list address (local part contains "+"), and a "via" relay token in the label
// (e.g. "GitHub via noreply" / "Acme via ..."). A "+"-tagged local-part (e.g. "bounce+123") is bulk
// regardless of its base, so the "+" check comes first.
function looksBulk(raw: string, label: string | undefined): boolean {
  const email = emailOf(raw);
  if (email) {
    const local = email.slice(0, email.indexOf("@"));
    if (local.includes("+")) return true; // a "+"-tagged list / plus-addressed sender.
    if (BULK_LOCALPARTS.has(local)) return true;
  }
  // A "via" relay name (GitHub / Linear style "<App> via <relay>") is a bulk relay, not a person.
  if (label && /\bvia\b/i.test(label)) return true;
  return false;
}

// Derive the per-person MERGE KEY for an activity-graph edge from the raw identifier and its opaque
// handle (the participant-merge of IDENTITY_LABELS_FOLLOWUP.md Phase 2). Address-anchored,
// bulk-excluded, and CONSERVATIVE: when in doubt it does NOT merge (falls to the handle bucket).
//
// Three cases, in order:
//   1. BULK / role / no-reply (looksBulk) -> { personKey: handle, isBulk: true }. NEVER merges with
//      anything (its key is its own opaque handle) and is excluded from the human ranking. So a
//      "GitHub <notifications@github.com>" and a "noreply@x.com" each stay their own bucket and never
//      collapse into one fabricated notification super-contact.
//   2. CLEAN NAME present (the extracted label is a real display name: not bulk, not empty, and NOT
//      just the email) -> { personKey: "name:" + normalizeName(label), isBulk: false }. This MERGES
//      two DIFFERENT addresses that share one clean name into one ranked person.
//      KNOWN, ACCEPTED LIMIT: two DISTINCT people who share a name (two "John Smith"s) WILL merge
//      under this case. That is the demo-segment trade-off the design accepts (a small founder inbox
//      rarely has two same-name humans; a fabricated notification super-contact is the worse error,
//      and case 1 prevents that). Address-anchored disambiguation is deferred (FOLLOWUP Phase 2).
//   3. NO clean name (the label is the bare email or null) -> { personKey: "handle:" + handle,
//      isBulk: false }. No corroborating merge signal, so the row stays its OWN bucket, keyed on the
//      email-stable handle (never merges on the email alone, never under-merges a named person).
//
// The "name:" / "handle:" prefixes keep the two keyspaces disjoint so a normalized name can never
// collide with a hex handle. The raw value is consumed here and dropped; only the derived key (a
// normalized name token or the opaque handle) survives (database rules section 2/3).
export function deriveMergeKey(
  raw: string | null | undefined,
  handle: string,
): { personKey: string; isBulk: boolean } {
  const rawStr = (raw ?? "").trim();
  const label = extractParticipantLabel(rawStr);

  // Case 1: bulk / role / no-reply -> its own handle bucket, flagged bulk, never a merge target.
  if (looksBulk(rawStr, label)) {
    return { personKey: handle, isBulk: true };
  }

  // Case 2: a clean display name (not the bare email) -> merge on the normalized name.
  const email = emailOf(rawStr);
  const isBareEmailLabel =
    label !== undefined &&
    email !== undefined &&
    label.trim().toLowerCase() === email;
  if (label !== undefined && label.length > 0 && !isBareEmailLabel) {
    const norm = normalizeName(label);
    if (norm.length > 0) return { personKey: `name:${norm}`, isBulk: false };
  }

  // Case 3: no clean name (bare email or null label) -> keep the email-stable handle bucket.
  return { personKey: `handle:${handle}`, isBulk: false };
}

// Build an opaque participants handle from a set of raw participant identifiers (email addresses or
// display labels). Each identifier is normalized to its email substring when present (so display
// names and bare emails for the same person resolve to one key), then de-duplicated and sorted so
// the same participant set always yields the same hash regardless of ordering or casing. Returns
// undefined when there are no participants, so the LakeRecord field is simply omitted.
export function hashParticipants(
  participants: ReadonlyArray<string | null | undefined>,
): string | undefined {
  const normalized = Array.from(
    new Set(
      participants
        .map((value) => normalizeParticipantIdentifier(value ?? ""))
        .filter((value) => value.length > 0),
    ),
  ).sort();
  if (normalized.length === 0) return undefined;
  return createHash("sha256").update(normalized.join("\n")).digest("hex");
}

// Per-person opaque handle: sha256 over the single normalized identifier. Returns undefined when the
// raw input is blank (whitespace-only or nullish), so callers can omit the handle rather than storing
// a hash of nothing. The raw input is consumed here and only the digest is returned (database rules
// section 2, allowed durable: participant handles only, never the underlying name/address).
export function hashParticipant(raw: string | null | undefined): string | undefined {
  const n = normalizeParticipantIdentifier(raw ?? "");
  if (n.length === 0) return undefined;
  return createHash("sha256").update(n).digest("hex");
}

// True when two raw identifiers resolve to the same identity (owner-side check). Both inputs are
// normalized before comparison so "Owner <me@co.com>" and "me@co.com" match, and "ME@CO.COM" and
// "me@co.com" match. Returns false when either side normalizes to empty (database rules section 2,
// allowed durable: opaque handles for entity resolution).
export function matchesIdentity(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const na = normalizeParticipantIdentifier(a ?? "");
  const nb = normalizeParticipantIdentifier(b ?? "");
  return na.length > 0 && na === nb;
}

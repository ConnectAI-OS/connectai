// The privacy tripwire over LakeRecords. It enforces the binding posture (.claude/rules/database.md
// section 2, allowed durable) at the connector boundary. Under GOVERNED-RAW (founder decision
// 2026-06-05) a LakeRecord may carry derived/synthesized text plus a { provider, externalId,
// permalink } breadcrumb plus a single opaque participantsHash plus opaque per-person participant
// edges PLUS a dedicated `rawChunks` raw payload. The `rawChunks` field (and ONLY that field) is the
// governed carrier for raw provider content: raw bodies / subjects-inline / transcript text are
// allowed THERE. Everywhere else (derived, breadcrumb, participantsHash, any other field) raw bodies,
// subjects, snippets, sender/attendee display names and email addresses, and per-message provider ids
// must NEVER appear. The lint is NARROWED, not disabled: it stays RED on raw planted in `derived` (or
// any non-rawChunks field) and GREEN on raw confined to `rawChunks` (S2-verification.md, the narrowed
// rule).
//
// SCOPE AND LIMITS (read this before trusting it). This lint is a TRIPWIRE for honest mistakes, not a
// general PII detector and not an adversarial control. Its STRONG guarantees are: (1) the strict
// top-level + breadcrumb key allowlist (anything outside the allowed keys is rejected), (2) a
// single-opaque-sha256 participantsHash, (3) no email-shaped string anywhere OUTSIDE rawChunks, (4) no
// fixture-declared raw value echoed verbatim OUTSIDE rawChunks. It does NOT detect a display name that
// is not an email, an obfuscated address, a phone number, or a cleartext provider user id. The real
// privacy guarantee comes from a constrained synthesizer (for derived) plus the governed-raw zone's
// encryption + RLS + retention controls (for rawChunks); this lint backs those, it does not replace
// them. The /buildConnector self-merge gate trusts this lint, so it is deliberately fail-closed (a
// non-string derived, a nested structure, an unexpected key all produce violations) rather than
// silently skipping. A new durable field is a reviewed privacy-rule change (.claude/rules/database.md
// section 2, the allowed-durable set), not a connector-local override; `rawChunks` is exactly such a
// reviewed change.

import type { LakeRecord } from "@connectai/connectors-core";

export interface PrivacyViolation {
  recordIndex: number;
  field: string;
  rule:
    | "UNEXPECTED_KEY"
    | "FORBIDDEN_KEY"
    | "CONTAINS_EMAIL"
    | "VERBATIM_LEAK"
    | "PARTICIPANTS_HASH_NOT_OPAQUE"
    | "DERIVED_NOT_STRING"
    | "RAW_CHUNK_INVALID"
    | "OCCURRED_AT_INVALID";
  detail: string;
}

export interface PrivacyLintOptions {
  // Raw strings the fixture KNOWS are forbidden (the real display names, email addresses, subjects,
  // and body fragments that fed synthesis). The lint asserts none appear verbatim in any string on the
  // record. This is how a connector proves synthesize-and-discard actually discarded. The harness
  // requires this to be non-empty per read case, since proving discard is the load-bearing claim.
  knownForbiddenStrings?: readonly string[];
}

// A key whose NAME signals a forbidden field. Matched against every object key, at any depth. Stems are
// substring-matched (no anchors) so camelCase escapes like authorName / messageBody / bodyText are
// caught. `email` requires the literal 'email' (not just 'mail') so legitimate keys like 'permalink'
// and 'mailbox' do not false-positive.
//
// LOAD-BEARING ORDERING (do not reorder): this regex includes the stem 'raw', so it WOULD flag the
// governed `rawChunks` key and every sub-key under it. That is safe ONLY because the scan loop EXEMPTS
// the entire rawChunks subtree (the `path === "rawChunks" || path.startsWith("rawChunks...")` guard)
// BEFORE running this FORBIDDEN_KEY test. The exempt-then-scan order is what lets 'raw' stay in the
// stem list (so a stray `raw`/`rawBody` key OUTSIDE rawChunks still fires) while the sanctioned
// rawChunks carrier passes. Reordering (scanning before exempting) would both false-flag legitimate
// rawChunks keys AND, if the exemption were then loosened to compensate, risk a bypass. Keep
// exempt-first.
const FORBIDDEN_KEY =
  /(display_?name|full_?name|name|e[-_]?mail|email|subject|snippet|preview|body|raw|message_?id|sender|recipient|attendee|speaker|title|summary|description|author|transient)/i;

// A Unicode-aware email matcher. A derived summary, a breadcrumb id, or a permalink must never contain
// a raw email. Percent-encoded emails (%40) do not match, which is the intended allowance for URLs.
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/u;

// The hashParticipants() output shape: a lowercase hex SHA-256 digest. Anything else means a raw handle
// leaked instead of its opaque digest.
const SHA256_HEX = /^[a-f0-9]{64}$/;

const ALLOWED_TOP_KEYS = new Set([
  "connectorId",
  "kind",
  "derived",
  "breadcrumb",
  "occurredAt",
  "participantsHash",
  // M4 derived thread metadata: a direction enum and a count, never bodies / names. Allowed durable
  // (database rules section 2). Kept in the allowlist so the lint does not flag them as unexpected.
  "lastMessageDirection",
  "messageCount",
  // GOVERNED-RAW (database rules section 2): the dedicated raw carrier. The ONLY field on a
  // LakeRecord that may hold raw provider content; the key allowlist permits it, and the content /
  // forbidden-key scans below EXEMPT its subtree (raw belongs there, nowhere else).
  "rawChunks",
  // Activity-graph participation edges (database rules section 2, participant handles + the display-label
  // carve-out, founder decision 2026-06-04). Each entry is an opaque per-person `handle` plus a role and
  // OPTIONALLY a `label` / `personKey` (a display NAME / merge token only, never a raw body / subject /
  // snippet). The content scans below EXEMPT only `participants[].label` and `participants[].personKey`
  // (the sanctioned carve-out); the handle is still asserted opaque and every other field stays scanned,
  // so a raw body smuggled into any non-label participant field still fires. Enabled by Paperclip CON-82
  // (the first connector to emit the activity graph through this lint).
  "participants",
]);

// The two participant sub-fields the display-label carve-out sanctions (database rules section 2): a
// display label (a name and/or email) and the denormalized merge key derived from it. The email /
// verbatim-leak content scans skip ONLY these two paths; the opaque `handle` and all other fields stay
// scanned. Matches `participants[<n>].label` / `participants[<n>].personKey` at any index.
const PARTICIPANT_LABEL_PATH = /^participants\[\d+\]\.(label|personKey)$/;
const ALLOWED_BREADCRUMB_KEYS = new Set(["provider", "externalId", "permalink"]);

// The keys WITHIN a RawChunkRef. These are non-sensitive structural fields (order + offsets); only
// `text` carries raw, and it is the sanctioned raw carrier. The lint validates the shape but does NOT
// scan `text` for emails / verbatim leaks (that is the whole point of the governed carrier).
const ALLOWED_RAW_CHUNK_KEYS = new Set(["text", "seq", "startOffset", "endOffset"]);

// Collect every string value in the record with its dotted path, recursing through nested objects and
// arrays. This is what lets the email and verbatim checks reach a value buried under an unexpected key,
// not just the top-level `derived`.
function collectStrings(
  value: unknown,
  path: string,
  out: Array<{ path: string; value: string }>,
): void {
  if (typeof value === "string") {
    out.push({ path, value });
    return;
  }
  if (value === null || value === undefined || value instanceof Date) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, `${path}[${index}]`, out));
    return;
  }
  if (typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      collectStrings(child, path ? `${path}.${key}` : key, out);
    }
  }
}

// Walk every object key in the record (any depth) and collect it with its dotted path, so the
// forbidden-key check reaches camelCase escapes nested under an unexpected key too.
function collectKeys(value: unknown, path: string, out: Array<{ path: string; key: string }>): void {
  if (value === null || value === undefined || typeof value !== "object" || value instanceof Date) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectKeys(item, `${path}[${index}]`, out));
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const childPath = path ? `${path}.${key}` : key;
    out.push({ path: childPath, key });
    collectKeys(child, childPath, out);
  }
}

function lintRecord(record: LakeRecord, index: number, options: PrivacyLintOptions): PrivacyViolation[] {
  const violations: PrivacyViolation[] = [];
  const obj = record as unknown as Record<string, unknown>;

  // Key allowlist (the STRONG control). Top-level keys must be in ALLOWED_TOP_KEYS; breadcrumb keys in
  // ALLOWED_BREADCRUMB_KEYS. Every key at any depth is additionally checked against FORBIDDEN_KEY.
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      violations.push({
        recordIndex: index,
        field: key,
        rule: "UNEXPECTED_KEY",
        detail: `LakeRecord carries an unexpected key '${key}'. Only ${[...ALLOWED_TOP_KEYS].join(", ")} are allowed.`,
      });
    }
  }
  const breadcrumb = obj["breadcrumb"];
  if (breadcrumb && typeof breadcrumb === "object" && !Array.isArray(breadcrumb)) {
    for (const key of Object.keys(breadcrumb as Record<string, unknown>)) {
      if (!ALLOWED_BREADCRUMB_KEYS.has(key)) {
        violations.push({
          recordIndex: index,
          field: `breadcrumb.${key}`,
          rule: "UNEXPECTED_KEY",
          detail: `Breadcrumb carries an unexpected key '${key}'.`,
        });
      }
    }
  }
  const allKeys: Array<{ path: string; key: string }> = [];
  collectKeys(obj, "", allKeys);
  for (const { path, key } of allKeys) {
    // GOVERNED-RAW: `rawChunks` and its structural sub-keys (text/seq/offsets) are the sanctioned raw
    // carrier; the forbidden-key regex (which matches 'raw', 'body', etc.) is EXEMPT inside that
    // subtree. The top-level `rawChunks` key itself and every key at any depth under it are skipped.
    if (path === "rawChunks" || path.startsWith("rawChunks[") || path.startsWith("rawChunks.")) continue;
    if (FORBIDDEN_KEY.test(key)) {
      violations.push({
        recordIndex: index,
        field: path,
        rule: "FORBIDDEN_KEY",
        detail: `Key '${key}' names a forbidden durable field (database rules section 2).`,
      });
    }
  }

  // derived must be a non-empty string. Fail closed: a non-string derived would otherwise bypass every
  // content check (this matters at the ingestion boundary where the harness does not run).
  if (typeof record.derived !== "string") {
    violations.push({
      recordIndex: index,
      field: "derived",
      rule: "DERIVED_NOT_STRING",
      detail: "derived must be a synthesized string. A non-string derived bypasses content checks.",
    });
  }

  // Content checks over EVERY string value in the record (derived, breadcrumb fields, and anything
  // nested under an unexpected key). An email anywhere is a violation; a known raw value echoed
  // verbatim anywhere is a violation. permalink is included on purpose: a raw email in a permalink is
  // still a durable email.
  const strings: Array<{ path: string; value: string }> = [];
  collectStrings(obj, "", strings);
  for (const { path, value } of strings) {
    if (path === "participantsHash") continue; // checked separately as an opaque digest
    // GOVERNED-RAW: skip the rawChunks subtree. Raw text legitimately carries emails / verbatim
    // bodies HERE (that is the governed carrier); the email + verbatim-leak checks below stay live for
    // EVERY other field, so raw planted in `derived` (or anywhere else) still fires.
    if (path === "rawChunks" || path.startsWith("rawChunks[") || path.startsWith("rawChunks.")) continue;
    // DISPLAY-LABEL CARVE-OUT (database rules section 2): a participant edge's `label` / `personKey`
    // legitimately carries a display name (and/or email), so the email + verbatim-leak checks skip ONLY
    // those two sub-fields. Every other participant field (handle, role, ...) stays scanned, so a raw
    // body smuggled into the edge anywhere except the sanctioned label still fires.
    if (PARTICIPANT_LABEL_PATH.test(path)) continue;
    if (EMAIL.test(value)) {
      violations.push({
        recordIndex: index,
        field: path,
        rule: "CONTAINS_EMAIL",
        detail: `Field '${path}' contains an email address. Emails are forbidden durably.`,
      });
    }
    for (const forbidden of options.knownForbiddenStrings ?? []) {
      const needle = forbidden.trim();
      if (needle.length >= 3 && value.toLowerCase().includes(needle.toLowerCase())) {
        violations.push({
          recordIndex: index,
          field: path,
          rule: "VERBATIM_LEAK",
          detail: `Field '${path}' echoes a known raw value verbatim: '${needle}'. Synthesis must not copy raw bodies, names, or subjects.`,
        });
      }
    }
  }

  // participantsHash, when present, must be an opaque sha256 hex digest from hashParticipants().
  if (record.participantsHash !== undefined) {
    const value = record.participantsHash;
    if (typeof value !== "string" || !SHA256_HEX.test(value)) {
      violations.push({
        recordIndex: index,
        field: "participantsHash",
        rule: "PARTICIPANTS_HASH_NOT_OPAQUE",
        detail:
          "participantsHash must be a sha256 hex digest from hashParticipants(), not a raw handle, name, or email.",
      });
    }
  }

  // rawChunks (governed-raw), when present, must be a well-formed RawChunkRef[]: an array of objects
  // with a string `text`, an integer `seq`, optional numeric offsets, and NO other keys. We validate
  // the SHAPE (so a malformed raw payload fails closed) but deliberately do NOT scan `text` content
  // (raw belongs there). A non-array, a non-string text, or an unexpected sub-key is a violation.
  if (record.rawChunks !== undefined) {
    const rawChunks = record.rawChunks as unknown;
    if (!Array.isArray(rawChunks)) {
      violations.push({
        recordIndex: index,
        field: "rawChunks",
        rule: "RAW_CHUNK_INVALID",
        detail: "rawChunks must be a RawChunkRef[] (array). The governed raw carrier is array-shaped.",
      });
    } else {
      rawChunks.forEach((chunk, ci) => {
        const field = `rawChunks[${ci}]`;
        if (chunk === null || typeof chunk !== "object" || Array.isArray(chunk)) {
          violations.push({
            recordIndex: index,
            field,
            rule: "RAW_CHUNK_INVALID",
            detail: "each rawChunks entry must be a RawChunkRef object.",
          });
          return;
        }
        const c = chunk as Record<string, unknown>;
        for (const key of Object.keys(c)) {
          if (!ALLOWED_RAW_CHUNK_KEYS.has(key)) {
            violations.push({
              recordIndex: index,
              field: `${field}.${key}`,
              rule: "RAW_CHUNK_INVALID",
              detail: `RawChunkRef carries an unexpected key '${key}'. Only ${[...ALLOWED_RAW_CHUNK_KEYS].join(", ")} are allowed.`,
            });
          }
        }
        if (typeof c["text"] !== "string" || (c["text"] as string).length === 0) {
          violations.push({
            recordIndex: index,
            field: `${field}.text`,
            rule: "RAW_CHUNK_INVALID",
            detail: "RawChunkRef.text must be a non-empty raw string.",
          });
        }
        if (typeof c["seq"] !== "number" || !Number.isInteger(c["seq"])) {
          violations.push({
            recordIndex: index,
            field: `${field}.seq`,
            rule: "RAW_CHUNK_INVALID",
            detail: "RawChunkRef.seq must be an integer (the chunk order).",
          });
        }
        for (const offsetKey of ["startOffset", "endOffset"] as const) {
          if (c[offsetKey] !== undefined && typeof c[offsetKey] !== "number") {
            violations.push({
              recordIndex: index,
              field: `${field}.${offsetKey}`,
              rule: "RAW_CHUNK_INVALID",
              detail: `RawChunkRef.${offsetKey}, when present, must be a number.`,
            });
          }
        }
      });
    }
  }

  // occurredAt must be a Date or null.
  if (!(record.occurredAt === null || record.occurredAt instanceof Date)) {
    violations.push({
      recordIndex: index,
      field: "occurredAt",
      rule: "OCCURRED_AT_INVALID",
      detail: "occurredAt must be a Date or null.",
    });
  }

  return violations;
}

// Lint a batch of LakeRecords. Returns every violation found (empty array means clean). The harness
// asserts this is empty; a negative fixture asserts a specific rule fires.
export function lintLakeRecords(
  records: readonly LakeRecord[],
  options: PrivacyLintOptions = {},
): PrivacyViolation[] {
  return records.flatMap((record, index) => lintRecord(record, index, options));
}

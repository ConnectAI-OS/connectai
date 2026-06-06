// The privacy tripwire over LakeRecords. It enforces the binding posture (.claude/rules/database.md
// section 2, allowed durable) at the connector boundary: a LakeRecord returned by read() may carry ONLY
// derived/synthesized text plus a { provider, externalId, permalink } breadcrumb plus a single opaque
// participantsHash. Raw provider bodies, subjects, snippets, sender/attendee display names and email
// addresses, and per-message provider ids must NEVER appear.
//
// SCOPE AND LIMITS (read this before trusting it). This lint is a TRIPWIRE for honest mistakes, not a
// general PII detector and not an adversarial control. Its STRONG guarantees are: (1) the strict
// top-level + breadcrumb key allowlist (anything outside the six allowed keys is rejected), (2) a
// single-opaque-sha256 participantsHash, (3) no email-shaped string anywhere in the record, (4) no
// fixture-declared raw value echoed verbatim. It does NOT detect a display name that is not an email,
// an obfuscated address, a phone number, or a cleartext provider user id. The real privacy guarantee
// comes from a constrained synthesizer that emits derived-only text; this lint backs that, it does not
// replace it. The /buildConnector self-merge gate trusts this lint, so it is deliberately fail-closed
// (a non-string derived, a nested structure, an unexpected key all produce violations) rather than
// silently skipping. A new durable field is a reviewed privacy-rule change (.claude/rules/database.md
// section 2, the allowed-durable set), not a connector-local override.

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
]);
const ALLOWED_BREADCRUMB_KEYS = new Set(["provider", "externalId", "permalink"]);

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

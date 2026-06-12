// GOVERNED-RAW live-write posture (DEFAULT ON, opt-out kill-switch).
//
// Governed-raw is the DEFAULT substrate (founder decision: raw is the default, not derived). Every
// live ingest writes the durable-raw path (LakeRecord.rawChunks -> Chunk.rawText + an embedding over
// raw), and retrieval is raw-based. This flag is an OPT-OUT kill-switch for operations / rollback,
// not an opt-in: governed-raw is enabled unless an operator explicitly disables it.
//
// PROD PRECONDITION (ops, not a code default): the governed-raw zone must be encrypted at rest with
// key separation (.claude/rules/database.md sections 5 and 7) BEFORE non-founder / external live
// accounts are onboarded, since durable raw bodies (and plaintext ANN vectors over them) concentrate
// the most sensitive data. Plaintext durable raw at rest is acceptable ONLY for founder-only
// dogfooding (CEO refinement, CON-12). The kill-switch below exists so an operator can disable raw
// writes if needed (e.g. an incident), not as the normal path.
//
// AT-REST ATTESTATION (CON-12, the §5/§7 GA gate): because Chunk.rawText is FTS-searched and
// Embedding.vector is ANN-searched, application-level column encryption is a documented DEFERRED
// upgrade (it breaks lexical/vector retrieval and is bounded by the plaintext vectors anyway,
// database.md §5/§7). The GA gate is therefore satisfied at the STORAGE layer: the governed-raw
// Postgres is encrypted at rest with a customer-managed key, key-separated from app credentials
// (which are vault-only, never in the DB). The provisioning mechanism + runbook live in
// planning/specs/governed-raw-encryption-at-rest/DESIGN.md. atRestEncryptionAttested() is the
// operator's machine-checkable attestation that this provisioning is in place; it is the load-bearing
// flag the future "onboard a non-founder onto live accounts" gate consumes
// (governedRawSafeForNonFounderLiveAccounts() below). It is deliberately NOT a hard prod boot block:
// blocking prod outright would break the blessed founder-only dogfooding posture.
//
// KILL-SWITCH: set COBRAIN_GOVERNED_RAW to "0" / "false" / "off" (case-insensitive) to DISABLE the
// live durable-raw write (the loop falls back to derived-only). Absent / unset / anything else keeps
// governed-raw ON (the default). No em dashes (CLAUDE.md); use commas, colons, periods, parentheses.

/**
 * Whether the governed-raw live durable-write path is enabled. DEFAULT ON.
 *
 * Returns false ONLY when `process.env.COBRAIN_GOVERNED_RAW` is an explicit disable value
 * ("0" / "false" / "off", case-insensitive, trimmed). Absent / unset / "1" / "true" / anything else
 * returns true. Governed-raw is the default substrate; this is an opt-out kill-switch.
 */
export function governedRawEnabled(): boolean {
  const raw = process.env["COBRAIN_GOVERNED_RAW"];
  if (typeof raw !== "string") return true;
  const v = raw.trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off");
}

/**
 * Whether the operator has ATTESTED that the governed-raw zone is encrypted at rest with key
 * separation (the .claude/rules/database.md §5/§7 GA gate; mechanism + runbook in
 * planning/specs/governed-raw-encryption-at-rest/DESIGN.md). FAIL-CLOSED: returns true ONLY when
 * `process.env.COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED` is an explicit affirmative ("1" / "true" / "on" /
 * "yes", case-insensitive, trimmed). Absent / unset / anything else returns false (un-attested).
 *
 * This is an OPT-IN affirmation, the inverse polarity of the governedRawEnabled() opt-out kill-switch,
 * precisely because plaintext-at-rest must never be assumed safe by default. An operator sets this only
 * after the encrypted, key-separated governed-raw Postgres is actually provisioned per the DESIGN doc.
 */
export function atRestEncryptionAttested(): boolean {
  const raw = process.env["COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED"];
  if (typeof raw !== "string") return false;
  const v = raw.trim().toLowerCase();
  return v === "1" || v === "true" || v === "on" || v === "yes";
}

/**
 * Whether the current posture is safe to onboard a NON-FOUNDER / external owner onto LIVE accounts,
 * with respect to governed-raw plaintext-at-rest (CON-12, CEO refinement #2).
 *
 * Safe iff EITHER durable-raw writes are disabled (no plaintext raw is persisted at all) OR the
 * operator has attested at-rest encryption with key separation is provisioned. This is the reusable
 * enforcement predicate the future non-founder-onboarding path MUST gate on (it is the code embodiment
 * of the first-class CON-12 blocker the CEO required on that milestone). Founder-only dogfooding does
 * not call this gate, so plaintext-at-rest stays acceptable there.
 */
export function governedRawSafeForNonFounderLiveAccounts(): boolean {
  return !governedRawEnabled() || atRestEncryptionAttested();
}

/**
 * One-line human-readable description of the current governed-raw at-rest posture, for boot-time
 * logging / observability. Does not read any new env beyond the two flags above.
 */
export function describeGovernedRawAtRestPosture(): string {
  if (!governedRawEnabled()) {
    return "governed-raw durable-raw writes DISABLED (kill-switch): no plaintext raw persisted; at-rest gate N/A";
  }
  return atRestEncryptionAttested()
    ? "governed-raw ON; at-rest encryption ATTESTED (database.md §5/§7): safe for non-founder live accounts"
    : "governed-raw ON; at-rest encryption NOT attested: PLAINTEXT raw at rest, acceptable for FOUNDER-ONLY dogfooding (CON-12). Do NOT onboard non-founder/external live accounts until COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED is set per planning/specs/governed-raw-encryption-at-rest/DESIGN.md";
}

// GOVERNED-RAW live-write feature flag (fail-closed).
//
// The governed-raw durable-write capability (LakeRecord.rawChunks -> Chunk.rawText + an embedding
// over raw) is wired into the PRODUCTION loop, but it stays OFF by default. The reason is a hard
// precondition, not a code gap: the governed-raw zone must be encrypted at rest with key separation
// (.claude/rules/database.md sections 5 and 7) BEFORE any durable raw is written in production.
// Until that PROD precondition is met, writing raw unconditionally would land plaintext raw bodies
// (and plaintext ANN vectors over them) in an un-encrypted zone.
//
// So the capability is real and activatable, not a silent no-op: the live composition root (live.ts)
// includes the embedRaw effect ONLY when this flag is true. Activation in production requires BOTH
// (a) encryption-at-rest of the raw zone (the PROD precondition) AND (b) COBRAIN_GOVERNED_RAW=1.
//
// FAIL-CLOSED: absent, empty, or any value other than "1" / "true" (case-insensitive) returns false.
// No em dashes (CLAUDE.md); use commas, colons, periods, or parentheses.

/**
 * Whether the governed-raw live durable-write path is enabled.
 *
 * Returns true ONLY when `process.env.COBRAIN_GOVERNED_RAW` is exactly "1" or "true"
 * (case-insensitive, trimmed). Absent / unset / "0" / "false" / anything else returns false. This is
 * fail-closed by design: the safe default (no durable raw write) holds unless an operator explicitly
 * opts in, and only after the encryption-at-rest PROD precondition is met.
 */
export function governedRawEnabled(): boolean {
  const raw = process.env["COBRAIN_GOVERNED_RAW"];
  if (typeof raw !== "string") return false;
  const v = raw.trim().toLowerCase();
  return v === "1" || v === "true";
}

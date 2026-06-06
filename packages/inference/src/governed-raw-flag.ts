// GOVERNED-RAW live-write posture (DEFAULT ON, opt-out kill-switch).
//
// Governed-raw is the DEFAULT substrate (founder decision: raw is the default, not derived). Every
// live ingest writes the durable-raw path (LakeRecord.rawChunks -> Chunk.rawText + an embedding over
// raw), and retrieval is raw-based. This flag is an OPT-OUT kill-switch for operations / rollback,
// not an opt-in: governed-raw is enabled unless an operator explicitly disables it.
//
// PROD PRECONDITION (ops, not a code default): the governed-raw zone must be encrypted at rest with
// key separation (.claude/rules/database.md sections 5 and 7) BEFORE real-user production go-live,
// since durable raw bodies (and plaintext ANN vectors over them) concentrate the most sensitive data.
// This is enforced at the deploy layer (the prod DB / zone must be encrypted before go-live), NOT by
// defaulting the feature off. The kill-switch below exists so an operator can disable raw writes if
// needed (e.g. an incident), not as the normal path.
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

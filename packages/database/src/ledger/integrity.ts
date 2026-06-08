// Integrity-hash helpers for the ActionLedgerEntry chain (F7).
//
// Ported from the predecessor runtime's dispatch/audit.ts (`canonicalize` +
// `sortReplacer` + `sha256`) and the repair_audit_finalize migration's chain
// formula. The predecessor version computed the chain hash inside a Postgres
// SECURITY DEFINER function over `inputHash || outputHash || ts`; connectai
// computes it in TypeScript here over the REDACTED ActionLedgerEntry row
// content. The loop is the sole writer, so a role-split DB function is not
// needed (see F7 spec, "Hash in TypeScript, not SECURITY DEFINER").
//
// The verifier (verify.ts) and the writer (append.ts) BOTH call
// `computeIntegrityHash`, so the formula is defined ONCE here and is the
// chain's byte-for-byte contract. Changing the field set or the concatenation
// order invalidates the verifier against historical rows; never silently alter
// it (F7 spec, "Hash material drift").

import { createHash } from "node:crypto";

/**
 * Canonicalize a JSON-serializable value with sorted object keys so two
 * structurally-equal payloads always hash identically. Verbatim port of the
 * predecessor `canonicalize` + `sortReplacer`. Arrays keep their order (order is
 * meaningful); object keys are sorted recursively via the replacer.
 */
export function canonicalize(v: unknown): string {
  return JSON.stringify(v, sortReplacer);
}

function sortReplacer(_k: string, v: unknown): unknown {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const out: Record<string, unknown> = {};
    const obj = v as Record<string, unknown>;
    for (const k of Object.keys(obj).sort()) out[k] = obj[k];
    return out;
  }
  return v;
}

/** SHA-256 hex digest over the UTF-8 bytes of `input`. */
export function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * The redacted, chain-covered material of one ActionLedgerEntry row. Every
 * field here is already redacted (inputSummary / bodySnapshot are the redacted
 * sentinel for comms sends per .claude/rules/database.md section 4), so the
 * chain integrity covers exactly what is durably stored, not the raw body.
 *
 * `createdAt` is the row's stored timestamp rendered ONCE as an ISO string;
 * the writer and the verifier MUST both render the SAME Date the same way so
 * the hash matches.
 */
export interface LedgerHashMaterial {
  readonly actionType: string;
  readonly inputSummary: unknown;
  readonly bodySnapshot: string | null;
  readonly outcome: string;
  /** The row's `createdAt`, rendered with `.toISOString()`. */
  readonly createdAt: Date;
}

/**
 * Compute one row's `integrityHash`.
 *
 * FORMULA (PINNED CONTRACT, do not reorder):
 *
 *   integrityHash = sha256( (prevHash ?? '') + canonicalize(material) )
 *
 * where `material` is the object below, whose KEYS are emitted by
 * `canonicalize` in SORTED order (actionType, bodySnapshot, createdAt,
 * inputSummary, outcome). The sorted-key canonicalization is what makes the
 * field ORDER in this object literal irrelevant; the SET of fields and their
 * values is the contract:
 *
 *   { actionType, bodySnapshot, createdAt: createdAt.toISOString(),
 *     inputSummary, outcome }
 *
 * `prevHash` is the prior row's `integrityHash` in the same workspace (null
 * for the chain's first row). The leading `(prevHash ?? '')` is the chain
 * link; an empty string for the genesis row matches predecessor's
 * `coalesce(prevChainHash, '')`.
 */
export function computeIntegrityHash(
  prevHash: string | null,
  material: LedgerHashMaterial,
): string {
  const canonicalMaterial = canonicalize({
    actionType: material.actionType,
    bodySnapshot: material.bodySnapshot,
    createdAt: material.createdAt.toISOString(),
    inputSummary: material.inputSummary,
    outcome: material.outcome,
  });
  return sha256((prevHash ?? "") + canonicalMaterial);
}

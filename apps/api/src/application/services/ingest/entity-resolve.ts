// Entity resolution (M1; INGESTION section 4). Resolve participants of an
// episode into DerivedEntity rows + EntityEdge co-occurrence edges, keyed on
// the OPAQUE Episode.participantsHash. Deterministic-first: the entityKey is
// derived purely from the hashed handle, never from a display name or address.
// An optional LLM-assist labels the entity kind and a generic, no-PII attribute
// set; its output is stripEmails-guarded before any write.
//
// PRIVACY (.claude/rules/database.md, load-bearing):
//   - entityKey derives from the opaque participantsHash ONLY. No PII.
//   - DerivedEntity.attributes carries NO display name and NO email address.
//     The LLM-assist is explicitly forbidden from emitting them, and every
//     attribute value is stripEmails-guarded as defense in depth.
//   - Each DerivedEntity / EntityEdge carries the thread breadcrumb so an agent
//     can re-fetch the live original; ConnectAI never stores it.
//
// SUPERSESSION: append-and-supersede on entityKey. A re-resolution of the same
// entityKey closes the prior open row (supersededAt) and links the new row via
// supersedesId, so there is at most one current (non-superseded) entity per key.

import { stripEmails } from "./gmail-synthesize.js";
import type { LakeRecord } from "@connectai/connectors-core";
import type { IngestDispatch } from "./ingest-gmail.js";

export type DerivedEntityKind =
  | "PERSON"
  | "CUSTOMER"
  | "LEAD"
  | "INVOICE"
  | "PROJECT"
  | "OTHER";

/** A resolved entity ready to persist. attributes is generic + no-PII. */
export interface EntityToPersist {
  readonly entityKey: string;
  readonly kind: DerivedEntityKind;
  readonly attributes: Record<string, unknown>;
  readonly breadcrumb: LakeRecord["breadcrumb"];
}

/**
 * Stable, deterministic entityKey from the opaque participants handle. The
 * handle is already a hash (no PII); we namespace it so different providers do
 * not collide and keep it short. NEVER incorporates a name/address.
 */
export function deriveEntityKey(provider: string, participantsHash: string): string {
  const normalized = participantsHash.trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const suffix = (hash >>> 0).toString(36);
  return `${provider.toLowerCase()}:participants:${suffix}`;
}

// The LLM-assist prompt: label the participant cluster's kind + a couple of
// GENERIC, no-PII attributes from the derived summary. It must never emit a
// name or address (the summary is already no-PII; this is the second guard).
export const ENTITY_RESOLVE_SYSTEM_PROMPT =
  "You classify the OTHER PARTY in a DERIVED email-thread summary for a company " +
  "knowledge base. Return ONLY a JSON object (no prose, no code fences): " +
  '{ "kind": one of ["PERSON","CUSTOMER","LEAD","INVOICE","PROJECT","OTHER"], ' +
  '"role": a short generic role label (e.g. "customer", "vendor", "prospect", ' +
  '"internal"), "topic": a short generic topic phrase }. ' +
  "HARD PRIVACY RULES: do NOT include any email address, personal name, company " +
  "name, or any verbatim quote. Use only generic role / topic descriptors. If " +
  "unsure, use kind OTHER. Output JUST the JSON object.";

const VALID_KINDS: ReadonlySet<string> = new Set([
  "PERSON",
  "CUSTOMER",
  "LEAD",
  "INVOICE",
  "PROJECT",
  "OTHER",
]);

/** Parse the LLM-assist output into a kind + a small no-PII attribute set. */
export function parseEntityAssist(finalText: string): {
  kind: DerivedEntityKind;
  attributes: Record<string, unknown>;
} {
  const fallback = { kind: "OTHER" as DerivedEntityKind, attributes: {} as Record<string, unknown> };
  const text = finalText.trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== "object") return fallback;
  const obj = parsed as Record<string, unknown>;
  const rawKind = typeof obj["kind"] === "string" ? (obj["kind"] as string).toUpperCase() : "OTHER";
  const kind = (VALID_KINDS.has(rawKind) ? rawKind : "OTHER") as DerivedEntityKind;

  // Keep only short, generic string attributes, each stripEmails-guarded. Drop
  // anything that is not a small string (defense against a verbose / leaky model).
  const attributes: Record<string, unknown> = {};
  for (const key of ["role", "topic"]) {
    const value = obj[key];
    if (typeof value === "string" && value.trim().length > 0 && value.length <= 120) {
      attributes[key] = stripEmails(value).trim();
    }
  }
  return { kind, attributes };
}

/**
 * Resolve the (single, opaque) participant cluster of an episode into one
 * DerivedEntity to persist. Deterministic entityKey; optional LLM-assist for
 * kind + attributes. Returns null when the record carries no participantsHash
 * (nothing to resolve). The model call failing degrades to kind OTHER, no
 * attributes (resolution still proceeds; never blocks ingest).
 */
export async function resolveEntities(args: {
  workspaceId: string;
  record: Pick<LakeRecord, "derived" | "breadcrumb" | "participantsHash">;
  dispatch: IngestDispatch;
  onWarn?: (message: string) => void;
}): Promise<EntityToPersist | null> {
  const { record } = args;
  const participantsHash = record.participantsHash;
  if (!participantsHash || participantsHash.trim().length === 0) return null;

  const entityKey = deriveEntityKey(record.breadcrumb.provider, participantsHash);

  let kind: DerivedEntityKind = "OTHER";
  let attributes: Record<string, unknown> = {};

  const llm = await args.dispatch({
    workspaceId: args.workspaceId,
    system: ENTITY_RESOLVE_SYSTEM_PROMPT,
    messages: [
      { role: "user", content: `Thread summary:\n${stripEmails(record.derived)}\n\nClassify the other party as JSON:` },
    ],
    kind: "synthesis",
    maxTokens: 256,
  });
  if (llm.ok) {
    const parsed = parseEntityAssist(llm.data.finalText);
    kind = parsed.kind;
    attributes = parsed.attributes;
  } else {
    args.onWarn?.(
      `entity resolve assist failed for ${record.breadcrumb.externalId}: ${llm.error.code}: ${llm.error.message}`,
    );
  }

  return {
    entityKey,
    kind,
    attributes,
    breadcrumb: record.breadcrumb,
  };
}

// The model `entityType` vocabulary -> DB `DerivedEntityKind` mapping (M2).
//
// The 8 query tools' model-facing `entityType` enum is the SPEC vocabulary
// (retrieval-tools-and-eval.md): PERSON | COMPANY | DEAL | PROJECT | TOPIC.
// The DB enum M1 actually writes (schema DerivedEntityKind; confirmed against
// apps/api/src/application/services/ingest/entity-resolve.ts, which classifies
// every resolved entity into exactly these) is:
//   PERSON | CUSTOMER | LEAD | INVOICE | PROJECT | OTHER
//
// These do NOT line up 1:1. M1 does NOT store a "DEAL" kind: a deal/opportunity
// is modeled as the OTHER-PARTY entity it concerns, i.e. a CUSTOMER (a closed /
// active account) or a LEAD (a prospect), carrying the deal-stage as a BrainFact
// on that entity. There is no "COMPANY" or "TOPIC" DB kind either. So the
// mapping fans a model kind out to the SET of DB kinds it can resolve to:
//
//   PERSON  -> [PERSON]
//   COMPANY -> [CUSTOMER, LEAD]   (a company-as-counterparty is a customer or a lead)
//   DEAL    -> [CUSTOMER, LEAD]   (a deal lives on its customer/lead entity; stage is a fact)
//   PROJECT -> [PROJECT]
//   TOPIC   -> [OTHER]            (a topical / uncategorized cluster)
//
// RULE (review focus): NEVER silently drop an `entityType` filter that has no DB
// equivalent. Silently dropping would WIDEN the result set (return rows the
// caller meant to exclude), which is worse than declining. Every model kind here
// maps to at least one DB kind, so there is no silent-drop case; an unknown
// string (not in the model enum) maps to `null` and the caller DECLINES rather
// than ignoring the filter.

import { DerivedEntityKind } from "@connectai/database";

/** The model-facing entityType vocabulary (matches the tool zod enum). */
export type ModelEntityType =
  | "PERSON"
  | "COMPANY"
  | "DEAL"
  | "PROJECT"
  | "TOPIC";

const MODEL_TO_DB: Record<ModelEntityType, DerivedEntityKind[]> = {
  PERSON: [DerivedEntityKind.PERSON],
  COMPANY: [DerivedEntityKind.CUSTOMER, DerivedEntityKind.LEAD],
  DEAL: [DerivedEntityKind.CUSTOMER, DerivedEntityKind.LEAD],
  PROJECT: [DerivedEntityKind.PROJECT],
  TOPIC: [DerivedEntityKind.OTHER],
};

/**
 * Map a model `entityType` to the SET of DB `DerivedEntityKind`s it resolves to.
 * Returns `null` for an unrecognized value so the caller can DECLINE rather than
 * silently dropping a filter (which would widen the result). Returns `undefined`
 * for an absent filter (no entity-type narrowing requested).
 */
export function mapEntityType(
  entityType: string | undefined,
): DerivedEntityKind[] | null | undefined {
  if (entityType === undefined) return undefined;
  const mapped = MODEL_TO_DB[entityType as ModelEntityType];
  return mapped ?? null;
}

/** A human-readable description of the mapping, surfaced in a decline message. */
export const ENTITY_TYPE_MAP_NOTE =
  "entityType maps PERSON->PERSON, COMPANY/DEAL->CUSTOMER|LEAD, PROJECT->PROJECT, TOPIC->OTHER";

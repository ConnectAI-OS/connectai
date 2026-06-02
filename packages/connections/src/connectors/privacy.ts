// Privacy helpers shared by the connectors (database rules section 2 / section 3).
//
// participantsHash: an opaque, stable handle over participant identities for entity resolution. It
// is a one-way SHA-256 digest of the normalized, sorted participant set, so the durable record can
// correlate episodes by participant WITHOUT ever storing a display name or email address. The raw
// inputs are consumed here and never returned.

import { createHash } from "node:crypto";

// Build an opaque participants handle from a set of raw participant identifiers (email addresses or
// display labels). Inputs are normalized (trim + lowercase), de-duplicated, and sorted so the same
// participant set always yields the same hash regardless of ordering or casing. Returns undefined
// when there are no participants, so the LakeRecord field is simply omitted.
export function hashParticipants(
  participants: ReadonlyArray<string | null | undefined>,
): string | undefined {
  const normalized = Array.from(
    new Set(
      participants
        .map((value) => (value ?? "").trim().toLowerCase())
        .filter((value) => value.length > 0),
    ),
  ).sort();
  if (normalized.length === 0) return undefined;
  return createHash("sha256").update(normalized.join("\n")).digest("hex");
}

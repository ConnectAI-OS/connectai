// Privacy helpers shared by the connectors (database rules section 2 / section 3).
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
function normalizeParticipantIdentifier(raw: string): string {
  const angled = raw.match(/<([^>]+)>/);
  const candidate = angled ? angled[1]! : raw;
  const trimmed = candidate.trim().toLowerCase();
  // Treat it as an email only when the (possibly de-angled) candidate looks like one.
  if (/^[^\s@]+@[^\s@]+$/.test(trimmed)) return trimmed;
  return raw.trim().toLowerCase();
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

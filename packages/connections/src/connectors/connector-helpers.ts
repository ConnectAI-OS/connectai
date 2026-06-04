// Small shared helpers for the F5 connectors (Gmail + Calendar). Extracted to kill the duplicated
// scope-normalization and the refresh-probe -> ACTION_REQUIRED / HEALTHY healthCheck tail that both
// connectors' capabilities() / healthCheck() carried verbatim.

import { ok, type AppResult } from "@connectai/result";
import type {
  ConnectionStatus,
  ParticipantRef,
  ParticipantRole,
} from "@connectai/connectors-core";
import { hashParticipant, matchesIdentity } from "./privacy.js";

// Normalize a granted-scopes input into a string[]. Accepts either a space-delimited string (the raw
// OAuth `scope` claim) or an already-split readonly array. Falls back to the connector's required
// scopes when nothing was granted/recorded.
export function normalizeGrantedScopes(
  grantedScopes: string | readonly string[] | undefined,
  fallback: readonly string[],
): string[] {
  if (grantedScopes === undefined) return [...fallback];
  return typeof grantedScopes === "string"
    ? grantedScopes.split(/\s+/).filter(Boolean)
    : [...grantedScopes];
}

// Map a token-refresh probe to a ConnectionStatus: a successful refresh is HEALTHY; a failure is the
// canonical re-auth signal (expired / revoked / invalid_grant) surfaced as ACTION_REQUIRED, never a
// thrown error and never ERROR. `label` names the provider in the reason string.
export async function refreshProbeToStatus(
  refreshProbe: () => Promise<AppResult<string>>,
  label: string,
): Promise<AppResult<ConnectionStatus>> {
  const refreshed = await refreshProbe();
  if (refreshed.ok) return ok({ state: "HEALTHY" });
  return ok({
    state: "ACTION_REQUIRED",
    reason: `${label} token refresh failed (${refreshed.error.code}); re-authorize the connection.`,
  });
}

// A thread message carrying ONLY the transient raw participant headers this helper consumes. The
// raw From / To / Cc values are PII: they feed hashParticipant / matchesIdentity here and never reach
// a LakeRecord (database rules section 2).
export type ParticipantSourceMessage = {
  transientFrom?: string | null;
  transientTo?: string[];
  transientCc?: string[];
};

// Role precedence for de-duplication: a person seen in several roles across the thread's messages is
// kept at the highest-precedence role. ORIGINATOR (sender) outranks RECIPIENT, which outranks the
// generic PARTICIPANT.
// MENTIONED / REACTOR are reserved for other connectors (Slack / Notion); Gmail never emits them.
const ROLE_PRECEDENCE: Record<ParticipantRole, number> = {
  ORIGINATOR: 3,
  RECIPIENT: 2,
  PARTICIPANT: 1,
  MENTIONED: 0,
  REACTOR: 0,
};

// Deterministic, total order over ParticipantRefs by their opaque handle (ascending). Shared by both
// builders so callers (and tests) see a stable order and the two paths cannot drift on sort key.
function sortByHandle(a: ParticipantRef, b: ParticipantRef): number {
  return a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0;
}

// The shared dedupe/precedence kernel for both builders. Hashes `raw` to an opaque handle (skips when
// it hashes to undefined: blank / whitespace), computes isOwnerSide via matchesIdentity when an owner
// identity is supplied (else false), builds the ParticipantRef, and on a handle collision keeps the
// higher-precedence role (ROLE_PRECEDENCE; a `>=` tie keeps the FIRST-seen ref).
//
// The Gmail cc concern flows through `opts.rawRoleTag`: when set (the cc path), the kept ref carries
// `rawRoleTag` and the entry remembers `fromCc` so the tag survives ONLY when the kept role itself
// came from a cc. The calendar path passes no opts, so no rawRoleTag is ever attached. byHandle's
// `fromCc` bookkeeping is internal and never reaches the ParticipantRef beyond the rawRoleTag itself.
function upsertByPrecedence(
  byHandle: Map<string, { ref: ParticipantRef; fromCc: boolean }>,
  raw: string | null | undefined,
  role: ParticipantRole,
  ownerIdentity: string | undefined,
  opts?: { rawRoleTag?: "cc" },
): void {
  const handle = hashParticipant(raw);
  if (handle === undefined) return; // blank / whitespace-only: skip.
  const isOwnerSide = ownerIdentity ? matchesIdentity(raw, ownerIdentity) : false;
  const existing = byHandle.get(handle);
  if (existing && ROLE_PRECEDENCE[existing.ref.role] >= ROLE_PRECEDENCE[role]) {
    // The already-kept role wins (or ties to the first seen); keep it.
    return;
  }
  const fromCc = opts?.rawRoleTag === "cc";
  const ref: ParticipantRef = {
    handle,
    role,
    isOwnerSide,
    ...(fromCc ? { rawRoleTag: "cc" } : {}),
  };
  byHandle.set(handle, { ref, fromCc });
}

// Decompose a thread's per-message From / To / Cc headers into per-person activity-graph edges.
// Pure, transport-free, and privacy-preserving: each raw identifier is hashed to an opaque handle
// (hashParticipant) and the raw value is dropped. From -> ORIGINATOR, each To -> RECIPIENT, each Cc ->
// RECIPIENT tagged rawRoleTag "cc". A person appearing in several roles across messages is deduped by
// handle, keeping the highest-precedence role (the cc rawRoleTag survives only when the KEPT role came
// from a cc). isOwnerSide is matchesIdentity(raw, ownerIdentity) when an owner identity is supplied,
// else false. Output is sorted by handle so callers (and tests) see a deterministic order.
export function buildParticipantRefs(
  messages: ReadonlyArray<ParticipantSourceMessage>,
  ownerIdentity?: string,
): ParticipantRef[] {
  // handle -> the kept ref + whether the kept role came from a cc (so we know to preserve the tag).
  const byHandle = new Map<string, { ref: ParticipantRef; fromCc: boolean }>();

  for (const message of messages) {
    upsertByPrecedence(byHandle, message.transientFrom, "ORIGINATOR", ownerIdentity);
    for (const to of message.transientTo ?? [])
      upsertByPrecedence(byHandle, to, "RECIPIENT", ownerIdentity);
    for (const cc of message.transientCc ?? [])
      upsertByPrecedence(byHandle, cc, "RECIPIENT", ownerIdentity, { rawRoleTag: "cc" });
  }

  return Array.from(byHandle.values())
    .map((entry) => entry.ref)
    .sort(sortByHandle);
}

// Decompose a calendar event's organizer + attendees into per-person activity-graph edges. Pure,
// transport-free, and privacy-preserving (mirrors buildParticipantRefs): each raw identifier is
// hashed to an opaque handle (hashParticipant) and the raw value is dropped. organizer ->
// ORIGINATOR, each attendee -> PARTICIPANT. A person who is BOTH the organizer and an attendee is
// deduped by handle, keeping the highest-precedence role (ORIGINATOR > PARTICIPANT). isOwnerSide is
// matchesIdentity(raw, ownerIdentity) when an owner identity is supplied, else false. Output is
// sorted by handle so callers (and tests) see a deterministic order (database rules section 2/3).
export function buildCalendarParticipantRefs(
  organizer: string | null,
  attendees: ReadonlyArray<string | null | undefined>,
  ownerIdentity?: string,
): ParticipantRef[] {
  // Same kernel + bookkeeping shape as buildParticipantRefs; the calendar path never passes a cc opt,
  // so fromCc stays false and no rawRoleTag is ever attached.
  const byHandle = new Map<string, { ref: ParticipantRef; fromCc: boolean }>();

  upsertByPrecedence(byHandle, organizer, "ORIGINATOR", ownerIdentity);
  for (const attendee of attendees)
    upsertByPrecedence(byHandle, attendee, "PARTICIPANT", ownerIdentity);

  return Array.from(byHandle.values())
    .map((entry) => entry.ref)
    .sort(sortByHandle);
}

// Deterministic dedupe key (M4). The load-bearing idempotency anchor for the scheduled insight
// pass. It MUST collide for an UNCHANGED condition (so a re-run does not duplicate a card) and DIFFER
// for a MATERIALLY-CHANGED condition (so a worsening / advancing condition can re-surface), matching
// insights-and-queries.md: "a dismissed card does not resurface for the same underlying condition
// unless the condition materially changes".
//
// SHAPE: "{insightType}:{provider}:{externalId}:{bucket}" where bucket = floorToDay(lastMessageAt).
// Two passes on the same thread the same UTC day collide (no dup); a NEW message advances
// lastMessageAt (occurredAt) into a new day bucket, yielding a new key that re-surfaces. The
// externalId is the breadcrumb episode-unit id (a thread id), ALLOWED durable (database.md section
// 3); it is never a per-message provider id and carries no raw content. The bucket is an ISO date,
// no raw content. NOT a content hash (a content hash would churn on every template/wording change
// and break dedupe across deploys; the key is anchored on the CONDITION, not the rendered text).

/** Floor a timestamp to its UTC day (YYYY-MM-DD), the stable dedupe bucket. */
export function floorToDay(at: Date): string {
  // toISOString is always UTC; slice to the date part. Stable regardless of server timezone.
  return at.toISOString().slice(0, 10);
}

function dedupeKey(
  insightType: string,
  provider: string,
  externalId: string,
  lastMessageAt: Date,
): string {
  return `${insightType}:${provider}:${externalId}:${floorToDay(lastMessageAt)}`;
}

/** Dedupe key for an unanswered-email card (Detector 1). */
export function unansweredEmailDedupeKey(
  provider: string,
  externalId: string,
  lastMessageAt: Date,
): string {
  return dedupeKey("unanswered_email", provider, externalId, lastMessageAt);
}

/** Dedupe key for a quiet-thread card (Detector 2). */
export function quietThreadDedupeKey(
  provider: string,
  externalId: string,
  lastMessageAt: Date,
): string {
  return dedupeKey("quiet_thread", provider, externalId, lastMessageAt);
}

// The deterministic base draft-reply template (CON-4, MVP-1).
//
// This is the SHARED source of truth for the short derived reply body. It lives
// here (not inline in insights.controller) so the LEARN side (infer + apply) and
// the PROPOSE side (compose) agree on the exact template text, the attribution
// marker, and the optional filler sentence. The apply step strips/rewrites these
// precise spans, so a drift between "what compose writes" and "what apply
// rewrites" would silently break the measurable-shift invariant. One constant set,
// one template function, no drift.
//
// PRIVACY (database.md, BINDING): the body is DERIVED text only. It carries the
// deterministic template plus the insight's already-derived rationale. No raw
// provider body, no quoted inbound text. The rationale is itself a derived
// template (see the unanswered-email detector), never a raw message body.

/** The leading span of the attribution line. The apply/strip step keys off this. */
export const ATTRIBUTION_PREFIX = '(Drafted by ConnectAI';

/**
 * The optional "filler" sentence the brevity preference removes. Kept as an exact
 * constant so the brevity rewrite is a precise, reversible span removal rather
 * than a fuzzy shorten.
 */
export const FILLER_SENTENCE = 'I wanted to follow up on this. ';

/**
 * The base (un-personalized) derived reply body. This is the deterministic floor
 * the owner edits before approving. The LEARN loop then personalizes the NEXT
 * draft of the same type by applying the owner's learned preferences over this
 * base (see apply-preferences.ts).
 */
export function baseDraftReplyBody(rationale: string): string {
  return (
    'Thanks for reaching out. ' +
    FILLER_SENTENCE +
    'I will review and get back to you shortly.\n\n' +
    ATTRIBUTION_PREFIX +
    ' from a derived insight: ' +
    rationale.replace(/\s+/g, ' ').trim() +
    ')'
  );
}

/**
 * Minimal STRUCTURAL types for the shared components (@connectai/ui).
 *
 * The package must NOT import either app's generated OpenAPI types (that would
 * couple it to `apps/web`). Instead it declares the minimal shape each component
 * reads. The apps pass their generated-typed values in; TypeScript structural
 * typing makes the generated types assignable to these (they are supersets), so
 * an app keeps full type safety at the call site while the package stays
 * app-independent.
 *
 * Keep these shapes in lockstep with the API's `QueryAnswer` / `Connections`
 * response contracts (they are deliberately a subset of those).
 *
 * No em dashes (CLAUDE.md).
 */

/** The durable provenance breadcrumb: { provider, externalId, permalink }. */
export interface UiBreadcrumb {
  provider?: string;
  externalId?: string;
  permalink?: string | null;
}

/** One citation on a grounded answer: a derived statement + its breadcrumb(s). */
export interface UiCitation {
  statement: string;
  breadcrumb?: unknown;
}

/** A clarify option chip (resume token + label). */
export interface UiClarifyOption {
  ref: string;
  label: string;
}

/** Per-source freshness stamp on one answer. */
export interface UiPerSourceFreshness {
  provider: string;
  actionRequired?: boolean;
}

export interface UiFreshness {
  label: string;
  perSource: UiPerSourceFreshness[];
}

export interface UiCoverage {
  backfilling?: boolean;
  earliestCovered?: string | null;
}

/** A routed /query answer: grounded, clarifying, or declined. */
export interface UiQueryAnswer {
  declined: boolean;
  reason?: UiDeclineReason | null;
  clarifying?: boolean;
  answer: string;
  options?: UiClarifyOption[] | null;
  citations: UiCitation[];
  freshness: UiFreshness;
  coverage: UiCoverage;
}

// Keep this union in lockstep with the API's QueryAnswer.reason (a SUBSET would
// break structural assignability from the generated type, a SUPERSET-with-tail
// would silently accept an unknown reason). `capability-gap` (a source the question
// needs is not connected), `service-unavailable` (the inference engine is down), and
// `not-indexed-yet` (a connected source is still being indexed) have dedicated copy in
// declineText. When the API widens this union, mirror it here.
export type UiDeclineReason =
  | 'no-grounding'
  | 'coverage-limit'
  | 'stale'
  | 'ambiguous'
  | 'capability-gap'
  | 'not-indexed-yet'
  | 'service-unavailable';

/** One per-provider connection row from GET /connections. */
export interface UiConnectionRow {
  provider: string;
  status: 'READY' | 'PENDING' | 'ACTION_REQUIRED' | 'NOT_CONNECTED' | (string & {});
  freshness?: string | null;
  lastSyncedAt?: string | null;
}

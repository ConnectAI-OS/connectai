// Insights barrel (M4) + the detector REGISTRY. The registry is the single place the MVP-0 scope is
// fenced: it registers EXACTLY the two DETERMINISTIC detectors (unanswered_email, quiet_thread).
// Commitment-mining (Insight 3), recurring-topic clustering (Insight 5), policy-drift (Insight 6),
// and unprepped-meeting (Insight 4) are MVP-1 and deliberately NOT registered here (the fence).
//
// runInsightPass wires the two detectors directly (it needs the quiet-thread de-overlap), so the
// registry below is the canonical, asserted-against list of what M4 ships (the scope-fence proof).

import { unansweredEmailDetector } from "./detectors/unanswered-email.js";
import { quietThreadDetector } from "./detectors/quiet-thread.js";
import type { InsightDetector } from "./detectors/types.js";

/** The MVP-0 detector registry. EXACTLY two deterministic detectors. The MVP-1 fence. */
export const INSIGHT_DETECTORS: readonly InsightDetector[] = [
  unansweredEmailDetector,
  quietThreadDetector,
] as const;

export { runInsightPass } from "./run-insight-pass.js";
export type { InsightPassResult, RunInsightPassArgs } from "./run-insight-pass.js";
export { resolveThresholds, DEFAULT_INSIGHT_THRESHOLDS } from "./thresholds.js";
export type { InsightThresholds, WorkspaceThresholdOverride } from "./thresholds.js";
export {
  unansweredEmailDedupeKey,
  quietThreadDedupeKey,
  floorToDay,
} from "./dedupe-key.js";
export type {
  InsightDetector,
  DetectorContext,
  DetectorFinding,
  Breadcrumb,
} from "./detectors/types.js";
export { unansweredEmailDetector } from "./detectors/unanswered-email.js";
export { quietThreadDetector } from "./detectors/quiet-thread.js";

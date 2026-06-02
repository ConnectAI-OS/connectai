// Insight thresholds (M4). The two MVP-0 deterministic detectors are tuned by a small set of
// WORKSPACE-LEVEL windows (not per-card). Defaults come from insights-and-queries.md (Insights 1
// and 2): an inbound email is "unanswered" after 24h; a previously-active thread is "quiet" after
// 5 days. The conservative-bias rule (under-surface over spam) governs: a larger window surfaces
// less, so a misconfigured / absent value falls back to the deliberate default, never 0.
//
// CONFIG SOURCE: the Workspace model carries no per-workspace insight-config column in MVP-0 (adding
// one is out of M4's additive-only schema scope), so resolveThresholds returns the env-overridable
// defaults today, accepting an optional per-workspace override object as the seam a later milestone
// fills when a Workspace.settings column lands. The detector signature already threads thresholds
// per workspace, so adding the column later is a one-line read here, not a contract change.
//
// PRIVACY: thresholds are integers, never a raw field. Nothing here reads a body / subject / name.

export interface InsightThresholds {
  /** Hours an INBOUND thread may sit with no reply before it is "unanswered". Default 24. */
  readonly unansweredEmailWindowHours: number;
  /** Days a previously-active thread may be silent before it is "quiet". Default 5. */
  readonly quietThreadWindowDays: number;
}

export const DEFAULT_INSIGHT_THRESHOLDS: InsightThresholds = {
  unansweredEmailWindowHours: 24,
  quietThreadWindowDays: 5,
};

function positiveOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The env override (a deploy-wide tuning knob, applied uniformly across workspaces). */
function envDefaults(): InsightThresholds {
  return {
    unansweredEmailWindowHours: positiveOr(
      Number(process.env["COBRAIN_UNANSWERED_EMAIL_WINDOW_HOURS"]),
      DEFAULT_INSIGHT_THRESHOLDS.unansweredEmailWindowHours,
    ),
    quietThreadWindowDays: positiveOr(
      Number(process.env["COBRAIN_QUIET_THREAD_WINDOW_DAYS"]),
      DEFAULT_INSIGHT_THRESHOLDS.quietThreadWindowDays,
    ),
  };
}

/**
 * An optional per-workspace override the caller may pass once a Workspace config column exists. Each
 * key falls back to the env / hard default when absent or non-positive.
 */
export interface WorkspaceThresholdOverride {
  unansweredEmailWindowHours?: number;
  quietThreadWindowDays?: number;
}

/**
 * Resolve the workspace-level thresholds. Today this is the env-overridable default applied per
 * workspace; an optional override (the future Workspace-config seam) wins per key. Workspace-level,
 * not per-card. Synchronous + pure of DB read (no config column to read yet), so the pass calls it
 * once per workspace without a query.
 */
export function resolveThresholds(
  override?: WorkspaceThresholdOverride,
): InsightThresholds {
  const base = envDefaults();
  if (!override) return base;
  return {
    unansweredEmailWindowHours: positiveOr(override.unansweredEmailWindowHours, base.unansweredEmailWindowHours),
    quietThreadWindowDays: positiveOr(override.quietThreadWindowDays, base.quietThreadWindowDays),
  };
}

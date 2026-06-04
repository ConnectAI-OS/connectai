// Detector contract (M4). A detector READS the derived brain (workspace-scoped) and RETURNS findings;
// it NEVER writes. The pass (run-insight-pass.ts) is the single place that persists a finding (as an
// Insight, NO ProposedAction). This split keeps detectors pure-ish (a workspace-scoped read + a
// deterministic rule) and unit-testable against a stubbed prisma, and keeps the durable-write +
// dedupe + tenancy in one audited place.
//
// PRIVACY: a DetectorFinding carries ONLY derived signals: a deterministic observation/rationale
// template (no name / subject / body), a confidence float, the breadcrumb (provider/externalId/
// permalink, the allowed re-fetch handle), an optional resolved entity id + summary id, and the
// dedupe key. No raw field is read or returned.

import type { InsightPillar, PrismaClient } from "@connectai/database";
import type { InsightThresholds } from "../thresholds.js";

/** The breadcrumb every durable brain row carries (database.md section 3). */
export interface Breadcrumb {
  provider: string;
  externalId: string;
  permalink?: string;
}

/** Read-only context handed to each detector. */
export interface DetectorContext {
  readonly workspaceId: string;
  /** The pass clock (injected so tests are deterministic). */
  readonly now: Date;
  readonly config: InsightThresholds;
  readonly deps: { readonly prisma: PrismaClient };
}

/**
 * One detector finding: an Insight-to-be. The pass maps this 1:1 onto an Insight row (adding only
 * workspaceId), with proposedAction LEFT NULL. NO action / draft / send field exists here.
 */
export interface DetectorFinding {
  /** Discriminates the card type; the registry fences the allowed set (unanswered_email | quiet_thread). */
  readonly insightType: string;
  /** Deterministic idempotency anchor; the (workspaceId, dedupeKey) upsert key. */
  readonly dedupeKey: string;
  /** Deterministic one-line observation (a template over derived signals, no PII). */
  readonly observation: string;
  /** Deterministic rationale (grounds via the breadcrumb, no PII). */
  readonly rationale: string;
  /** Fixed per-type confidence (deterministic; not a calibrated probability). */
  readonly confidence: number;
  /** The thread breadcrumb (the grounding re-fetch handle); carried for provenance. */
  readonly breadcrumb: Breadcrumb;
  /** The resolved external/customer/lead entity, when one resolves (a refinement, not a gate). */
  readonly relatedEntityId?: string;
  /** The episode-grain Summary id, when one exists (the citation). */
  readonly citationSummaryId?: string;
  /** The thread external id, used to de-overlap detectors within a pass (never persisted as a field). */
  readonly externalId: string;
}

/** A detector: a stable insightType + a workspace-scoped read that returns 0..N findings. */
export interface InsightDetector {
  readonly insightType: string;
  /**
   * B1: the business pillar every finding from this detector belongs to. The
   * detector is the authority on what kind of signal it surfaces, so the pillar
   * is a per-detector constant (deterministic, no LLM); the pass stamps it on the
   * Insight row.
   */
  readonly pillar: InsightPillar;
  detect(ctx: DetectorContext): Promise<DetectorFinding[]>;
}

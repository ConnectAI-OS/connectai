// License degradation state machine (CON-34 design §4). Pure: claims + now +
// monotonic high-water-mark -> enforcement decision. No I/O.
//
// THE LOAD-BEARING GUARANTEE: reads are NEVER gated, in any state. The brain
// keeps answering queries even when fully lapsed. Enforcement only ever blocks
// the creation of NEW writes (new connections, new ingest/synthesis writes),
// never reads / query / MCP, and never deletes what already exists.

import { DEFAULT_GRACE_DAYS, type LicenseClaims } from "./types.js";

export type LicenseStatus =
  | "active" // [nbf, exp): full function, no banner
  | "grace" // [exp, exp+grace): full function on purpose, warn banner
  | "degraded" // >= exp+grace, or invalid/missing token: reads only, blocked writes
  | "unlicensed" // no/invalid license, or not-yet-valid (nbf in future)
  | "frozen"; // hard_stop honored (broker only): writes blocked at exp, no grace

export type WriteAccess = "allow" | "block";

export interface LicenseState {
  status: LicenseStatus;
  /** Reads are always allowed. Present for symmetry / call-site clarity. */
  reads: "allow";
  /** Whether NEW writes (connection-create, ingest/synthesis writes) are allowed. */
  writes: WriteAccess;
  /** Human-facing banner text, or null when no banner should show. */
  banner: string | null;
  /** Whole days of grace remaining (0 outside the grace window). */
  graceDaysRemaining: number;
  reason: string;
}

export interface EvaluateInput {
  claims: LicenseClaims | null;
  /** Current wall-clock in epoch millis. */
  nowMs: number;
  /**
   * Monotonic high-water-mark of the largest `nowMs` ever observed, in epoch
   * millis (persisted by the caller). Defeats trivial clock rollback: expiry is
   * evaluated against max(nowMs, highWaterMarkMs). Best-effort, not a guarantee
   * against a DB-level operator (CON-34 design §0/§4).
   */
  highWaterMarkMs?: number;
}

const DAY_MS = 86_400_000;

function parseMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

function unlicensed(reason: string): LicenseState {
  return {
    status: "unlicensed",
    reads: "allow",
    writes: "block",
    banner: "No valid license found. Import your signed license to enable new connections and ingestion.",
    graceDaysRemaining: 0,
    reason,
  };
}

/**
 * Evaluate the enforcement state for a (possibly absent) verified license.
 *
 * `hard_stop` is honored ONLY when `claims.tier === "broker"` (CON-48 binding
 * condition 1). On any sovereign tier it is inert, regardless of the claim
 * value — the sovereign termination path is a deferred CEO decision.
 */
export function evaluateLicenseState(input: EvaluateInput): LicenseState {
  const { claims } = input;
  if (!claims) return unlicensed("no_license");

  const effectiveNow = Math.max(input.nowMs, input.highWaterMarkMs ?? input.nowMs);

  const nbf = parseMs(claims.nbf);
  const exp = parseMs(claims.exp);
  if (exp === null) return unlicensed("unparseable_exp");
  if (nbf !== null && effectiveNow < nbf) return unlicensed("not_yet_valid");

  const graceDays = typeof claims.grace_days === "number" ? claims.grace_days : DEFAULT_GRACE_DAYS;
  const graceEnd = exp + graceDays * DAY_MS;
  const hardStopHonored = claims.hard_stop === true && claims.tier === "broker";

  // ACTIVE: before expiry.
  if (effectiveNow < exp) {
    return {
      status: "active",
      reads: "allow",
      writes: "allow",
      banner: null,
      graceDaysRemaining: 0,
      reason: "active",
    };
  }

  // At/after expiry with hard_stop honored: freeze immediately, no grace.
  if (hardStopHonored) {
    return {
      status: "frozen",
      reads: "allow",
      writes: "block",
      banner: "License expired. This deployment is configured to stop new writes at expiry. Contact ConnectAI to renew.",
      graceDaysRemaining: 0,
      reason: "hard_stop",
    };
  }

  // GRACE: expired but within the grace window — full function on purpose.
  if (effectiveNow < graceEnd) {
    const remaining = Math.max(0, Math.ceil((graceEnd - effectiveNow) / DAY_MS));
    return {
      status: "grace",
      reads: "allow",
      writes: "allow",
      banner: `License expired. ${remaining} day${remaining === 1 ? "" : "s"} of grace remaining — renew to avoid read-only mode.`,
      graceDaysRemaining: remaining,
      reason: "grace",
    };
  }

  // DEGRADED: grace elapsed — reads keep working, new writes blocked.
  return {
    status: "degraded",
    reads: "allow",
    writes: "block",
    banner: "License lapsed. Your brain is read-only: queries still work, but new connections and ingestion are paused until you renew.",
    graceDaysRemaining: 0,
    reason: "grace_elapsed",
  };
}

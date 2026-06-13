// CON-34 PR2: the self-host license import + state service.
//
// This is the glue between the pure @connectai/license core (PASETO verify +
// the ACTIVE/GRACE/DEGRADED state machine) and the SelfHostLicense persistence in
// @connectai/database. It is what the console License page (the import control +
// the state display) calls through GET /selfhost/license and POST
// /selfhost/license/import.
//
// SHAPE:
//   - verifyAndProjectLicense  pure: token + trust bundle -> verified projection
//     (claim columns + the whole claim set), or a typed verify error. No I/O, so
//     it is unit-testable with a minted token and no DB.
//   - buildLicenseView         pure: claims (or null) + now + high-water-mark ->
//     the wire view the console renders (status, banner, tier, expiry, limits).
//   - importLicense / getLicenseState  the thin persistence wrappers (verify ->
//     persist -> re-evaluate; load -> advance the monotonic mark -> evaluate).
//
// The state machine NEVER gates reads (the load-bearing guarantee lives in
// @connectai/license/state). This service only surfaces the evaluated state; the
// write-gate enforcement hooks are CON-34 PR3 (CON-50).
//
// No em dashes (CLAUDE.md).

import {
  verifyLicenseToken,
  evaluateLicenseState,
  licenseLayerArmed,
  DEFAULT_GRACE_DAYS,
  type LicenseClaims,
  type LicenseVerifyError,
  type LicenseStatus,
  type WriteAccess,
  type LicenseLimits,
  type LicenseFeature,
  type LicenseHeartbeatConfig,
  type TrustBundle,
} from "@connectai/license";
import { resolveDeploymentMode } from "@connectai/inference/deployment.js";
import {
  getActiveSelfHostLicense,
  importSelfHostLicense,
  advanceClockHighWaterMark,
  type Prisma,
  type PrismaClient,
  type SelfHostLicense,
} from "@connectai/database";
import { resolveTrustBundle } from "./trust-bundle.js";

/** The verified claim columns plus the whole claim set, ready to persist. */
export interface LicenseProjection {
  rawToken: string;
  licenseId: string;
  tier: string;
  issuedAt: Date;
  notBefore: Date | null;
  expiresAt: Date;
  graceDays: number;
  claims: LicenseClaims;
}

export type VerifyAndProjectResult =
  | { ok: true; projection: LicenseProjection }
  | { ok: false; reason: LicenseVerifyError };

/**
 * Verify a pasted/uploaded token against the trust bundle and project its claims
 * to the persistable shape. Pure: signature + claim-shape only, no expiry/state
 * judgment (that is buildLicenseView's job) and no I/O. A signed-but-expired token
 * verifies here and is handled as a state concern downstream.
 */
export function verifyAndProjectLicense(
  token: string | null | undefined,
  bundle: TrustBundle,
): VerifyAndProjectResult {
  const result = verifyLicenseToken(token, bundle);
  if (!result.ok) return { ok: false, reason: result.reason };

  const c = result.claims;
  const issuedAt = new Date(c.iat);
  const expiresAt = new Date(c.exp);
  // iat/exp parse-ability is part of the contract; verify already shape-checked
  // they are strings, but guard against an unparseable date defensively.
  if (Number.isNaN(issuedAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
    return { ok: false, reason: "bad_claims" };
  }
  const notBefore = c.nbf ? new Date(c.nbf) : null;
  if (notBefore && Number.isNaN(notBefore.getTime())) {
    return { ok: false, reason: "bad_claims" };
  }

  return {
    ok: true,
    projection: {
      rawToken: result.raw,
      licenseId: c.lic,
      tier: c.tier,
      issuedAt,
      notBefore,
      expiresAt,
      graceDays: typeof c.grace_days === "number" ? c.grace_days : DEFAULT_GRACE_DAYS,
      claims: c,
    },
  };
}

/** The wire view the console renders. Times are ISO strings over JSON. */
export interface LicenseStateView {
  /** Is there a persisted license row at all? false on a fresh / purged box. */
  present: boolean;
  /** Is the license layer armed (self-host mode)? false in cloud (Stripe governs). */
  armed: boolean;
  status: LicenseStatus;
  /** Reads are ALWAYS allowed; this is the NEW-write decision (design §4). */
  writes: WriteAccess;
  /** Load-bearing banner text (GRACE/DEGRADED/UNLICENSED), or null when ACTIVE. */
  banner: string | null;
  graceDaysRemaining: number;
  reason: string;
  tier: string | null;
  licenseId: string | null;
  issuedAt: string | null;
  notBefore: string | null;
  expiresAt: string | null;
  limits: LicenseLimits | null;
  features: LicenseFeature[] | null;
  heartbeat: LicenseHeartbeatConfig | null;
  lastHeartbeatAt: string | null;
  importedAt: string | null;
}

/** True iff this instance is in self-host mode (license layer armed). Fail-closed-safe. */
function resolveArmed(): boolean {
  try {
    return licenseLayerArmed(resolveDeploymentMode());
  } catch {
    // resolveDeploymentMode throws only on a misconfigured COBRAIN_DEPLOYMENT_MODE.
    // Treat an ambiguous config as not-armed for this display fact; the canonical
    // fail-closed enforcement is the inference guard's concern, not this view.
    return false;
  }
}

export interface BuildViewInput {
  claims: LicenseClaims | null;
  nowMs: number;
  highWaterMarkMs?: number;
  armed: boolean;
  /** The persisted row, when present, for importedAt / lastHeartbeatAt display. */
  row?: Pick<SelfHostLicense, "importedAt" | "lastHeartbeatAt"> | null;
}

/**
 * Build the console-facing view from (possibly absent) claims. Pure: delegates the
 * status decision to evaluateLicenseState, then layers the display projection on
 * top. Reads are never gated regardless of status.
 */
export function buildLicenseView(input: BuildViewInput): LicenseStateView {
  const { claims, nowMs, highWaterMarkMs, armed, row } = input;
  const state = evaluateLicenseState({ claims, nowMs, highWaterMarkMs });

  return {
    present: claims !== null,
    armed,
    status: state.status,
    writes: state.writes,
    banner: state.banner,
    graceDaysRemaining: state.graceDaysRemaining,
    reason: state.reason,
    tier: claims?.tier ?? null,
    licenseId: claims?.lic ?? null,
    issuedAt: claims?.iat ?? null,
    notBefore: claims?.nbf ?? null,
    expiresAt: claims?.exp ?? null,
    limits: claims?.limits ?? null,
    features: claims?.features ?? null,
    heartbeat: claims?.heartbeat ?? null,
    lastHeartbeatAt: row?.lastHeartbeatAt ? row.lastHeartbeatAt.toISOString() : null,
    importedAt: row?.importedAt ? row.importedAt.toISOString() : null,
  };
}

export type ImportLicenseResult =
  | { ok: true; view: LicenseStateView }
  | { ok: false; reason: LicenseVerifyError };

/**
 * Verify a pasted/uploaded token against the bundled trust bundle, persist it
 * (replacing any prior row, carrying the clock high-water-mark forward), then
 * re-evaluate and return the new state. The console import control's whole job.
 */
export async function importLicense(
  prisma: PrismaClient,
  token: string | null | undefined,
  nowMs: number = Date.now(),
): Promise<ImportLicenseResult> {
  const verified = verifyAndProjectLicense(token, resolveTrustBundle());
  if (!verified.ok) return { ok: false, reason: verified.reason };

  const { projection } = verified;
  const row = await importSelfHostLicense(prisma, {
    rawToken: projection.rawToken,
    licenseId: projection.licenseId,
    tier: projection.tier,
    issuedAt: projection.issuedAt,
    notBefore: projection.notBefore,
    expiresAt: projection.expiresAt,
    graceDays: projection.graceDays,
    // The whole verified claim set, persisted for re-evaluation (control-plane
    // metadata, not a secret). LicenseClaims is a plain JSON object at runtime;
    // the cast satisfies Prisma's structural InputJsonValue type.
    claims: projection.claims as unknown as Prisma.InputJsonValue,
    nowMs,
  });

  return {
    ok: true,
    view: buildLicenseView({
      claims: projection.claims,
      nowMs,
      highWaterMarkMs: row.clockHighWaterMark.getTime(),
      armed: resolveArmed(),
      row,
    }),
  };
}

/**
 * Load the active license, advance the monotonic clock high-water-mark to the
 * observed now (the rollback mitigation), and return the evaluated state. On a
 * fresh / purged box (no row) this returns the UNLICENSED view.
 */
export async function getLicenseState(
  prisma: PrismaClient,
  nowMs: number = Date.now(),
): Promise<LicenseStateView> {
  const armed = resolveArmed();
  const row = await getActiveSelfHostLicense(prisma);
  if (!row) {
    return buildLicenseView({ claims: null, nowMs, armed });
  }

  const highWaterMark = await advanceClockHighWaterMark(prisma, row.id, nowMs);
  return buildLicenseView({
    claims: row.claims as unknown as LicenseClaims,
    nowMs,
    highWaterMarkMs: highWaterMark.getTime(),
    armed,
    row,
  });
}

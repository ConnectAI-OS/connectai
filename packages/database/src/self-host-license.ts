// CON-34 PR2 (CON-51): persistence + composition for the self-host license layer.
//
// The verify + state machine core is the pure, I/O-free `@connectai/license`
// package. This module is the thin I/O seam that both apps/api and apps/loop-svc
// reach (mirroring how `isWorkspaceEntitled` in entitlement.ts is the single
// predicate both enforcement points share):
//
//   - resolveTrustBundle(): load the build-time-injected `{ kid -> pubkey }` bundle.
//   - importSelfHostLicense(): verify a pasted/uploaded token, then persist it
//     (control-plane claims only) with a carried-forward monotonic clock high-water-mark.
//   - loadSelfHostLicenseState(): re-verify the stored token on read (never trust
//     stored claims blind) and evaluate the degradation state machine.
//
// CONTROL-PLANE ONLY (CON-28 constraint 1): nothing here reads, touches, or
// transmits brain data. The persisted row is the license token + its decoded
// control-plane metadata; the verify core never reaches the network, so the
// air-gap zero-phone-home guarantee is structural (database.md, design §0/§6).

import {
  verifyLicenseToken,
  evaluateLicenseState,
  evaluateCapacity,
  DEFAULT_TRUST_BUNDLE,
  DEFAULT_GRACE_DAYS,
  type TrustBundle,
  type LicenseClaims,
  type LicenseState,
  type CapacityUsage,
  type CapacityResource,
  type CapacityDecision,
} from "@connectai/license";
import type { PrismaClient } from "./generated/prisma/index.js";

/** Env var carrying the build-time-injected trust bundle as a `{ kid: pubkey }` JSON object. */
export const LICENSE_TRUST_BUNDLE_ENV = "COBRAIN_LICENSE_TRUST_BUNDLE";

/**
 * Resolve the pinned Ed25519 public-key trust bundle.
 *
 * The real ConnectAI issuer public key(s) are injected at image-build / deploy
 * time as a `{ kid -> base64url_pubkey }` JSON object in COBRAIN_LICENSE_TRUST_BUNDLE
 * (the signing PRIVATE key never leaves the offline issuer, and no key is committed
 * to the repo, per design §3). Absent / malformed env -> the empty DEFAULT_TRUST_BUNDLE,
 * which is FAIL-CLOSED: an instance that trusts no key treats every token as
 * untrusted and behaves UNLICENSED rather than silently ACTIVE.
 */
export function resolveTrustBundle(): TrustBundle {
  const raw = process.env[LICENSE_TRUST_BUNDLE_ENV];
  if (typeof raw !== "string" || raw.trim() === "") return DEFAULT_TRUST_BUNDLE;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return DEFAULT_TRUST_BUNDLE;
    // Keep only string kid -> string key entries; ignore anything malformed.
    const bundle: TrustBundle = {};
    for (const [kid, key] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key === "string" && key.length > 0) bundle[kid] = key;
    }
    return Object.freeze(bundle);
  } catch {
    return DEFAULT_TRUST_BUNDLE;
  }
}

/**
 * Whether license ENFORCEMENT is armed for this build: true iff at least one issuer
 * public key is bundled. This is the license analogue of `isBillingEnabled()` (the
 * Stripe kill-switch): an image with NO issuer keys is an unlicensed-by-design OSS /
 * eval / demo build, where the write gate stays dormant so a fresh `make selfhost`
 * box is never bricked by a missing license. The official commercial image bundles
 * the keys, which arms enforcement. Defeating it by emptying the bundle is the
 * graceful, tamper-evident posture design §0 explicitly accepts (this is contract
 * enforcement for good-faith licensees, not anti-piracy DRM). NOTE: this is distinct
 * from VERIFY's fail-closed rule (an empty bundle still TRUSTS nothing, so a forged
 * token never verifies); this only decides whether we gate writes at all.
 */
export function isLicenseEnforcementArmed(bundle: TrustBundle = resolveTrustBundle()): boolean {
  return Object.keys(bundle).length > 0;
}

export type ImportLicenseResult =
  | { ok: true; state: LicenseState; claims: LicenseClaims }
  | { ok: false; reason: string };

interface LoadOptions {
  /** Current wall-clock in epoch millis. Defaults to Date.now(). */
  nowMs?: number;
  /** Override the trust bundle (tests). Defaults to resolveTrustBundle(). */
  bundle?: TrustBundle;
}

function parseDate(iso: string | undefined): Date | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t);
}

/** The most-recently-imported license row, or null. "Active" = latest importedAt. */
async function latestLicenseRow(prisma: PrismaClient) {
  return prisma.selfHostLicense.findFirst({
    orderBy: [{ importedAt: "desc" }, { id: "desc" }],
  });
}

/**
 * Verify a pasted/uploaded offline license token and persist it.
 *
 * Verify is the gate: an unverifiable token (bad signature / untrusted kid /
 * malformed / bad claims) is NEVER persisted. On success we store the raw token
 * (re-verified on every read) plus its decoded control-plane claims, and carry the
 * monotonic clock high-water-mark forward (max of the prior mark and now) so a
 * re-import can never roll the rollback-defence backward.
 */
export async function importSelfHostLicense(
  prisma: PrismaClient,
  token: string,
  opts: LoadOptions = {},
): Promise<ImportLicenseResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const bundle = opts.bundle ?? resolveTrustBundle();

  const verified = verifyLicenseToken(token, bundle);
  if (!verified.ok) return { ok: false, reason: verified.reason };

  const claims = verified.claims;
  const issuedAt = parseDate(claims.iat);
  const expiresAt = parseDate(claims.exp);
  if (!issuedAt || !expiresAt) return { ok: false, reason: "bad_claims" };

  const prev = await latestLicenseRow(prisma);
  const prevHwm = prev ? prev.clockHighWaterMark : 0n;
  const nextHwm = prevHwm > BigInt(nowMs) ? prevHwm : BigInt(nowMs);

  await prisma.selfHostLicense.create({
    data: {
      rawToken: verified.raw,
      licenseId: claims.lic,
      tier: claims.tier,
      issuedAt,
      notBefore: parseDate(claims.nbf),
      expiresAt,
      graceDays: typeof claims.grace_days === "number" ? claims.grace_days : DEFAULT_GRACE_DAYS,
      claims: claims as unknown as object,
      clockHighWaterMark: nextHwm,
    },
  });

  // Evaluate the freshly imported state so the caller can surface it immediately.
  const state = evaluateLicenseState({ claims, nowMs, highWaterMarkMs: Number(nextHwm) });
  return { ok: true, state, claims };
}

export interface LoadedLicenseState {
  state: LicenseState;
  /** The RE-VERIFIED claims (never the stored columns trusted blind), or null. */
  claims: LicenseClaims | null;
  /** True when a license row exists (even if it no longer verifies). */
  hasRow: boolean;
  /** Why the stored token failed re-verification, when it did. */
  verifyError?: string;
}

/**
 * Load + re-verify + evaluate the current license state.
 *
 * SECURITY (CON-51 deliverable 1): the stored signature is re-verified on every
 * read against the bundled trust bundle. We evaluate against the RE-VERIFIED
 * claims, never the persisted columns, so a tampered DB row cannot upgrade a
 * lapsed/forged license. A row that no longer verifies (key rotated out, tampered
 * token) evaluates as UNLICENSED, and reads STILL work (state.reads is always
 * "allow").
 */
export async function loadSelfHostLicenseState(
  prisma: PrismaClient,
  opts: LoadOptions = {},
): Promise<LoadedLicenseState> {
  const nowMs = opts.nowMs ?? Date.now();
  const bundle = opts.bundle ?? resolveTrustBundle();

  const row = await latestLicenseRow(prisma);
  if (!row) {
    return { state: evaluateLicenseState({ claims: null, nowMs }), claims: null, hasRow: false };
  }

  const verified = verifyLicenseToken(row.rawToken, bundle);
  if (!verified.ok) {
    return {
      state: evaluateLicenseState({ claims: null, nowMs, highWaterMarkMs: Number(row.clockHighWaterMark) }),
      claims: null,
      hasRow: true,
      verifyError: verified.reason,
    };
  }

  const state = evaluateLicenseState({
    claims: verified.claims,
    nowMs,
    highWaterMarkMs: Number(row.clockHighWaterMark),
  });
  return { state, claims: verified.claims, hasRow: true };
}

/**
 * Best-effort bump of the monotonic clock high-water-mark on the active row.
 * Callers invoke this on infrequent boundaries (import, status read) so a later
 * clock rollback is evaluated against the largest `now` ever observed. No-op when
 * there is no row or `nowMs` does not advance the mark.
 */
export async function bumpClockHighWaterMark(prisma: PrismaClient, nowMs = Date.now()): Promise<void> {
  const row = await latestLicenseRow(prisma);
  if (!row) return;
  if (BigInt(nowMs) <= row.clockHighWaterMark) return;
  await prisma.selfHostLicense.update({
    where: { id: row.id },
    data: { clockHighWaterMark: BigInt(nowMs) },
  });
}

/**
 * Deployment-wide capacity usage for the metered limits (workspaces / seats /
 * connectors). Instance-scoped counts (the license is one per instance), used by
 * the status surface and the over-limit write gate. Capacity is metered, NEVER
 * used to tax a read/query (CON-29).
 */
export async function loadCapacityUsage(prisma: PrismaClient): Promise<CapacityUsage> {
  const [workspaces, seats, connectors] = await Promise.all([
    prisma.workspace.count(),
    prisma.user.count(),
    prisma.connection.count(),
  ]);
  return { workspaces, seats, connectors };
}

/**
 * Convenience: would creating one more of `resource` exceed the license limits?
 * Pairs the verified claims' limits with live usage. Absent limits = unmetered.
 */
export async function evaluateCapacityForResource(
  prisma: PrismaClient,
  claims: LicenseClaims | null,
  resource: CapacityResource,
): Promise<CapacityDecision> {
  const usage = await loadCapacityUsage(prisma);
  return evaluateCapacity(claims?.limits, resource, usage);
}

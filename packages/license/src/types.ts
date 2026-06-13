// CON-34 — Self-host license/entitlement layer: shared types.
//
// These types are the STABLE entitlement contract confirmed by the CTO design
// gate (CON-48): the tier enum is locked add-only, `grace_days` defaults to 30,
// and the token is PASETO v4.public. Everything here is control-plane metadata
// only — there is zero brain data in a license claim (CON-28 constraint 1).

/**
 * Deployment tiers, locked as the stable entitlement enum (CTO confirmation #3).
 * These strings are a contract: never rename, only add. `broker` is locked now
 * for forward-compat even though the broker tier itself is deferred (CON-37);
 * locking the string does not authorize building broker.
 */
export type LicenseTier = "sovereign_airgap" | "connected_selfhost" | "broker";

export const LICENSE_TIERS: readonly LicenseTier[] = [
  "sovereign_airgap",
  "connected_selfhost",
  "broker",
] as const;

export function isLicenseTier(value: unknown): value is LicenseTier {
  return typeof value === "string" && (LICENSE_TIERS as readonly string[]).includes(value);
}

/** Default grace window after `exp`, in days (CTO confirmation #2). */
export const DEFAULT_GRACE_DAYS = 30;

/** Gated entitlement feature flags carried in the license. */
export type LicenseFeature =
  | "offline_license"
  | "service_account_connect"
  | "m365_connect"
  | "premium_connectors"
  | "priority_support"
  | "update_channel";

/** Metered capacity (CON-29). Capacity only — never used to tax a read/query. */
export interface LicenseLimits {
  max_workspaces: number;
  max_seats: number;
  max_connectors: number;
}

/** Optional control-plane heartbeat config (connected tier only, opt-in). */
export interface LicenseHeartbeatConfig {
  /** `off` is mandatory for `sovereign_airgap` (the zero-phone-home guarantee). */
  mode: "off" | "optional";
  url?: string;
  interval_days?: number;
}

/**
 * License claims — the decoded, verified PASETO payload. Control-plane only.
 * Times are ISO-8601 strings as carried in the token; the verifier surfaces
 * parsed epoch-millis alongside (see {@link VerifiedLicense}).
 */
export interface LicenseClaims {
  /** Opaque license id (uuid). */
  lic: string;
  tier: LicenseTier;
  /** Opaque customer/org id (no PII required). */
  sub?: string;
  org?: string;
  /** Issued-at (ISO-8601). */
  iat: string;
  /** Not-before (ISO-8601). */
  nbf?: string;
  /** Hard expiry (ISO-8601). */
  exp: string;
  /** Grace window length after `exp`, in days. Defaults to {@link DEFAULT_GRACE_DAYS}. */
  grace_days?: number;
  limits?: LicenseLimits;
  features?: LicenseFeature[];
  heartbeat?: LicenseHeartbeatConfig;
  /**
   * Opt-in hard-stop. Default false. Per the CTO design gate (CON-48 binding
   * condition 1) this is honored ONLY on the `broker` tier. The "sovereign
   * buyer-elected termination" path is a CEO decision and is NOT enabled by this
   * build — `hard_stop` is inert on `sovereign_airgap` / `connected_selfhost`.
   */
  hard_stop?: boolean;
}

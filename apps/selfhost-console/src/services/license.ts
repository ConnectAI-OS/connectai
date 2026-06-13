/**
 * Self-host license service (CON-34 PR2). The typed seam the License page uses
 * over the operator-only control-plane endpoints in apps/api:
 *   - GET  /selfhost/license          -> the current evaluated state
 *   - POST /selfhost/license/import   -> verify + persist a signed token, re-evaluate
 *
 * AUTH: these go through `apiRequest`, which sends `credentials:'include'` so the
 * httpOnly __session cookie (the local-auth credential) authenticates the call.
 * `apiRequest` unwraps the `{ ok, data }` envelope, so these return the inner data;
 * a verify failure on import is an ApiError (400) the page renders by message.
 *
 * The shapes here MIRROR the api LicenseState schema (apps/api openapi registry).
 * Times are ISO strings over JSON.
 *
 * No em dashes (CLAUDE.md).
 */

import { apiRequest } from "@/services/api";

export type LicenseStatus = "active" | "grace" | "degraded" | "unlicensed" | "frozen";
export type LicenseWrites = "allow" | "block";

export interface LicenseLimits {
  max_workspaces: number;
  max_seats: number;
  max_connectors: number;
}

export interface LicenseHeartbeat {
  mode: "off" | "optional";
  url?: string;
  interval_days?: number;
}

/** The evaluated license state the console renders (mirrors api LicenseState). */
export interface LicenseState {
  /** Is there a persisted license at all? false on a fresh / purged box. */
  present: boolean;
  /** Is the license layer armed (self-host mode)? false in cloud (Stripe governs). */
  armed: boolean;
  status: LicenseStatus;
  /** Reads are ALWAYS allowed; this is the NEW-write decision. */
  writes: LicenseWrites;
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
  features: string[] | null;
  heartbeat: LicenseHeartbeat | null;
  lastHeartbeatAt: string | null;
  importedAt: string | null;
}

/** The current evaluated license state. */
export async function getLicenseState(signal?: AbortSignal): Promise<LicenseState> {
  return apiRequest<LicenseState>("/selfhost/license", { method: "GET", signal });
}

/**
 * Import a signed license token: verified against the bundled trust bundle,
 * persisted (replacing any prior license), and re-evaluated. Returns the new
 * state. An unverifiable token throws an ApiError (400) the caller shows.
 */
export async function importLicense(token: string, signal?: AbortSignal): Promise<LicenseState> {
  return apiRequest<LicenseState>("/selfhost/license/import", {
    method: "POST",
    body: { token },
    signal,
  });
}

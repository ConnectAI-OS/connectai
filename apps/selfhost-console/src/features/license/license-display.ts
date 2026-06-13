/**
 * Shared display helpers for the self-host license surface (CON-34 PR2): the
 * status -> severity/label mapping + the expiry formatting used by BOTH the
 * License page and the app-wide banner, so the two never drift.
 *
 * No em dashes (CLAUDE.md).
 */

import type { LicenseStatus } from "@/services/license";

export type BannerSeverity = "success" | "info" | "warning" | "error";

/** The MUI Alert severity for a license status (grace warns, degraded/frozen err). */
export function statusSeverity(status: LicenseStatus): BannerSeverity {
  switch (status) {
    case "active":
      return "success";
    case "grace":
      return "warning";
    case "unlicensed":
      return "info";
    case "degraded":
    case "frozen":
      return "error";
  }
}

/** A short human label for a license status. */
export function statusLabel(status: LicenseStatus): string {
  switch (status) {
    case "active":
      return "Active";
    case "grace":
      return "Grace period";
    case "degraded":
      return "Degraded (read-only)";
    case "unlicensed":
      return "Unlicensed";
    case "frozen":
      return "Frozen";
  }
}

/**
 * Whether a status warrants the app-wide banner: anything that is not the quiet,
 * fully-functional ACTIVE state. ACTIVE shows no banner by design (state machine).
 */
export function shouldBanner(status: LicenseStatus): boolean {
  return status !== "active";
}

/** A friendly expiry line, e.g. "expires 2027-01-04" or "expired 2026-06-01". */
export function expiryLabel(expiresAt: string | null, nowMs: number): string | null {
  if (!expiresAt) return null;
  const t = Date.parse(expiresAt);
  if (Number.isNaN(t)) return null;
  const date = new Date(t).toISOString().slice(0, 10);
  return t <= nowMs ? `expired ${date}` : `expires ${date}`;
}

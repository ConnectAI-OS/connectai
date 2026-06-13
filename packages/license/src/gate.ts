// Deployment-mode mutual exclusion (CON-34 design §1).
//
// ConnectAI ships ONE image in two modes. The Stripe entitlement path
// (`BILLING_ENABLED`) governs `cloud`; this license layer governs `selfhost`.
// They must NEVER both gate the same request (no double-gate). This module is
// the single pure switch that enforces that — the highest-risk seam, kept in
// PR1 with its own test per the CTO's merge gate.
//
// PR3 wires `mode` to `resolveDeploymentMode()` from @connectai/inference
// (the existing self-host inference guard). Kept as a parameter here so the
// core stays pure and install-free.

import type { WriteAccess } from "./state.js";

export type DeploymentMode = "cloud" | "selfhost";

/** The license layer arms IFF the instance is in self-host mode. */
export function licenseLayerArmed(mode: DeploymentMode): boolean {
  return mode === "selfhost";
}

export type WriteGate =
  | "allow"
  | "block"
  /** License layer is dormant; the Stripe entitlement path governs this request. */
  | "dormant";

/**
 * Resolve the effective write decision for the current deployment mode.
 *
 * In `cloud` mode the license layer is dormant and returns `dormant` REGARDLESS
 * of the license evaluation — so a lapsed/expired self-host license can never
 * double-gate a cloud request that Stripe already governs. In `selfhost` mode
 * the license decision applies.
 */
export function resolveWriteGate(mode: DeploymentMode, licenseWrites: WriteAccess): WriteGate {
  if (!licenseLayerArmed(mode)) return "dormant";
  return licenseWrites;
}

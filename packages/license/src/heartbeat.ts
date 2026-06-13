// Optional control-plane heartbeat (CON-34 design §6, CTO confirmation #4).
//
// connected_selfhost ONLY, and only with operator opt-in. OFF entirely for
// sovereign_airgap (the zero-phone-home guarantee). This PR ships the opt-in
// client + the data contract type; the server endpoint is a deliberate
// follow-up stub built only when a connected_selfhost buyer pulls for it.
//
// The payload carries CONTROL-PLANE METADATA ONLY — no brain data, no
// connection contents, no query text, no PII beyond opaque ids already in the
// license. The heartbeat is a REFRESH channel, never a kill channel: a failed
// or refused heartbeat only lets the existing license age on its own clock.

import type { LicenseClaims, LicenseTier } from "./types.js";
import type { CapacityUsage } from "./counters.js";

/** The exact bytes that may leave a connected instance. Zero brain data. */
export interface HeartbeatPayload {
  license_id: string;
  instance_id: string;
  tier: LicenseTier;
  app_version: string;
  counters: {
    workspaces: number;
    seats: number;
    connectors: number;
  };
}

export interface HeartbeatContext {
  instanceId: string;
  appVersion: string;
  usage: CapacityUsage;
}

/** Build the control-plane payload. Pure — asserts the zero-brain-data shape by construction. */
export function buildHeartbeatPayload(claims: LicenseClaims, ctx: HeartbeatContext): HeartbeatPayload {
  return {
    license_id: claims.lic,
    instance_id: ctx.instanceId,
    tier: claims.tier,
    app_version: ctx.appVersion,
    counters: {
      workspaces: ctx.usage.workspaces,
      seats: ctx.usage.seats,
      connectors: ctx.usage.connectors,
    },
  };
}

/** Whether the heartbeat may run at all, given the license and operator opt-in. */
export function heartbeatEnabled(claims: LicenseClaims, operatorOptedIn: boolean): boolean {
  if (claims.tier === "sovereign_airgap") return false; // never, no matter what
  return operatorOptedIn && claims.heartbeat?.mode === "optional" && typeof claims.heartbeat.url === "string";
}

export type HeartbeatResult =
  | { ok: true; renewedToken: string | null }
  | { ok: false; reason: "disabled" | "no_url" | "transport_error" | "rejected" };

/** A minimal injectable transport so the client stays testable and I/O is opt-in. */
export type HeartbeatTransport = (url: string, payload: HeartbeatPayload) => Promise<{ status: number; renewedToken?: string | null }>;

/**
 * Send one heartbeat if enabled. The response MAY carry a freshly signed license
 * (renewal), which the caller imports exactly like an offline import. A failure
 * is non-fatal by design (refresh channel, not kill channel).
 */
export async function sendHeartbeat(
  claims: LicenseClaims,
  ctx: HeartbeatContext,
  operatorOptedIn: boolean,
  transport: HeartbeatTransport,
): Promise<HeartbeatResult> {
  if (!heartbeatEnabled(claims, operatorOptedIn)) return { ok: false, reason: "disabled" };
  const url = claims.heartbeat?.url;
  if (!url) return { ok: false, reason: "no_url" };

  const payload = buildHeartbeatPayload(claims, ctx);
  try {
    const res = await transport(url, payload);
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, renewedToken: res.renewedToken ?? null };
    }
    return { ok: false, reason: "rejected" };
  } catch {
    return { ok: false, reason: "transport_error" };
  }
}

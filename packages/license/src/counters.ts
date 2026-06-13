// Capacity counters (CON-34 design §4 "over-limit handling is also graceful").
//
// Over-limit is the SAME shape as expiry: block creating the N+1 item with a
// clear message, never disrupt the existing N. Capacity is metered, never used
// to tax a read/query (CON-29).

import type { LicenseLimits } from "./types.js";

export type CapacityResource = "workspaces" | "seats" | "connectors";

export interface CapacityUsage {
  workspaces: number;
  seats: number;
  connectors: number;
}

export interface CapacityDecision {
  /** Whether creating one more of this resource is allowed. */
  allowCreate: boolean;
  resource: CapacityResource;
  current: number;
  limit: number | null; // null = unmetered (no limit in the license)
  reason: string;
}

const LIMIT_KEY: Record<CapacityResource, keyof LicenseLimits> = {
  workspaces: "max_workspaces",
  seats: "max_seats",
  connectors: "max_connectors",
};

/**
 * Decide whether one more `resource` may be created given the license limits and
 * current usage. Absent limits (no claim, or a missing field) are treated as
 * unmetered — capacity gating only ever applies when a limit is explicitly set.
 */
export function evaluateCapacity(
  limits: LicenseLimits | undefined,
  resource: CapacityResource,
  usage: CapacityUsage,
): CapacityDecision {
  const current = usage[resource];
  const limit = limits ? limits[LIMIT_KEY[resource]] : undefined;

  if (typeof limit !== "number") {
    return { allowCreate: true, resource, current, limit: null, reason: "unmetered" };
  }
  if (current < limit) {
    return { allowCreate: true, resource, current, limit, reason: "within_limit" };
  }
  return { allowCreate: false, resource, current, limit, reason: "at_limit" };
}

// Single source of truth for billing entitlement.
//
// A workspace is entitled iff it has a Subscription row whose status is one of
// ENTITLED_STATUSES. This one predicate is called by BOTH enforcement points:
//   1. the API hard gate (apps/api/src/middleware/entitlement.ts), and
//   2. the loop-svc ingest + synthesis gate (apps/loop-svc handlers).
//
// Entitlement is derived live from Subscription.status (no cached "paused" flag),
// so the moment a Stripe webhook flips status, the next read reflects it: a lapsed
// workspace re-gates immediately and a paid one resumes on the next loop tick.
//
// New workspaces have no Subscription row -> not entitled (they land on the paywall).
// past_due / canceled / incomplete / unpaid -> not entitled (blocked immediately).

import type { PrismaClient } from "./generated/prisma/index.js";

// The ONLY statuses that grant access. Trialing counts: the 14-day trial is a
// paid-tier experience (card collected up front). Everything else is blocked.
export const ENTITLED_STATUSES: ReadonlySet<string> = new Set(["active", "trialing"]);

/**
 * Billing kill-switch. The paywall (the API hard gate, the loop ingest/synthesis
 * gate, and the web RequireSubscription guard, which all read through
 * isWorkspaceEntitled / getBillingStatus) is ACTIVE only when BILLING_ENABLED is
 * exactly "true". Any other value, INCLUDING UNSET, disables billing: every
 * workspace is treated as entitled and the whole product is open.
 *
 * This is how we launch free (e.g. the Hacker News launch) without touching prod
 * secrets, then plug Stripe back in later by setting BILLING_ENABLED=true. All
 * Stripe code (checkout, webhooks, subscription sync, the mock) stays in place;
 * it is simply unreached while the switch is off.
 */
export function isBillingEnabled(): boolean {
  return process.env["BILLING_ENABLED"] === "true";
}

/**
 * True iff the workspace currently has access (active or trialing subscription).
 *
 * When billing is disabled (the kill-switch above), this is unconditionally true:
 * the paywall is off and every workspace is entitled.
 *
 * The lookup is by the unique workspaceId, so it is tenant-scope-safe under the
 * `prisma` $extends backstop whether or not an ambient workspace context is set
 * (the where carries workspaceId; with a context present it must match, which it
 * does because callers pass their own workspaceId).
 */
export async function isWorkspaceEntitled(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<boolean> {
  if (!isBillingEnabled()) return true;
  const subscription = await prisma.subscription.findUnique({
    where: { workspaceId },
    select: { status: true },
  });
  return subscription !== null && ENTITLED_STATUSES.has(subscription.status);
}

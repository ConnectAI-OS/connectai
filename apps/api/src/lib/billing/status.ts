// Read the workspace's billing status for the Billing page. Derives `entitled`
// from the same predicate the gates use (active|trialing) so the UI and the
// enforcement never disagree.

import type { PrismaClient } from "@connectai/database";
import { ENTITLED_STATUSES, isBillingEnabled } from "@connectai/database";

export interface BillingStatus {
  // null when the workspace has never started a checkout.
  status: string | null;
  entitled: boolean;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

export async function getBillingStatus(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<BillingStatus> {
  const sub = await prisma.subscription.findUnique({
    where: { workspaceId },
    select: { status: true, currentPeriodEnd: true, cancelAtPeriodEnd: true },
  });
  return {
    status: sub?.status ?? null,
    // When billing is off (kill-switch), the workspace is entitled regardless of
    // any Subscription row, so the web guard opens just like the API/loop gates.
    entitled: !isBillingEnabled() || (sub !== null && ENTITLED_STATUSES.has(sub.status)),
    currentPeriodEnd: sub?.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
  };
}

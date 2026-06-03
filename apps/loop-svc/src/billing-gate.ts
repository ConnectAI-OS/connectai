// Billing hard gate for the loop (the second of the two enforcement points; the
// first is the API onRequest middleware). A workspace with no active/trialing
// subscription does NO ingestion or synthesis: each per-workspace worker calls
// this BEFORE claiming any lease or burning concurrency, skips + logs, and leaves
// the existing derived brain intact. The next tick re-enqueues, and the live
// check passes again the moment a Stripe webhook restores entitlement (stateless,
// no paused flag). Consults the same isWorkspaceEntitled predicate the API gate
// uses, so the two never disagree.

import type { PrismaClient } from "@connectai/database";
import { isWorkspaceEntitled } from "@connectai/database";

/**
 * True if the workspace may ingest/synthesize. When false, logs a SKIP line via
 * `log` (so the caller just does `if (!(await loopEntitled(...))) return;`).
 */
export async function loopEntitled(
  prisma: PrismaClient,
  workspaceId: string,
  label: string,
  log: (message: string) => void,
): Promise<boolean> {
  if (await isWorkspaceEntitled(prisma, workspaceId)) return true;
  log(`${label} SKIP: workspace ${workspaceId} not entitled (brain retained)`);
  return false;
}

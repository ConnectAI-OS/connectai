// CON-34 PR2 (CON-51): the self-host license gate for the loop (the ingest /
// synthesis WRITE boundary). This is the selfhost-mode analogue of billing-gate.ts:
// where billing-gate skips ingest for an unentitled workspace, this skips ingest for
// a degraded / unlicensed self-host instance, while leaving the existing derived brain
// fully intact and queryable.
//
// THE LOAD-BEARING GUARANTEE (design §4/§5): a lapsed license makes the brain
// READ-ONLY, never dark. This gate only ever blocks NEW ingest/synthesis writes; the
// query / MCP read handlers never call it. The next loop tick re-checks, so the moment
// an operator imports a fresh license the loop resumes on its own (no paused flag).
//
// Dormant in cloud (resolveDeploymentMode !== "selfhost"): the Stripe billing-gate
// governs there, and the two never both gate the same write (gate.ts mutual exclusion).

import { resolveDeploymentMode } from "@connectai/inference/deployment.js";
import { resolveWriteGate } from "@connectai/license";
import {
  loadSelfHostLicenseState,
  bumpClockHighWaterMark,
  resolveTrustBundle,
  isLicenseEnforcementArmed,
  type PrismaClient,
} from "@connectai/database";

/**
 * True if the loop may ingest/synthesize under the self-host license. When false,
 * logs a SKIP line via `log` (so the caller does `if (!(await loopLicenseAllows(...))) return;`),
 * exactly like loopEntitled. Cloud mode is always allowed here (dormant).
 *
 * The loop tick is the natural HEARTBEAT that advances the monotonic clock
 * high-water-mark (CON-34 design §4 rollback defence): every gated check bumps it
 * best-effort, so the mark advances on a running instance even if its operator
 * never opens the console. The bump is fire-and-forget (a persist failure must
 * never stop ingest); evaluation already reads the persisted mark.
 */
export async function loopLicenseAllowsWrites(
  prisma: PrismaClient,
  label: string,
  log: (message: string) => void,
): Promise<boolean> {
  if (resolveDeploymentMode() !== "selfhost") return true; // dormant: Stripe path governs
  const bundle = resolveTrustBundle();
  if (!isLicenseEnforcementArmed(bundle)) return true; // OSS/eval build with no issuer keys: ungated

  const { state } = await loadSelfHostLicenseState(prisma, { bundle });
  void bumpClockHighWaterMark(prisma).catch(() => {});
  if (resolveWriteGate("selfhost", state.writes) === "block") {
    log(`${label} SKIP: self-host license ${state.status}; ingest paused, existing brain stays queryable`);
    return false;
  }
  return true;
}

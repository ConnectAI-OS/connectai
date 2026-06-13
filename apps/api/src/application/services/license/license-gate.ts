// CON-34 PR2 (CON-51): the self-host license WRITE gate for apps/api.
//
// This is the selfhost-mode analogue of the (currently dormant) Stripe entitlement
// hook. It is called ONLY at write boundaries (connection-create; an ingest-trigger
// route would call it too). The READ paths (query.ts, brain.ts, mcp/*) MUST NEVER
// import or call this module: reads are never gated in any license state (design §5,
// state.ts "reads: allow" is structural). A test asserts the read routes are gate-free.
//
// Composition (the single switch that prevents double-gating, gate.ts):
//   - cloud mode      -> DORMANT: always allow here; the Stripe path governs writes.
//   - selfhost mode   -> the license decision applies: active/grace allow; degraded /
//                        unlicensed / frozen block; over-limit blocks the N+1 connector.
//
// The pure `decideLicenseWrite` is exhaustively unit-tested; the async wrapper just
// gathers deployment mode + re-verified state + live capacity and delegates to it.

import { resolveDeploymentMode, type DeploymentMode } from "@connectai/inference/deployment.js";
import {
  resolveWriteGate,
  type LicenseState,
  type CapacityDecision,
  type CapacityResource,
} from "@connectai/license";
import {
  loadSelfHostLicenseState,
  evaluateCapacityForResource,
  resolveTrustBundle,
  isLicenseEnforcementArmed,
  type PrismaClient,
} from "@connectai/database";

export interface LicenseWriteDecision {
  /** Whether the NEW write (connection-create / ingest) may proceed. */
  allowed: boolean;
  /** Machine reason: dormant | active | grace | degraded | unlicensed | frozen | over_limit. */
  reason: string;
  /** Human-facing, actionable message when blocked (the state banner or an over-limit note). */
  message: string | null;
  /** The evaluated license state (null in cloud / dormant). */
  state: LicenseState | null;
}

/**
 * Pure write decision. No I/O: takes the resolved deployment mode, the evaluated
 * license state, and an optional capacity decision, and returns allow/block.
 *
 * In `cloud` mode the license layer is dormant and ALWAYS allows here (Stripe
 * governs), regardless of `state` (resolveWriteGate returns "dormant"). In
 * `selfhost` mode a blocking license state blocks; an allowing state still blocks
 * when capacity is at the limit (over-limit is graceful: block the N+1, keep the N).
 */
export function decideLicenseWrite(args: {
  mode: DeploymentMode;
  state: LicenseState | null;
  capacity?: CapacityDecision;
}): LicenseWriteDecision {
  const { mode, state, capacity } = args;

  // Dormant in cloud (resolveWriteGate ignores the writes arg and returns "dormant").
  // In selfhost mode a null state means "no license evaluated" -> fail closed to block,
  // never silently allow. The async wrapper always supplies a real state in selfhost;
  // this default just keeps the pure function safe.
  const gate = resolveWriteGate(mode, state?.writes ?? "block");
  if (gate === "dormant") {
    return { allowed: true, reason: "dormant", message: null, state: null };
  }

  if (gate === "block") {
    return {
      allowed: false,
      reason: state?.status ?? "unlicensed",
      message:
        state?.banner ??
        "No valid license found. Import your signed license to enable new connections and ingestion.",
      state: state ?? null,
    };
  }

  // License allows writes (active / grace). Over-limit is the same graceful shape.
  if (capacity && !capacity.allowCreate) {
    return {
      allowed: false,
      reason: "over_limit",
      message: `License limit reached: ${capacity.current}/${capacity.limit} ${capacity.resource}. Existing ${capacity.resource} keep working; renew or upgrade to add more.`,
      state: state ?? null,
    };
  }

  return { allowed: true, reason: state?.status ?? "active", message: null, state: state ?? null };
}

export interface LicenseGateOptions {
  /** Override the resolved deployment mode (tests). */
  mode?: DeploymentMode;
  /** Current wall-clock epoch millis (tests / clock-rollback drive). */
  nowMs?: number;
  /** The capacity resource to enforce for this write (default: connectors). */
  resource?: CapacityResource;
}

/**
 * Evaluate whether a connection-create (or other NEW write) is permitted under the
 * self-host license. Resolves deployment mode, re-verifies + evaluates the stored
 * license, and applies the connector capacity limit. Cloud mode short-circuits to
 * allow (dormant) WITHOUT touching the license tables.
 */
export async function evaluateConnectionCreateLicense(
  prisma: PrismaClient,
  opts: LicenseGateOptions = {},
): Promise<LicenseWriteDecision> {
  const mode = opts.mode ?? resolveDeploymentMode();
  const bundle = resolveTrustBundle();
  // Dormant in cloud, and dormant in a selfhost build with NO issuer keys bundled
  // (an unlicensed-by-design OSS / eval / demo image: never gate, never brick it).
  if (mode !== "selfhost" || !isLicenseEnforcementArmed(bundle)) {
    return { allowed: true, reason: "dormant", message: null, state: null };
  }

  const { state, claims } = await loadSelfHostLicenseState(prisma, { nowMs: opts.nowMs, bundle });
  const resource = opts.resource ?? "connectors";
  // Only meaningful when the state would otherwise allow; cheap enough to always compute.
  const capacity = await evaluateCapacityForResource(prisma, claims, resource);
  return decideLicenseWrite({ mode, state, capacity });
}

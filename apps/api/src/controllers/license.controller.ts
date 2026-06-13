// CON-34 PR2 (CON-51): the self-host license controller.
//
//   GET  /license         -> the evaluated license state (console banner + limits-vs-usage).
//   POST /license/import   -> verify a pasted/uploaded signed token against the bundled
//                             trust bundle, persist it, return the new state.
//
// CONTROL-PLANE ONLY: these handlers read/write the SelfHostLicense control-plane
// table and capacity COUNTS. They never read, touch, or transmit brain data. The
// status path is a READ that reports state; it does NOT gate (no write boundary here),
// so it never blocks. Import is verify-gated: an unverifiable token is never persisted.

import {
  importSelfHostLicense,
  loadSelfHostLicenseState,
  loadCapacityUsage,
  bumpClockHighWaterMark,
  resolveTrustBundle,
  isLicenseEnforcementArmed,
  type PrismaClient,
} from "@connectai/database";
import { resolveDeploymentMode, type DeploymentMode } from "@connectai/inference/deployment.js";
import type { ApiRequest, ApiResponse, InferResponseData } from "../transport/types.js";
import type {
  GetLicenseStatusSchema,
  PostLicenseImportSchema,
} from "../openapi/registry.js";

type LicenseStatusData = InferResponseData<GetLicenseStatusSchema>;

// Friendly, actionable copy per verify failure (no raw token, no internals leaked).
const VERIFY_MESSAGE: Record<string, string> = {
  missing_token: "No license token provided.",
  untrusted_kid: "This license was not signed by a key this instance trusts. Check you imported the right file, or update your trust bundle.",
  bad_signature: "This license signature is invalid. The file may be corrupted or was not issued by ConnectAI.",
  malformed: "This does not look like a valid license token.",
  bad_claims: "This license is missing required fields.",
};

/** Build the console/banner status payload from the current persisted license. */
async function buildLicenseStatus(
  prisma: PrismaClient,
  mode: DeploymentMode,
): Promise<LicenseStatusData> {
  if (mode !== "selfhost" || !isLicenseEnforcementArmed(resolveTrustBundle())) {
    // Dormant: cloud (Stripe governs), or a selfhost OSS/eval build with no issuer
    // keys bundled (unlicensed-by-design, enforcement off). Report unarmed.
    return {
      armed: false,
      status: null,
      writes: null,
      tier: null,
      expiresAt: null,
      graceDaysRemaining: 0,
      banner: null,
      usage: null,
      limits: null,
    };
  }

  // Reading state is a good moment to advance the monotonic clock high-water-mark
  // (infrequent, not on a hot read path), tightening the clock-rollback defence.
  await bumpClockHighWaterMark(prisma);

  const { state, claims } = await loadSelfHostLicenseState(prisma);
  const usage = await loadCapacityUsage(prisma);
  return {
    armed: true,
    status: state.status,
    writes: state.writes,
    tier: claims?.tier ?? null,
    expiresAt: claims?.exp ?? null,
    graceDaysRemaining: state.graceDaysRemaining,
    banner: state.banner,
    usage,
    limits: claims?.limits ?? null,
  };
}

export function createLicenseController(prisma: PrismaClient) {
  return {
    async status(): Promise<ApiResponse<GetLicenseStatusSchema>> {
      const mode = resolveDeploymentMode();
      return { ok: true, data: await buildLicenseStatus(prisma, mode) };
    },

    async import(
      req: ApiRequest<PostLicenseImportSchema>,
    ): Promise<ApiResponse<PostLicenseImportSchema>> {
      const result = await importSelfHostLicense(prisma, req.body.token);
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: "LICENSE_INVALID",
            message: VERIFY_MESSAGE[result.reason] ?? "This license could not be verified.",
            statusHint: 400,
          },
        };
      }
      const mode = resolveDeploymentMode();
      return { ok: true, data: await buildLicenseStatus(prisma, mode) };
    },
  };
}

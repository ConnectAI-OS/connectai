// Deployment-mode resolver for the self-host inference guard (S3 / TASK-5).
//
// connectai ships ONE image that runs in two deployment modes:
//   - "cloud"    (default): the multi-tenant SaaS. The billed Vercel AI Gateway
//                 is the production inference path, exactly as today.
//   - "selfhost": an operator's own box. ConnectAI's billed gateway MUST be
//                 structurally unreachable (REQ-E5/O3/O4/W4, AC-5): the operator
//                 runs on local Ollama (default) or their OWN hosted BYO key.
//
// This resolver is the single source of truth for "is the self-host guard
// armed?". It carries NO provider SDK import and is free of the chokepoint
// concern; gateway.ts (the chokepoint) consults it to fail closed.
//
// FAIL-CLOSED on bad config: an unrecognized COBRAIN_DEPLOYMENT_MODE value
// THROWS rather than defaulting to cloud. A typo ("selfhsot", "self_host")
// must never silently re-open the billed gateway on a self-hoster's box; a
// loud boot-time config error is the safe failure. Unset / empty defaults to
// cloud (the SaaS, where the gateway is intended).

export type DeploymentMode = "cloud" | "selfhost";

/** The env var that selects the deployment mode. */
export const COBRAIN_DEPLOYMENT_MODE_ENV = "COBRAIN_DEPLOYMENT_MODE";

/**
 * Resolve the deployment mode from COBRAIN_DEPLOYMENT_MODE.
 *
 * - unset / "" / whitespace  -> "cloud"
 * - "cloud"                  -> "cloud" (case-insensitive)
 * - "selfhost" / "self-host" -> "selfhost" (case-insensitive)
 * - anything else            -> throws (fail-closed config error)
 */
export function resolveDeploymentMode(): DeploymentMode {
  const raw = (process.env[COBRAIN_DEPLOYMENT_MODE_ENV] ?? "").trim().toLowerCase();
  if (raw === "") return "cloud";
  if (raw === "cloud") return "cloud";
  if (raw === "selfhost" || raw === "self-host") return "selfhost";
  throw new Error(
    `${COBRAIN_DEPLOYMENT_MODE_ENV} has an unrecognized value ${JSON.stringify(
      process.env[COBRAIN_DEPLOYMENT_MODE_ENV],
    )}; expected "cloud" (default) or "selfhost". Refusing to default to cloud on an ambiguous value (a typo must not re-open the billed gateway on a self-host box).`,
  );
}

/** Convenience predicate: true when the self-host gateway guard is armed. */
export function isSelfHost(): boolean {
  return resolveDeploymentMode() === "selfhost";
}

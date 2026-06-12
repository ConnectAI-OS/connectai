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

/** The env var that selects the inference provider (ollama / byo / unset=gateway). */
export const COBRAIN_INFERENCE_PROVIDER_ENV = "COBRAIN_INFERENCE_PROVIDER";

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

/**
 * The runtime inference mode, as a single SDK-free source of truth shared by the
 * dispatch resolvers (models.ts resolveDefaultModel / resolveDefaultEmbeddingModel)
 * and the operator health probe (apps/api component-health). It MUST use the SAME
 * STRICT provider matching the dispatchers use, or the health surface diverges from
 * what the brain actually does:
 *   - COBRAIN_INFERENCE_PROVIDER === "ollama" -> "local"  (exact match, NO trim/lowercase)
 *   - COBRAIN_INFERENCE_PROVIDER === "byo"    -> "byo"     (exact match)
 *   - anything else (incl. "OLLAMA", " ollama ", unset)   -> "hosted" (the ConnectAI gateway)
 *
 * The strictness is deliberate and load-bearing: resolveDefaultModel routes on
 * `provider === "ollama"` with no normalization, so a value like "OLLAMA" falls
 * through to the GATEWAY default (which fail-closes in self-host mode). A health
 * probe that normalized casing would report "ok: local" while every real call
 * fail-closes; reporting "hosted" here keeps the probe honest about dispatch.
 *
 * This resolver carries NO provider SDK import (it lives in deployment.ts, the
 * SDK-free leaf, exported via the @connectai/inference "./deployment.js" subpath),
 * so apps/api can import it without dragging the AI SDK module graph into a cheap
 * health probe.
 *
 * It also incorporates the deployment mode so it is the single place that knows the
 * inference posture: a hosted mode resolves to "hosted" only after resolveDeploymentMode
 * has validated COBRAIN_DEPLOYMENT_MODE (so a bad deployment-mode value still surfaces
 * loudly via the fail-closed throw, never a silently-wrong "hosted").
 */
export type InferenceMode = "local" | "byo" | "hosted";

export function resolveInferenceMode(): InferenceMode {
  const provider = process.env[COBRAIN_INFERENCE_PROVIDER_ENV];
  if (provider === "ollama") return "local";
  if (provider === "byo") return "byo";
  // Hosted (ConnectAI gateway) is the only remaining posture. Validate the
  // deployment mode so a typo'd COBRAIN_DEPLOYMENT_MODE fails closed here too,
  // exactly as the dispatch resolvers fail closed via assertSelfHostGatewayAllowed.
  resolveDeploymentMode();
  return "hosted";
}

/**
 * Thrown when, in self-host deployment mode, ANY path tries to reach
 * ConnectAI's billed Vercel gateway (text or embeddings). The message names
 * the remediation so an operator can self-serve. Lives here (not in gateway.ts)
 * so the model resolvers can run the SAME fail-closed check WITHOUT importing
 * the gateway SDK module graph; gateway.ts re-exports it for the chokepoint.
 */
export class SelfHostGatewayForbiddenError extends Error {
  constructor() {
    super(
      "ConnectAI's hosted inference gateway is forbidden in self-host deployment " +
        "mode (COBRAIN_DEPLOYMENT_MODE=selfhost). Operator data must never reach " +
        "ConnectAI inference. Configure local inference (COBRAIN_INFERENCE_PROVIDER=ollama, " +
        "the default) or a bring-your-own hosted provider (COBRAIN_INFERENCE_PROVIDER=byo " +
        "with BYO_INFERENCE_BASE_URL + BYO_INFERENCE_API_KEY).",
    );
    this.name = "SelfHostGatewayForbiddenError";
  }
}

/**
 * Fail-closed assertion: throws SelfHostGatewayForbiddenError in self-host
 * deployment mode, no-op in cloud mode. The chokepoint (gateway.ts) calls this
 * at every gateway-provider invocation (the structural guarantee); the model
 * resolvers call it as a defence-in-depth early signal.
 */
export function assertSelfHostGatewayAllowed(): void {
  if (resolveDeploymentMode() === "selfhost") {
    throw new SelfHostGatewayForbiddenError();
  }
}

/**
 * Boot-time coherence assertion (S3 / sec-1, belt-and-suspenders): refuse to
 * boot a HALF-CONFIGURED self-host instance.
 *
 * The self-host inference signal is COBRAIN_INFERENCE_PROVIDER ∈ {ollama, byo}.
 * Selecting one of those providers means the operator intends a self-host
 * deployment, where ConnectAI's billed gateway must be structurally forbidden.
 * If that signal is set while COBRAIN_DEPLOYMENT_MODE is NOT selfhost, the
 * fail-closed inference guard is DORMANT (it only arms in selfhost mode), so
 * the instance would silently run with the guard OFF. That is the exact gap a
 * silent misconfiguration would leave open, so we make it a LOUD startup error
 * rather than a quiet run in the wrong mode.
 *
 * Symmetric and minimal:
 *   - ollama + selfhost   -> ok (armed, intended)
 *   - byo    + selfhost   -> ok (armed, intended)
 *   - ollama + unset/cloud -> THROW (self-host signal, guard not armed)
 *   - byo    + unset/cloud -> THROW (self-host signal, guard not armed)
 *   - gateway (provider unset) + anything -> ok (cloud/prod path, no signal)
 *
 * Cloud / prod boot is UNAFFECTED: with no self-host inference signal set there
 * is nothing to assert, so this is a no-op on the multi-tenant SaaS.
 *
 * Called once from each service boot path (apps/api buildServer, apps/loop-svc
 * main) so a misconfigured self-host fails fast on startup.
 */
export function assertDeploymentInferenceCoherent(): void {
  const provider = (process.env[COBRAIN_INFERENCE_PROVIDER_ENV] ?? "")
    .trim()
    .toLowerCase();
  // No self-host inference signal -> nothing to assert (cloud/prod default path).
  if (provider !== "ollama" && provider !== "byo") return;
  // A self-host inference provider is selected: the deployment mode MUST be
  // selfhost, or the fail-closed inference privacy guard is not armed.
  if (resolveDeploymentMode() === "selfhost") return;
  throw new Error(
    `refusing to boot: ${COBRAIN_INFERENCE_PROVIDER_ENV}=${provider} implies self-host ` +
      `but ${COBRAIN_DEPLOYMENT_MODE_ENV} != selfhost; set ${COBRAIN_DEPLOYMENT_MODE_ENV}=selfhost ` +
      `to arm the inference privacy guard (operator data never reaches ConnectAI inference).`,
  );
}

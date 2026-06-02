// Default-deny (fail-closed) environment-mode helper.
//
// Dev-only backdoors (the dev-auth shim, the dev-stub act port) must be
// PROVABLY impossible in production. Gating them on `NODE_ENV !== 'production'`
// is FAIL-OPEN: an unknown or missing NODE_ENV ('', undefined, 'Production',
// 'prod', 'staging', a typo) would enable the backdoor.
//
// This helper inverts the default: non-prod is TRUE only when NODE_ENV is
// EXACTLY 'development' or 'test'. EVERYTHING ELSE (including undefined, '',
// 'production', 'staging', and any typo) is treated as production. So a
// backdoor only arms when the environment is explicitly and recognizably a
// development or test environment, and never otherwise.
//
// No em dashes (CLAUDE.md).

/** The only two NODE_ENV values that count as non-production. */
const NON_PROD_NODE_ENVS = new Set(["development", "test"]);

/**
 * True ONLY when NODE_ENV is exactly 'development' or 'test'. Every other value
 * (undefined, '', 'production', 'staging', 'Production', 'prod', typos) is
 * treated as production (default-deny / fail-closed).
 */
export function isNonProdEnv(): boolean {
  const nodeEnv = process.env["NODE_ENV"];
  return nodeEnv !== undefined && NON_PROD_NODE_ENVS.has(nodeEnv);
}

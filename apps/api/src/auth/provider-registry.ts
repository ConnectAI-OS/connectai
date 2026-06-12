// Provider registry: the single place that turns the resolved AUTH_MODE into the live
// IdentityProvider the auth seam (middleware/auth.ts verifyToUid) verifies through. Lazy + cached:
// the provider is constructed on first use and reused for the process, so the auth hook does not
// rebuild it per request. The default (AUTH_MODE unset) is firebase, keeping the cloud path
// behavior-identical.

import { resolveAuthMode } from "./auth-mode.js";
import type { AuthMode, IdentityProvider } from "./identity-provider.js";
import { FirebaseIdentityProvider } from "./firebase-provider.js";
import { LocalIdentityProvider } from "./local-provider.js";
import { OidcIdentityProvider } from "./oidc-provider.js";

let cached: { mode: AuthMode; provider: IdentityProvider } | null = null;

function build(mode: AuthMode): IdentityProvider {
  switch (mode) {
    case "firebase":
      return new FirebaseIdentityProvider();
    case "local":
      return new LocalIdentityProvider();
    case "oidc":
      return new OidcIdentityProvider();
    default:
      // Exhaustive: a new AuthMode member is a COMPILE error here, not a silent missing provider.
      return assertNeverMode(mode);
  }
}

/** Exhaustiveness guard: forces a compile error if an AuthMode case is missing in build() above. */
function assertNeverMode(mode: never): never {
  throw new Error(`unhandled AuthMode ${String(mode)}`);
}

/**
 * The IdentityProvider for the resolved AUTH_MODE, built once and cached. Re-resolves the mode on
 * each call but rebuilds only when the mode changes (so a test flipping AUTH_MODE after a reset
 * gets the new provider; production never changes mode mid-process).
 */
export function getIdentityProvider(): IdentityProvider {
  const mode = resolveAuthMode();
  if (cached && cached.mode === mode) return cached.provider;
  const provider = build(mode);
  cached = { mode, provider };
  return provider;
}

// Test-only: drop the cached provider so a test can exercise a different AUTH_MODE in the same
// process. Never called in production code.
export function __resetProviderRegistryForTest(): void {
  cached = null;
}

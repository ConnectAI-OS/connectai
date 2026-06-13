// CON-34 PR2: resolve the trust bundle the import endpoint verifies against.
//
// The trust anchor is a small `{ kid -> ed25519 public key }` blob pinned into
// the instance build (design §3). @connectai/license ships DEFAULT_TRUST_BUNDLE
// EMPTY and fail-closed (no key -> every token is untrusted_kid -> the instance
// behaves UNLICENSED rather than ACTIVE), so the real public keys are INJECTED at
// image-build / deploy time, never committed.
//
// This resolver is that injection seam: it merges DEFAULT_TRUST_BUNDLE with an
// env-provided JSON blob (CONNECTAI_LICENSE_TRUST_BUNDLE = `{"kid":"<b64url-pub>"}`).
// The CI/release tooling that wires the real keys into the env is a follow-up
// (it lives with the offline issuer, out of scope here); this is the runtime
// contract that tooling targets, and the seam a test injects a generated key
// through. The SIGNING (private) key never reaches an instance: only public keys
// live here (design §3).
//
// SECURITY: only PUBLIC keys belong in this env var. A malformed blob is ignored
// (fail-closed: fall back to the bundled default rather than trusting garbage),
// with a single warning so a misconfigured deploy is visible in the logs.
//
// No em dashes (CLAUDE.md).

import { DEFAULT_TRUST_BUNDLE, type TrustBundle } from "@connectai/license";

export const LICENSE_TRUST_BUNDLE_ENV = "CONNECTAI_LICENSE_TRUST_BUNDLE";

let warned = false;

/**
 * The effective trust bundle: the build-time default overlaid with any
 * env-injected public keys. Env keys win on a kid collision (an operator-imported
 * rotation supersedes a stale baked key). Returns the (empty, fail-closed) default
 * when the env var is absent or malformed.
 */
export function resolveTrustBundle(): TrustBundle {
  const raw = (process.env[LICENSE_TRUST_BUNDLE_ENV] ?? "").trim();
  if (raw === "") return DEFAULT_TRUST_BUNDLE;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (!warned) {
      console.warn(
        `[license] ${LICENSE_TRUST_BUNDLE_ENV} is not valid JSON; ignoring it and falling back to the bundled trust keys (fail-closed).`,
      );
      warned = true;
    }
    return DEFAULT_TRUST_BUNDLE;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (!warned) {
      console.warn(
        `[license] ${LICENSE_TRUST_BUNDLE_ENV} is not a { kid -> publicKey } object; ignoring it (fail-closed).`,
      );
      warned = true;
    }
    return DEFAULT_TRUST_BUNDLE;
  }

  const overlay: TrustBundle = {};
  for (const [kid, key] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof key === "string" && key.length > 0) overlay[kid] = key;
  }
  return { ...DEFAULT_TRUST_BUNDLE, ...overlay };
}

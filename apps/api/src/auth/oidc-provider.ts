// OidcIdentityProvider: the bring-your-own-IdP self-host auth path (AUTH_MODE=oidc). It verifies
// an inbound OIDC id token against the configured issuer's JWKS and audience using jose, then maps
// the verified token to a stable, namespaced subject `oidc:<iss>:<sub>` (written to
// User.authSubjectId). Namespacing by issuer keeps subjects collision-free if the instance ever
// trusts more than one issuer, and keeps them disjoint from the firebase (`<uid>`) and local
// (`local:<uuid>`) subject spaces.
//
// Config (env, NOT secrets):
//   - OIDC_ISSUER:   the expected `iss` claim (also the subject namespace).
//   - OIDC_JWKS_URI: the issuer's JWKS endpoint (jose fetches + caches the signing keys).
//   - OIDC_AUDIENCE: the expected `aud` claim (this instance's client id).
// jwtVerify enforces signature + issuer + audience + exp; any failure (bad signature, wrong
// issuer, wrong audience, expired, missing config) becomes { ok:false } and is NEVER thrown to the
// client (mirrors the Firebase/Local providers).

import { createRemoteJWKSet, jwtVerify } from "jose";
import type { CredentialSource, IdentityProvider, VerifyResult } from "./identity-provider.js";

// jose's createRemoteJWKSet returns a key-resolver function; we cache it per-process so the JWKS is
// fetched lazily once (jose also caches the keys behind it). Keyed on the JWKS URI so a config
// change (or a test resetting modules) rebuilds it.
type JwksResolver = ReturnType<typeof createRemoteJWKSet>;
let cachedJwks: { uri: string; resolver: JwksResolver } | null = null;

function getJwks(jwksUri: string): JwksResolver {
  if (cachedJwks && cachedJwks.uri === jwksUri) return cachedJwks.resolver;
  const resolver = createRemoteJWKSet(new URL(jwksUri));
  cachedJwks = { uri: jwksUri, resolver };
  return resolver;
}

export class OidcIdentityProvider implements IdentityProvider {
  readonly mode = "oidc" as const;

  async verify(credential: string, source: CredentialSource): Promise<VerifyResult> {
    // An OIDC id token verifies identically whether it arrived as a Bearer token or the __session
    // cookie, so `source` does not branch the logic; it stays in the signature for the seam.
    void source;
    const issuer = process.env["OIDC_ISSUER"]?.trim();
    const jwksUri = process.env["OIDC_JWKS_URI"]?.trim();
    const audience = process.env["OIDC_AUDIENCE"]?.trim();
    if (!issuer || !jwksUri || !audience) {
      return { ok: false, error: "OIDC is not configured (OIDC_ISSUER/OIDC_JWKS_URI/OIDC_AUDIENCE)" };
    }
    try {
      const jwks = getJwks(jwksUri);
      const { payload } = await jwtVerify(credential, jwks, { issuer, audience });
      if (typeof payload.sub !== "string" || payload.sub.length === 0) {
        return { ok: false, error: "no subject" };
      }
      // Namespace the subject by the verified issuer so it is stable and collision-free.
      return { ok: true, subject: `oidc:${issuer}:${payload.sub}` };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "verify failed" };
    }
  }
}

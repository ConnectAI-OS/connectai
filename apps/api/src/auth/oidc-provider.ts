// OidcIdentityProvider: the bring-your-own-IdP self-host auth path (AUTH_MODE=oidc). It verifies
// an inbound OIDC id token against the configured issuer's JWKS and audience using jose, then maps
// the verified token to a stable, namespaced subject (written to User.authSubjectId). Namespacing
// by issuer keeps subjects collision-free if the instance ever trusts more than one issuer, and
// keeps them disjoint from the firebase (`<uid>`) and local (`local:<uuid>`) subject spaces.
//
// SUBJECT ENCODING (cor-1): the subject is written to User.authSubjectId and later re-verified
// through middleware/auth.ts, which gates the value on UID_PATTERN = /^[a-zA-Z0-9_:-]{1,128}$/. A
// raw issuer URL ("https://issuer.example.com/") contains '/' and '.', both EXCLUDED by that
// pattern, so a naive `oidc:<iss>:<sub>` subject would fail the gate and the whole OIDC verify path
// would be silently broken. The issuer is therefore base64url-encoded (alphabet A-Za-z0-9-_, all
// allowed) into the subject. The `sub` claim is also base64url-encoded so a provider that emits a
// sub with excluded chars (some IdPs use emails or URIs as sub) cannot reintroduce a gate failure.
// Resulting shape: `oidc:<base64url(iss)>:<base64url(sub)>`, which always matches UID_PATTERN
// (subject to the 128-char length cap, same as every other subject space).
//
// Config (env, NOT secrets):
//   - OIDC_ISSUER:   the expected `iss` claim (also the subject namespace).
//   - OIDC_JWKS_URI: the issuer's JWKS endpoint (jose fetches + caches the signing keys).
//   - OIDC_AUDIENCE: the expected `aud` claim (this instance's client id).
// jwtVerify enforces signature + issuer + audience + exp; any failure (bad signature, wrong
// issuer, wrong audience, expired, missing config) becomes { ok:false } and is NEVER thrown to the
// client (mirrors the Firebase/Local providers).
//
// SCOPE: this provider makes the VERIFY layer functional. The OIDC web LOGIN flow (the redirect /
// callback that mints the __session cookie) is deferred; the web client makes AUTH_MODE=oidc an
// explicit branch rather than falling through to Firebase.

import { createRemoteJWKSet, jwtVerify } from "jose";
import type { IdentityProvider, VerifyResult } from "./identity-provider.js";

// base64url (RFC 4648 §5, no padding): alphabet is A-Za-z0-9-_, every char of which is allowed by
// the UID_PATTERN gate, so encoding the issuer/sub into the subject can never produce an excluded
// char (no '/', '.', '+', '=', '@').
function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64url");
}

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

  // An OIDC id token verifies identically whether it arrived as a Bearer token or the __session
  // cookie, so `source` does not branch the logic and is dropped from the signature (TS allows an
  // implementing method to take fewer params; the repo eslint flags an unused arg; ts-4).
  async verify(credential: string): Promise<VerifyResult> {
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
      // Namespace the subject by the verified issuer so it is stable and collision-free, and encode
      // both issuer and sub as base64url so the result always satisfies UID_PATTERN downstream (no
      // '/' or '.' from a URL issuer or a URI/email sub). See the header note (cor-1).
      return { ok: true, subject: `oidc:${b64url(issuer)}:${b64url(payload.sub)}` };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "verify failed" };
    }
  }
}

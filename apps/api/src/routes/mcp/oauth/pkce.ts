// PKCE (RFC 7636) S256 helpers.
//
// PKCE is mandatory (OAuth 2.1 / the MCP authorization spec): the client sends a
// code_challenge = base64url(sha256(code_verifier)) at /authorize and the matching
// code_verifier at /token. Only S256 is supported (the `plain` method is refused).
// No em dashes (CLAUDE.md).

import { createHash } from "node:crypto";

/** base64url(sha256(input)). */
export function sha256Base64Url(input: string): string {
  return createHash("sha256").update(input).digest("base64url");
}

/** The S256 code_challenge for a given code_verifier. */
export function pkceChallengeFor(verifier: string): string {
  return sha256Base64Url(verifier);
}

/** True iff the verifier matches the stored S256 challenge. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!verifier || !challenge) return false;
  return pkceChallengeFor(verifier) === challenge;
}

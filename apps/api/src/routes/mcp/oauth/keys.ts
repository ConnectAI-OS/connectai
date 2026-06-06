// M2 signing-key resolution for the MCP OAuth access JWT (ES256).
//
// Production: the private JWK is provided via the MCP_OAUTH_SIGNING_JWK env, which
// the deploy sources from the Infisical vault (the same pattern as the other
// secrets, e.g. STRIPE_SECRET_KEY: the secret lives in the vault and is surfaced
// as an env, never in the DB or in logs). Non-prod: if no JWK is configured we
// generate an EPHEMERAL keypair so the dev stack runs key-free (tokens then do not
// survive a restart, which is fine in dev). Prod with no key fails closed. The
// public JWK is published at /.well-known/jwks.json so the RS verifier and any
// external validator can verify signatures. No em dashes (CLAUDE.md).

import { generateKeyPair, importJWK, exportJWK, type KeyLike, type JWK } from "jose";
import { isNonProdEnv } from "../../../lib/env-mode.js";

export interface SigningKey {
  privateKey: KeyLike;
  publicKey: KeyLike;
  kid: string;
  /** The PUBLIC JWK (no private `d`), for /.well-known/jwks.json. */
  publicJwk: JWK;
}

let _cached: SigningKey | undefined;
let _override: SigningKey | null = null;

/** Test-only override (mirrors the inference/runtime-deps __set*ForTests seams). */
export function __setSigningKeyForTests(key: SigningKey | null): void {
  if (!isNonProdEnv()) {
    throw new Error("__setSigningKeyForTests must not be called in production");
  }
  _override = key;
  _cached = undefined;
}

function publicFromPrivateJwk(jwk: JWK, kid: string): JWK {
  // Strip the private component; keep only the public EC fields.
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, kid, alg: "ES256", use: "sig" };
}

async function fromPrivateJwk(jwk: JWK): Promise<SigningKey> {
  const kid = jwk.kid ?? "mcp-oauth";
  const privateKey = (await importJWK(jwk, "ES256")) as KeyLike;
  const publicJwk = publicFromPrivateJwk(jwk, kid);
  const publicKey = (await importJWK(publicJwk, "ES256")) as KeyLike;
  return { privateKey, publicKey, kid, publicJwk };
}

async function generateEphemeral(): Promise<SigningKey> {
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  const kid = "mcp-oauth-ephemeral";
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" } as JWK;
  return { privateKey, publicKey, kid, publicJwk };
}

/**
 * Resolve the MCP OAuth signing key. Order: test override, cached, the
 * MCP_OAUTH_SIGNING_JWK env (prod, vault-sourced), then a non-prod ephemeral
 * fallback. In production with no key configured this throws (fail closed).
 */
export async function getSigningKey(): Promise<SigningKey> {
  if (_override) return _override;
  if (_cached) return _cached;

  const jwkJson = process.env["MCP_OAUTH_SIGNING_JWK"];
  if (jwkJson) {
    _cached = await fromPrivateJwk(JSON.parse(jwkJson) as JWK);
    return _cached;
  }

  if (isNonProdEnv()) {
    _cached = await generateEphemeral();
    console.warn(
      "[mcp-oauth] no MCP_OAUTH_SIGNING_JWK set: using an EPHEMERAL signing key (dev only; " +
        "minted tokens will not survive an api restart).",
    );
    return _cached;
  }

  throw new Error(
    "MCP OAuth signing key not configured: set MCP_OAUTH_SIGNING_JWK (sourced from the vault) in production.",
  );
}

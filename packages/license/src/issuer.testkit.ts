// Issuer-side test kit. NOT part of the public API and NOT shipped to instances
// (it is not re-exported from index.ts). The real signing key lives only in
// ConnectAI's offline license-issuer; these helpers let the offline tests mint
// real, verifiable tokens so verify.ts / state.ts can be exercised end-to-end.

import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { signV4Public, base64UrlEncode } from "./paseto-v4.js";
import type { LicenseClaims } from "./types.js";

export interface IssuerKeypair {
  privateKey: KeyObject;
  /** Raw 32-byte Ed25519 public key, base64url — the form stored in a trust bundle. */
  publicKeyRaw: string;
}

export function generateIssuerKeypair(): IssuerKeypair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" }) as { x: string };
  // jwk.x is already base64url with no padding.
  return { privateKey, publicKeyRaw: jwk.x };
}

/** Mint a v4.public license token with a `kid` footer. */
export function mintLicense(claims: LicenseClaims, key: KeyObject, kid: string): string {
  const footer = JSON.stringify({ kid });
  return signV4Public(JSON.stringify(claims), key, footer);
}

/** Convenience: ISO string from epoch millis for building claim times in tests. */
export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** A baseline valid claim set; override fields per test. */
export function baseClaims(overrides: Partial<LicenseClaims> = {}): LicenseClaims {
  const now = 1_700_000_000_000; // fixed epoch for determinism
  return {
    lic: "11111111-1111-1111-1111-111111111111",
    tier: "connected_selfhost",
    iat: iso(now),
    exp: iso(now + 365 * 86_400_000),
    grace_days: 30,
    limits: { max_workspaces: 5, max_seats: 25, max_connectors: 10 },
    ...overrides,
  };
}

export { base64UrlEncode };

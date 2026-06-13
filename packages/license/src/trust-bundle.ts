// Trust bundle: the pinned set of Ed25519 public keys an instance trusts to
// have signed its license (CON-34 design §3).
//
// The bundle is `{ kid -> raw base64url Ed25519 public key }`, baked into the
// instance build. Rotation is kid-based: ship current + next public key so a
// rotation never bricks an existing air-gap box, and an air-gap operator rotates
// by importing a new SIGNED trust bundle out of band. The signing PRIVATE key
// lives only in the offline issuer — never here, never in the repo, never in a
// customer image.

import { publicKeyFromRaw } from "./paseto-v4.js";
import type { KeyObject } from "node:crypto";

/** Map of key id -> raw base64url-encoded Ed25519 public key (32 bytes). */
export type TrustBundle = Record<string, string>;

/**
 * The build-time trust bundle. Real public keys are injected at image-build
 * time (CI / release tooling), NOT committed here. Empty by default so a
 * misbuilt image trusts nothing (fail-closed: no key -> every token is
 * `untrusted_kid` -> the instance behaves UNLICENSED rather than ACTIVE).
 */
export const DEFAULT_TRUST_BUNDLE: TrustBundle = Object.freeze({});

/**
 * Resolve a kid to a usable public KeyObject from a bundle.
 * Returns null when the kid is unknown or the stored key is malformed.
 */
export function resolveTrustedKey(bundle: TrustBundle, kid: string): KeyObject | null {
  const raw = bundle[kid];
  if (typeof raw !== "string") return null;
  return publicKeyFromRaw(raw);
}

/** All kids known to a bundle (used when a token omits a footer kid). */
export function trustedKids(bundle: TrustBundle): string[] {
  return Object.keys(bundle);
}

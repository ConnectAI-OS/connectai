// The instance-level HS256 signing key for self-host (AUTH_MODE=local) sessions. Sourced from the
// vault (Infisical in prod, the local AES store in dev) under selfhost_session_signing_key, NEVER
// from env and NEVER logged. Generated on first use (32 random bytes), persisted base64, and cached
// for the process. readSecret throws "Secret not found" on an absent key (it does not return null),
// so the read is wrapped in try/catch and a miss falls through to generate-and-persist.

import { randomBytes } from "node:crypto";
import { readSecret, writeSecret } from "@connectai/vault";

const KEY_NAME = "selfhost_session_signing_key";

let cached: Uint8Array | null = null;

export async function getSessionSigningKey(): Promise<Uint8Array> {
  if (cached) return cached;
  try {
    const stored = await readSecret(KEY_NAME);
    if (stored) {
      const fromStore = new Uint8Array(Buffer.from(stored, "base64"));
      cached = fromStore;
      return fromStore;
    }
  } catch {
    /* not found (readSecret throws on absent) -> generate below */
  }
  const key = randomBytes(32);
  await writeSecret(KEY_NAME, key.toString("base64"));
  const generated = new Uint8Array(key);
  cached = generated;
  return generated;
}

// Test-only: drop the process cache so a test can exercise the "fresh process reads the stored key"
// path. Never called in production code.
export function __resetSessionKeyCacheForTest(): void {
  cached = null;
}

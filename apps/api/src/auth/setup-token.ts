// The one-time self-host SETUP TOKEN (S2 TASK-16, ADR-5 hardening contract). It gates the
// first-admin bootstrap surface (POST /bootstrap/setup): no valid token, no first admin, even on a
// brand-new instance. There is NO default admin and NO default password; this token is the only way
// in, and it is consumed on success.
//
// SOURCING (two modes):
//   1. SETUP_TOKEN env override: when the operator sets SETUP_TOKEN, it is used verbatim (their own
//      high-entropy value). It is NOT written to the vault and NOT logged (the operator already has
//      it). This is the explicit-operator-control path.
//   2. Generated default: when SETUP_TOKEN is unset, a high-entropy token (32 random bytes, base64url)
//      is generated on first boot WHEN NONE IS STORED, persisted to the vault, and LOGGED ONCE to
//      stdout so the operator can copy it from `docker logs`. It is never logged again, never
//      returned by any endpoint.
//
// FIRST-BOOT RACE: like session-key.ts, two concurrent first callers must converge on ONE token
// (a token issued under one would not verify under another). Defense is identical: single-flight on
// the in-flight Promise plus a read-after-write reconcile so all replicas converge on the vault
// winner. The one-time stdout emission is guarded so only the generating boot prints it (a token
// READ back from the vault on a later boot is not re-emitted).
//
// readSecret THROWS on an absent key (it does not return null), so the read is wrapped in try/catch
// and a miss falls through to generate-and-persist.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { readSecret, writeSecret, deleteSecret } from "@connectai/vault";

const SETUP_TOKEN_KEY = "selfhost_setup_token";
// 32 bytes of entropy (the SEC minimum), base64url-encoded for a copy-paste-safe token.
const TOKEN_BYTES = 32;

let cached: string | null = null;
let inFlight: Promise<string> | null = null;
// Guards the one-time stdout emission: set true once the token has been printed, so a generation
// emits exactly once and a later vault read does not re-print.
let emitted = false;

function emitOnce(token: string): void {
  if (emitted) return;
  emitted = true;
  // The ONLY place the token is ever logged. Single line, copy-paste friendly.
  console.log(
    `Self-host setup token: ${token} — use it at POST /bootstrap/setup, then it is consumed`,
  );
}

async function loadOrCreate(): Promise<string> {
  // Operator override: used verbatim, never vaulted, never logged.
  const override = process.env["SETUP_TOKEN"]?.trim();
  if (override) {
    cached = override;
    return override;
  }

  try {
    const stored = await readSecret(SETUP_TOKEN_KEY);
    if (stored) {
      // A stored token was already emitted on the boot that generated it; do not re-emit.
      cached = stored;
      return stored;
    }
  } catch {
    /* not found (readSecret throws on absent) -> generate below */
  }

  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  await writeSecret(SETUP_TOKEN_KEY, token);
  // Read-after-write reconcile: converge on whichever token actually landed in the vault (a second
  // replica may have won the write), so every process verifies against the same value.
  try {
    const persisted = await readSecret(SETUP_TOKEN_KEY);
    if (persisted) {
      cached = persisted;
      emitOnce(persisted);
      return persisted;
    }
  } catch {
    /* re-read failed -> trust the bytes we just wrote */
  }
  cached = token;
  emitOnce(token);
  return token;
}

/**
 * Resolve the one-time setup token (env override, or vault-stored, or generate-persist-and-emit on
 * first boot). Single-flight so concurrent first callers converge on one token.
 */
export async function getSetupToken(): Promise<string> {
  if (cached) return cached;
  if (inFlight) return inFlight;
  inFlight = loadOrCreate();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

/**
 * Constant-time comparison of a provided token against the live setup token. Returns false (never
 * throws) on any mismatch, including a length mismatch (timingSafeEqual requires equal-length
 * buffers). The token length is not a useful oracle; the byte comparison itself is constant-time.
 */
export async function verifySetupToken(provided: string): Promise<boolean> {
  const expected = await getSetupToken();
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Consume the setup token after a successful bootstrap: delete it from the vault so it is single-use.
 * No-op-safe for the env-override path (nothing is stored to delete; the delete is harmless). Also
 * clears the process cache so a later getSetupToken does not serve a now-consumed value.
 */
export async function consumeSetupToken(): Promise<void> {
  await deleteSecret(SETUP_TOKEN_KEY);
  cached = null;
  inFlight = null;
}

// Test-only: drop the process cache + emission guard so a test can exercise fresh-process behavior.
// Never called in production code.
export function __resetSetupTokenForTest(): void {
  cached = null;
  inFlight = null;
  emitted = false;
}

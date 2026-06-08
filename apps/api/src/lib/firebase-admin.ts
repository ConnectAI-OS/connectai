// Firebase Admin token-verify path. Lifted-adapted from crew-workforce predecessor
// agent-configuration-service/src/lib/firebase-admin.ts. The predecessor `@/config/server`
// getFirebaseAdminConfig() indirection is replaced by direct process.env reads.
//
// Lazy init: the app is initialized on the first getFirebaseAuth() call inside a request
// handler, NEVER at module load (so the server can boot without Firebase creds for routes
// that do not require auth, and so test code can stub verifyIdToken before any init runs).
//
// Emulator branch (FIREBASE_AUTH_EMULATOR_HOST set): initialize with only the projectId; the
// emulator signs tokens with a test key. Production branch: initialize with a service-account
// certificate parsed from FIREBASE_SERVICE_ACCOUNT_JSON.

import { initializeApp, cert, getApps, getApp } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";

// parseServiceAccount: turn the FIREBASE_SERVICE_ACCOUNT_JSON env value into the credential object,
// accepting the two storage formats that survive a hosting platform's env editor:
//   - a SINGLE-LINE JSON string (JSON.stringify of the service account; the private_key newlines
//     stay as escaped "\n" so the JSON is valid), or
//   - a BASE64-encoded JSON blob (recommended: base64 has no newlines or quotes to mangle).
//
// Why this exists: a pasted MULTI-LINE / pretty-printed service-account object often gets its
// private_key "\n" escapes turned into REAL newlines by the env editor, which makes the JSON
// invalid. The bare JSON.parse then threw a raw SyntaxError that the auth hook swallowed into an
// opaque 401 on every request (the prod symptom this lives next to). We now detect the format, and
// on failure throw a CLEAR, actionable error (never echoed to a client) instead of a bare parse
// error. Exported for unit testing without touching the firebase-admin app singleton.
export function parseServiceAccount(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is set but empty");
  }
  // A JSON object starts with '{'. Anything else is treated as base64-encoded JSON.
  const jsonText = trimmed.startsWith("{")
    ? trimmed
    : Buffer.from(trimmed, "base64").toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (cause) {
    throw new Error(
      "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON. Store it as a SINGLE-LINE JSON string " +
        "(the private_key newlines must stay as escaped \\n, not real line breaks) or as base64 " +
        `of the JSON. Underlying parse error: ${(cause as Error).message}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON did not parse to a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function initializeIfNeeded(): void {
  if (getApps().length) return;

  const projectId = process.env["FIREBASE_PROJECT_ID"];
  const serviceAccountJson = process.env["FIREBASE_SERVICE_ACCOUNT_JSON"];
  const authEmulatorHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"];

  if (authEmulatorHost) {
    if (!projectId) {
      throw new Error("Missing required env var: FIREBASE_PROJECT_ID");
    }
    initializeApp({ projectId });
  } else {
    if (!serviceAccountJson) {
      throw new Error("Missing required env var: FIREBASE_SERVICE_ACCOUNT_JSON");
    }
    const serviceAccount = parseServiceAccount(serviceAccountJson);
    try {
      initializeApp({ credential: cert(serviceAccount as never) });
    } catch (cause) {
      // cert() throws on a malformed private_key (PEM parse error), the other half of the
      // mangled-newline failure mode. Surface it clearly instead of as an opaque 401.
      throw new Error(
        "Firebase service-account credential is invalid (cert() rejected it, usually a malformed " +
          `private_key). Underlying error: ${(cause as Error).message}`,
      );
    }
  }
}

/**
 * Returns the Firebase Admin Auth instance, initializing the app on first call.
 * Call this inside request handlers, never at module load time.
 */
export function getFirebaseAuth(): Auth {
  initializeIfNeeded();
  return getAuth(getApp());
}

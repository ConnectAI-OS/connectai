// Firebase Admin token-verify path. Lifted-adapted from crew-workforce Stafr
// agent-configuration-service/src/lib/firebase-admin.ts. The Stafr `@/config/server`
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
    initializeApp({ credential: cert(JSON.parse(serviceAccountJson)) });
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

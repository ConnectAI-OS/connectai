// Bootstrap the Firebase Auth EMULATOR with the seeded owner user, so its uid
// matches the seeded DB User.authSubjectId (`dev-owner-subject`). After this
// runs the emulator holds an account that the API's verifyIdToken path resolves
// to the seeded workspace owner.
//
// M8-6: the user is created (or updated) WITH a PASSWORD equal to the SPA
// default (VITE_DEV_OWNER_PASSWORD, default `dev-owner-password`), so the SPA
// "Sign in as dev owner" (signInWithEmailAndPassword) works FIRST TRY with no
// out-of-band password step. Idempotent: if the user already exists, its
// password (and email) are UPDATED to the expected value rather than left
// password-less, so a re-run reliably leaves a working credential. The uid stays
// `dev-owner-subject` so it still resolves to wsp_seed_default.
//
// Requires the emulator to be running (FIREBASE_AUTH_EMULATOR_HOST +
// FIREBASE_PROJECT_ID set). dev:stack runs this AFTER the emulator is up, and
// only when a JRE is present.
//
// No em dashes (CLAUDE.md).

import { loadEnvLocal } from "./load-env-local.js";

loadEnvLocal();

import { initializeApp, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const SEED_UID = "dev-owner-subject";
const SEED_EMAIL = "fastpuma21@gmail.com";
// Must match the SPA's dev-owner sign-in password (VITE_DEV_OWNER_PASSWORD,
// default `dev-owner-password`). Env-overridable so a custom SPA value still
// lines up. The emulator stores plaintext-equivalent dev credentials only.
const SEED_PASSWORD =
  process.env["VITE_DEV_OWNER_PASSWORD"] ?? "dev-owner-password";

async function main(): Promise<void> {
  const emulatorHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
  const projectId = process.env["FIREBASE_PROJECT_ID"] ?? "demo-cobrain";
  if (!emulatorHost) {
    console.error(
      "[seed-emulator-user] FIREBASE_AUTH_EMULATOR_HOST is not set. " +
        "Start the Firebase Auth emulator first (install default-jre then `npm run dev:stack`).",
    );
    process.exit(1);
  }

  if (!getApps().length) {
    initializeApp({ projectId });
  }
  const auth = getAuth();

  try {
    await auth.createUser({ uid: SEED_UID, email: SEED_EMAIL, password: SEED_PASSWORD });
    console.log(
      `[seed-emulator-user] created emulator user uid=${SEED_UID} email=${SEED_EMAIL} (with password)`,
    );
  } catch (err) {
    const code = (err as { code?: string } | null)?.code ?? "";
    if (code === "auth/uid-already-exists" || code === "auth/email-already-exists") {
      // M8-6: the user exists but may be password-less from a pre-M8 seed. UPDATE
      // its password (and email) so the SPA sign-in works first try on a re-run.
      await auth.updateUser(SEED_UID, { email: SEED_EMAIL, password: SEED_PASSWORD });
      console.log(
        `[seed-emulator-user] emulator user uid=${SEED_UID} already existed; updated password (ok)`,
      );
      return;
    }
    throw err;
  }
}

main().catch((e: unknown) => {
  console.error(
    "[seed-emulator-user] threw:",
    e instanceof Error ? e.stack : e,
  );
  process.exit(1);
});

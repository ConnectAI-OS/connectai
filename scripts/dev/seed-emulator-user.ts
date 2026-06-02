// Bootstrap the Firebase Auth EMULATOR with the seeded owner user, so its uid
// matches the seeded DB User.authSubjectId (`dev-owner-subject`). After this
// runs the emulator holds an account that the API's verifyIdToken path resolves
// to the seeded workspace owner.
//
// Idempotent: a re-run (the user already exists) is caught and treated as
// success. Requires the emulator to be running (FIREBASE_AUTH_EMULATOR_HOST +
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
    await auth.createUser({ uid: SEED_UID, email: SEED_EMAIL });
    console.log(
      `[seed-emulator-user] created emulator user uid=${SEED_UID} email=${SEED_EMAIL}`,
    );
  } catch (err) {
    const code = (err as { code?: string } | null)?.code ?? "";
    if (code === "auth/uid-already-exists" || code === "auth/email-already-exists") {
      console.log(`[seed-emulator-user] emulator user uid=${SEED_UID} already exists (ok)`);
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

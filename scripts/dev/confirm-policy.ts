// Dev helper: demonstrate the M10 policy/preference LEARNING thread (AC-7).
// Lists the PROPOSED policy drafts the brain derived from ingest, then CONFIRMs
// (or EDITs) one into the authoritative current version, which is what makes
// lookup_policy answer it (SR-5). The UI affordance ("policies needing
// confirmation" with a Confirm/Edit control) is M9; this script exercises the
// same api route the agent / UI uses so the thread is demonstrable today.
//
// Usage:
//   npx tsx scripts/dev/confirm-policy.ts                 # list PROPOSED drafts
//   npx tsx scripts/dev/confirm-policy.ts <id>            # CONFIRM that draft
//   npx tsx scripts/dev/confirm-policy.ts <id> "wording"  # EDIT to that wording
//
// No em dashes (CLAUDE.md).
import { loadEnvLocal, requireEnv } from "./load-env-local.js";
loadEnvLocal();

import admin from "firebase-admin";

const SUBJECT = "dev-owner-subject";
const API = process.env["API_BASE"] ?? "http://localhost:4000";
const EMU = process.env["FIREBASE_AUTH_EMULATOR_HOST"] ?? "127.0.0.1:9099";
const PROJECT = process.env["FIREBASE_PROJECT_ID"] ?? "demo-cobrain";

async function mintIdToken(): Promise<string> {
  requireEnv("FIREBASE_AUTH_EMULATOR_HOST");
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  const customToken = await admin.auth().createCustomToken(SUBJECT);
  const res = await fetch(
    `http://${EMU}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: customToken, returnSecureToken: true }) },
  );
  const body = (await res.json()) as { idToken?: string };
  if (!body.idToken) throw new Error(`token mint failed: ${JSON.stringify(body)}`);
  return body.idToken;
}

async function main(): Promise<void> {
  const idToken = await mintIdToken();
  const auth = { "content-type": "application/json", authorization: `Bearer ${idToken}` };
  const id = process.argv[2];

  if (!id) {
    // List the confirmation queue (PROPOSED drafts).
    const res = await fetch(`${API}/policies?status=proposed`, { headers: auth });
    console.log(`GET /policies?status=proposed -> HTTP ${res.status}`);
    console.log(JSON.stringify(await res.json(), null, 2));
    console.log("\nTo confirm: npx tsx scripts/dev/confirm-policy.ts <id>");
    console.log('To edit:    npx tsx scripts/dev/confirm-policy.ts <id> "your authoritative wording"');
    return;
  }

  const editedStatement = process.argv[3];
  const body = editedStatement
    ? { decision: "EDIT", editedStatement }
    : { decision: "CONFIRM" };
  const res = await fetch(`${API}/policies/${id}/decision`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify(body),
  });
  console.log(`POST /policies/${id}/decision ${JSON.stringify(body)} -> HTTP ${res.status}`);
  console.log(JSON.stringify(await res.json(), null, 2));
  console.log("\nlookup_policy will now return this authoritative version (SR-5).");
}

main().catch((e) => { console.error(e); process.exit(1); });

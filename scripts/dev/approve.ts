// Dev helper: mint an emulator ID token and APPROVE a proposal (real send path).
// Usage: npx tsx scripts/dev/approve.ts <proposalId>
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
  const id = process.argv[2];
  if (!id) throw new Error("usage: approve.ts <proposalId>");
  const idToken = await mintIdToken();
  const res = await fetch(`${API}/proposals/${id}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  console.log(`HTTP ${res.status}`);
  console.log(JSON.stringify(await res.json(), null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });

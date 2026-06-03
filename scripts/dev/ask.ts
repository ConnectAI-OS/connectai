// Dev helper: mint an emulator ID token and POST /query with a question.
// Usage: npx tsx scripts/dev/ask.ts "your question"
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
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    },
  );
  const body = (await res.json()) as { idToken?: string };
  if (!body.idToken) throw new Error(`token mint failed: ${JSON.stringify(body)}`);
  return body.idToken;
}

async function main(): Promise<void> {
  const question = process.argv.slice(2).join(" ") || "What is in my inbox?";
  const idToken = await mintIdToken();
  const res = await fetch(`${API}/query`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ question }),
  });
  const body = (await res.json()) as { ok: boolean; data?: { answer: string; citations?: unknown[]; factsConsidered?: number }; error?: unknown };
  console.log(`Q: ${question}`);
  if (!body.ok) {
    console.log("ERROR:", JSON.stringify(body.error));
    process.exit(1);
  }
  console.log("\n--- answer -------------------------------------------------");
  console.log(body.data?.answer ?? "(none)");
  console.log("------------------------------------------------------------");
  console.log(`citations: ${body.data?.citations?.length ?? 0}  factsConsidered: ${body.data?.factsConsidered ?? 0}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

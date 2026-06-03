// Live functional e2e (stage/queryable-demo). Drives the RUNNING dev:stack and
// ASSERTS each step with a clear PASS/FAIL, exiting non-zero on any failure.
//
// Prereqs (the dev:stack does all of this):
//   - dev:stack is up (api on API_BASE, default http://localhost:4000),
//   - db:seed + db:seed:demo have run,
//   - the Firebase Auth EMULATOR is running (FIREBASE_AUTH_EMULATOR_HOST +
//     FIREBASE_PROJECT_ID set) and holds the seeded owner (uid
//     `dev-owner-subject`, created by seed-emulator-user). This script mints a
//     REAL emulator ID token for that uid and sends it as `Authorization:
//     Bearer <idToken>` on the authed requests; the API verifies it through the
//     genuine verifyIdToken path (no auth bypass).
//   - the API process has COBRAIN_DEV_STUB_ACT=1 set, so the approve path acts
//     via the dry-run stub (no real Google send) and still writes the ledger.
//
//   API_BASE=http://localhost:4000 npx tsx scripts/dev/functional-e2e.ts
//
// The /query step exercises the REAL Ollama-synthesized answer over the seeded
// BrainFacts; the proposal step exercises approve -> EXECUTED -> hash-chained
// ActionLedgerEntry, then runs verifyWorkspaceChain (-> MATCH).
//
// No em dashes (CLAUDE.md).

// IMPORTANT: load .env.local BEFORE importing @connectai/database. The prisma
// singleton resolves datasource env("DATABASE_URL") at construction time with
// NO fallback, so without this the first direct DB call dies with a
// PrismaClientInitializationError. This side-effecting import runs first (ESM
// evaluates imports top-to-bottom), populating process.env, then we assert the
// DB URL is present before the database module is imported below.
import { requireEnv } from "./load-env-local.js";
requireEnv("DATABASE_URL");

import { initializeApp, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { prisma, verifyWorkspaceChain } from "@connectai/database";

const API_BASE = process.env["API_BASE"] ?? "http://localhost:4000";
const WORKSPACE_ID = "wsp_seed_default";
const SEEDED_PROPOSAL_ID = "pra_demo_board_prep";
const AUTH_UID = "dev-owner-subject";

let passed = 0;
let failed = 0;

// The Bearer token (a REAL emulator-signed ID token) attached to authed
// requests. Minted once in main() before the authed steps run.
let bearerToken = "";

/**
 * Mint a REAL Firebase emulator ID token for the seeded owner uid:
 *   1. firebase-admin createCustomToken(uid) (admin pointed at the emulator),
 *   2. exchange the custom token for an ID token via the emulator REST endpoint
 *      accounts:signInWithCustomToken,
 *   3. return idToken.
 *
 * If the emulator is unset/unreachable, throw a CLEAR, actionable error so the
 * operator knows to install a JRE and start the stack, rather than seeing a
 * confusing low-level fetch/verify failure.
 */
async function mintEmulatorIdToken(): Promise<string> {
  const emulatorHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
  const projectId = process.env["FIREBASE_PROJECT_ID"] ?? "demo-cobrain";
  if (!emulatorHost) {
    throw new Error(
      "Firebase Auth emulator not running: FIREBASE_AUTH_EMULATOR_HOST is unset. " +
        "Install default-jre then `npm run dev:stack`.",
    );
  }

  if (!getApps().length) {
    initializeApp({ projectId });
  }
  const customToken = await getAuth().createCustomToken(AUTH_UID);

  const url =
    `http://${emulatorHost}/identitytoolkit.googleapis.com/v1/` +
    `accounts:signInWithCustomToken?key=fake-api-key`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    });
  } catch (err) {
    throw new Error(
      `Firebase Auth emulator not reachable at ${emulatorHost}: ${
        err instanceof Error ? err.message : String(err)
      }. Install default-jre then \`npm run dev:stack\`.`,
    );
  }
  if (!res.ok) {
    throw new Error(
      `Firebase Auth emulator token exchange failed (status ${res.status}): ${await res
        .text()
        .catch(() => "")}. Install default-jre then \`npm run dev:stack\`.`,
    );
  }
  const data = (await res.json()) as { idToken?: string };
  if (!data.idToken) {
    throw new Error(
      "Firebase Auth emulator returned no idToken. " +
        "Install default-jre then `npm run dev:stack`.",
    );
  }
  return data.idToken;
}

function pass(step: string, detail?: string): void {
  passed += 1;
  console.log(`  PASS  ${step}${detail ? `  ::  ${detail}` : ""}`);
}

function fail(step: string, detail: string): void {
  failed += 1;
  console.error(`  FAIL  ${step}  ::  ${detail}`);
}

function assert(cond: boolean, step: string, detail: string): boolean {
  if (cond) {
    pass(step, detail);
    return true;
  }
  fail(step, detail);
  return false;
}

interface HttpResult {
  status: number;
  json: unknown;
}

async function http(
  method: string,
  path: string,
  body?: unknown,
): Promise<HttpResult> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function dataOf(json: unknown): Record<string, unknown> | null {
  if (json && typeof json === "object" && "data" in json) {
    return (json as { data: Record<string, unknown> }).data;
  }
  return null;
}

async function main(): Promise<void> {
  console.log("======================================================");
  console.log(" ConnectAI live functional e2e");
  console.log(`   API_BASE=${API_BASE}`);
  console.log("======================================================\n");

  // Mint a REAL emulator ID token for the seeded owner BEFORE any authed step.
  // A clear, actionable message (install default-jre, run dev:stack) is printed
  // if the emulator is unset/unreachable, instead of confusing per-request 401s.
  bearerToken = await mintEmulatorIdToken();
  console.log("  auth: minted emulator ID token for uid=dev-owner-subject\n");

  // 1. GET /health -> ok
  {
    const r = await http("GET", "/health");
    const d = dataOf(r.json);
    assert(
      r.status === 200 && d?.["status"] === "ok",
      "GET /health",
      `status=${r.status} body=${JSON.stringify(r.json)}`,
    );
  }

  // 2. GET /workspaces/wsp_seed_default (authed) -> 200 with the workspace
  {
    const r = await http("GET", `/workspaces/${WORKSPACE_ID}`);
    const d = dataOf(r.json);
    assert(
      r.status === 200 && d?.["id"] === WORKSPACE_ID,
      "GET /workspaces/<seeded> (authed)",
      `status=${r.status} id=${d?.["id"]}`,
    );
  }

  // 3. GET /workspaces/<other-id> -> 404 (tenancy: no cross-tenant leak)
  {
    const r = await http("GET", `/workspaces/wsp_some_other_tenant`);
    assert(
      r.status === 404,
      "GET /workspaces/<other-id> -> 404 (tenancy, no leak)",
      `status=${r.status} body=${JSON.stringify(r.json)}`,
    );
  }

  // 4. POST /query -> a real Ollama-synthesized answer over the seeded facts
  {
    const question = "When is the Q3 board meeting?";
    const r = await http("POST", "/query", { question });
    const d = dataOf(r.json);
    const answer = typeof d?.["answer"] === "string" ? (d["answer"] as string) : "";
    const citations = Array.isArray(d?.["citations"]) ? (d["citations"] as unknown[]) : [];
    const factsConsidered = d?.["factsConsidered"];

    // /query is a POST, so the adapter returns 201 on success; accept 200/201.
    const okStatus = r.status === 200 || r.status === 201;
    const nonEmpty = answer.trim().length > 0;
    // The answer should reference the seeded fact: the date or the topic.
    const mentionsFact =
      /2026-07-15|july\s*15|10\s*[:.]?\s*00\s*am|10am|board/i.test(answer);

    console.log("\n  ---- /query question ----------------------------------");
    console.log(`  Q: ${question}`);
    console.log("  ---- Ollama answer ------------------------------------");
    console.log(`  ${answer.replace(/\n/g, "\n  ")}`);
    console.log("  ---- citations ----------------------------------------");
    for (const c of citations) {
      const cc = c as Record<string, unknown>;
      console.log(`   - ${cc["statement"]}  ${JSON.stringify(cc["breadcrumb"])}`);
    }
    console.log(`  factsConsidered=${factsConsidered}`);
    console.log("  -------------------------------------------------------\n");

    assert(okStatus, "POST /query status", `status=${r.status}`);
    assert(nonEmpty, "POST /query answer non-empty", `len=${answer.length}`);
    assert(
      mentionsFact,
      "POST /query answer references the seeded fact",
      `answer mentions the board-meeting date/topic`,
    );
    assert(
      citations.length > 0,
      "POST /query returned citations",
      `count=${citations.length}`,
    );
  }

  // 5. POST /proposals/<seeded-pending-id>/decision { decision: "APPROVE" }
  //    -> EXECUTED + a hash-chained ActionLedgerEntry; then verify the chain.
  {
    const r = await http(
      "POST",
      `/proposals/${SEEDED_PROPOSAL_ID}/decision`,
      { decision: "APPROVE" },
    );
    const d = dataOf(r.json);
    const state = d?.["state"];
    const ledgerEntryId =
      typeof d?.["ledgerEntryId"] === "string" ? (d["ledgerEntryId"] as string) : "";

    const okStatus = r.status === 200 || r.status === 201;
    assert(
      okStatus && state === "EXECUTED",
      "POST /proposals/<id>/decision APPROVE -> EXECUTED",
      `status=${r.status} state=${state} body=${JSON.stringify(r.json)}`,
    );
    assert(
      ledgerEntryId.length > 0,
      "decision returned a ledgerEntryId",
      `ledgerEntryId=${ledgerEntryId}`,
    );

    // Read the ledger row directly (the script runs with no ALS context; the
    // findFirst is workspace-scoped so it is safe).
    const ledgerRow = await prisma.actionLedgerEntry.findFirst({
      where: { workspaceId: WORKSPACE_ID, id: ledgerEntryId },
      select: {
        id: true,
        actionType: true,
        outcome: true,
        inputSummary: true,
        bodySnapshot: true,
        prevHash: true,
        integrityHash: true,
        proposedActionId: true,
        actor: true,
        createdAt: true,
      },
    });

    console.log("\n  ---- ActionLedgerEntry row ----------------------------");
    console.log(`  ${JSON.stringify(ledgerRow, null, 2).replace(/\n/g, "\n  ")}`);
    console.log("  -------------------------------------------------------\n");

    assert(
      ledgerRow !== null && ledgerRow.outcome === "SUCCESS",
      "ledger row exists with outcome=SUCCESS",
      `row=${ledgerRow ? ledgerRow.id : "null"} outcome=${ledgerRow?.outcome}`,
    );
    assert(
      ledgerRow !== null && typeof ledgerRow.integrityHash === "string" && ledgerRow.integrityHash.length > 0,
      "ledger row carries an integrityHash",
      `integrityHash=${ledgerRow?.integrityHash?.slice(0, 16)}...`,
    );

    // Verify the proposal reached EXECUTED in the DB.
    const proposal = await prisma.proposedAction.findFirst({
      where: { id: SEEDED_PROPOSAL_ID, workspaceId: WORKSPACE_ID },
      select: { state: true, actionLedgerEntryId: true },
    });
    assert(
      proposal?.state === "EXECUTED",
      "proposal row state == EXECUTED",
      `state=${proposal?.state}`,
    );

    // verifyWorkspaceChain -> MATCH
    const chain = await verifyWorkspaceChain(prisma, WORKSPACE_ID);
    console.log(
      `  chain verify: outcome=${chain.outcome} rowsChecked=${chain.rowsChecked} divergent=${JSON.stringify(chain.divergentRowIds)}\n`,
    );
    assert(
      chain.outcome === "MATCH",
      "verifyWorkspaceChain -> MATCH",
      `outcome=${chain.outcome}`,
    );
  }

  console.log("======================================================");
  console.log(` RESULT: ${passed} passed, ${failed} failed`);
  console.log("======================================================");

  await prisma.$disconnect();
  if (failed > 0) process.exit(1);
}

main().catch(async (e: unknown) => {
  console.error("[functional-e2e] threw:", e instanceof Error ? e.stack : e);
  try {
    await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  process.exit(1);
});

// Integration (M10): the demonstrable AC-5 + AC-7 learning thread, end to end,
// against a throwaway pgvector container (self-provisioned port) + migrations +
// manual indexes, with a DETERMINISTIC stubbed dispatch/embed (no Ollama/Anthropic).
//
// The thread (the load-bearing AC-7 proof):
//   1. ingest a refund-policy fixture -> a PROPOSED ProceduralRecord is derived
//      (AC-5: the store is populated by ingest), and lookup_policy DECLINES
//      (SR-5: an unconfirmed draft is not authoritative);
//   2. CONFIRM via decidePolicy -> the record is APPROVED + isCurrent, and
//      lookup_policy now RETURNS it with its breadcrumb (AC-5 / REQ-U5 satisfied);
//   3. re-ingest the SAME policy topic with a CONTRADICTING derivation -> the next
//      ProceduralRecord version REFLECTS the confirmed statement (defers / carries
//      forward), it does NOT revert to a contradicting from-scratch draft (AC-7);
//   4. EDIT variant on a fresh topic: edit the statement on confirm -> lookup_policy
//      returns the EDITED wording -> the next derivation reflects the edited wording;
//   5. privacy: 0 forbidden fields in any ProceduralRecord written (the assertion);
//   6. tenancy: a workspace cannot CONFIRM another workspace's policy (cross-ws denied),
//      and the synthesis writes + the reader are workspace-scoped.
//
// No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, type AppResult } from "@connectai/result";
import type { LakeRecord } from "@connectai/connectors-core";
import type { AppContext } from "../../src/application/context.js";
import {
  ingestGmailBrain,
  type IngestDispatch,
  type IngestEmbed,
  INGEST_SYSTEM_PROMPT,
} from "../../src/application/services/ingest/ingest-gmail.js";
import { ENTITY_RESOLVE_SYSTEM_PROMPT } from "../../src/application/services/ingest/entity-resolve.js";
import {
  PROCEDURAL_SYSTEM_PROMPT,
  deriveProcedureKey,
} from "../../src/application/services/ingest/procedural-synthesize.js";
import { buildBrainSinks } from "../../src/application/services/ingest/brain-sinks.js";
import { decidePolicy } from "../../src/application/services/policy/decide-policy.js";
import { assertNoForbiddenDurableFields } from "../privacy/durable-write-assertion.js";

const EMBED_DIM = 1024;
const CONTAINER_NAME = `connectai-m10-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55491;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_m10?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let dispatchQueryTool: typeof import("../../src/application/services/query/tool-bus-binding.js").dispatchQueryTool;
let workspaceId: string;
let otherWorkspaceId: string;
let connectionId: string;
let otherConnectionId: string;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

function deterministicVector(seed: string): number[] {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const base = (h >>> 0) % 997;
  return Array.from({ length: EMBED_DIM }, (_, i) => (((base + i) % 13) - 6) / 6);
}

const stubEmbed: IngestEmbed = async (input) =>
  ok({ vectors: input.texts.map((t) => deterministicVector(t)), model: "mxbai-embed-large", dimensions: EMBED_DIM });

function ctxFor(ws: string): AppContext {
  return {
    requestId: `req_${randomUUID().slice(0, 8)}`,
    actor: { userId: "usr_test", workspaceId: ws },
    now: new Date("2026-06-01T00:00:00Z"),
  };
}

// A dispatch that returns a canned PROCEDURE for the procedural prompt and benign
// stubs for the fact/entity/summary prompts. The procedure title/statement are
// parameterized so a re-ingest can return a CONTRADICTING derivation on the same
// topic (to prove the AC-7 deference).
function makeDispatch(procedure: { title: string; statement: string } | null): IngestDispatch {
  return async (input): Promise<AppResult<{ finalText: string }>> => {
    if (input.system === PROCEDURAL_SYSTEM_PROMPT) {
      return ok({ finalText: procedure ? JSON.stringify([procedure]) : "[]" });
    }
    if (input.system === INGEST_SYSTEM_PROMPT) {
      return ok({ finalText: "[]" }); // no flat facts needed for this test
    }
    if (input.system === ENTITY_RESOLVE_SYSTEM_PROMPT) {
      return ok({ finalText: JSON.stringify({ kind: "CUSTOMER", role: "customer", topic: "refunds" }) });
    }
    return ok({ finalText: "A thread about company policy." }); // summary path
  };
}

// RAW values that must never appear durably (supplied to the privacy assertion).
const RAW_SUBJECT = "Refund question from a customer";
const RAW_BODY = "Hi, I bought this last week and want my money back, can you help?";
const RAW_NAME = "Jane Doe";
const RAW_ADDRESS = "jane.doe@acme.example";

function fixture(externalId: string, derived: string, occurredAt: Date): LakeRecord {
  return {
    connectorId: "gmail",
    kind: "email.thread",
    derived,
    breadcrumb: { provider: "GMAIL", externalId, permalink: `https://mail.google.com/#all/${externalId}` },
    occurredAt,
    participantsHash: "ph_opaque_refund",
  };
}

async function ingest(ws: string, conn: string, record: LakeRecord, procedure: { title: string; statement: string } | null) {
  const sinks = buildBrainSinks({ prisma, workspaceId: ws, connectionId: conn });
  return ingestGmailBrain({
    workspaceId: ws,
    read: async () => ok([record]),
    dispatch: makeDispatch(procedure),
    embed: stubEmbed,
    sinks,
  });
}

async function lookupPolicy(ws: string, topic: string): Promise<Record<string, unknown>> {
  const result = await runWithWorkspace(ws, () => dispatchQueryTool(ctxFor(ws), "lookup_policy", { topic }));
  if (!result.ok) throw new Error(`lookup_policy failed: ${result.error.code}`);
  return result.data as Record<string, unknown>;
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_m10 ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;

  const wsA = await prisma.workspace.create({ data: { name: "M10 WS A" } });
  const wsB = await prisma.workspace.create({ data: { name: "M10 WS B" } });
  workspaceId = wsA.id;
  otherWorkspaceId = wsB.id;

  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const connA = await prisma.connection.create({ data: { workspaceId, connectorTypeId: ct.id, status: "READY", config: {} } });
  const connB = await prisma.connection.create({
    data: { workspaceId: otherWorkspaceId, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  connectionId = connA.id;
  otherConnectionId = connB.id;

  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prisma);
  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();
  dispatchQueryTool = (await import("../../src/application/services/query/tool-bus-binding.js")).dispatchQueryTool;
}, 180_000);

afterAll(async () => {
  try {
    const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
    deps.__setQueryPrismaForTests(null);
  } catch {
    /* ignore */
  }
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

describe("M10 procedural learning thread (AC-5 + AC-7, integration)", () => {
  const REFUND_DERIVED =
    "Our refund policy is that we always refund customers within 30 days of purchase, no questions asked.";
  const refundKey = deriveProcedureKey("Refund policy");

  it("AC-5: ingest derives a PROPOSED policy draft; lookup_policy DECLINES (SR-5)", async () => {
    const result = await ingest(
      workspaceId,
      connectionId,
      fixture("refund-thread-1", REFUND_DERIVED, new Date("2026-05-10T10:00:00Z")),
      { title: "Refund policy", statement: "We refund within 30 days of purchase." },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.proceduresWritten).toBe(1);

    // A current PROPOSED draft exists for the refund key.
    const draft = await prisma.proceduralRecord.findFirstOrThrow({
      where: { workspaceId, procedureKey: refundKey, isCurrent: true },
    });
    expect(draft.status).toBe("PROPOSED");
    // B3: the ingest write-path STAMPS the derived category on the row (a refund
    // policy key has no voice/playbook segment, so it is POLICY).
    expect(draft.category).toBe("POLICY");

    // lookup_policy DECLINES while only a PROPOSED draft exists.
    const answer = await lookupPolicy(workspaceId, "refund");
    expect(answer["declined"]).toBe(true);
    expect(answer["policy"]).toBeUndefined();
  });

  it("AC-7 CONFIRM: the draft becomes APPROVED+current; lookup_policy now RETURNS it with breadcrumb", async () => {
    const draft = await prisma.proceduralRecord.findFirstOrThrow({
      where: { workspaceId, procedureKey: refundKey, isCurrent: true, status: "PROPOSED" },
    });

    const decided = await decidePolicy(prisma, { procedureId: draft.id, decision: "CONFIRM", workspaceId });
    expect(decided.ok).toBe(true);
    if (!decided.ok) return;
    expect(decided.data.status).toBe("APPROVED");

    // Exactly one isCurrent row, and it is APPROVED.
    const current = await prisma.proceduralRecord.findMany({
      where: { workspaceId, procedureKey: refundKey, isCurrent: true },
    });
    expect(current).toHaveLength(1);
    expect(current[0]?.status).toBe("APPROVED");

    // lookup_policy now RETURNS the authoritative version + its breadcrumb (AC-5/REQ-U5).
    const answer = await lookupPolicy(workspaceId, "refund");
    expect(answer["declined"]).toBeFalsy();
    const policy = answer["policy"] as Record<string, unknown>;
    expect(policy).toBeTruthy();
    expect(String(policy["statement"])).toContain("30 days");
    expect(policy["citation"]).toBeTruthy(); // the breadcrumb
  });

  it("AC-7 LEARNING: a re-derivation that CONTRADICTS the confirmed policy does NOT revert it", async () => {
    // Re-ingest the SAME topic, but the model now derives a CONTRADICTING rule
    // (7 days, not 30). The deference rule must NOT clobber the owner-confirmed
    // version: it carries the confirmed wording forward as the next draft.
    const result = await ingest(
      workspaceId,
      connectionId,
      fixture("refund-thread-2", "Our refund policy now only allows refunds within 7 days.", new Date("2026-05-20T10:00:00Z")),
      { title: "Refund policy", statement: "We only refund within 7 days." },
    );
    expect(result.ok).toBe(true);

    // The CURRENT row for the key must still reflect the CONFIRMED 30-day wording,
    // NOT the contradicting from-scratch 7-day derivation.
    const current = await prisma.proceduralRecord.findMany({
      where: { workspaceId, procedureKey: refundKey, isCurrent: true },
    });
    expect(current).toHaveLength(1); // still exactly one current
    expect(current[0]?.statement).toContain("30 days");
    expect(current[0]?.statement).not.toContain("7 days");

    // lookup_policy reflects the confirmed wording (it answers, with 30 days).
    const answer = await lookupPolicy(workspaceId, "refund");
    const policy = answer["policy"] as Record<string, unknown> | undefined;
    // Either the confirmed APPROVED row stays current (defer no-op) OR a carry-
    // forward PROPOSED draft superseded it. The CONFIRMED 30-day wording is what
    // is carried; the contradicting 7-day text never becomes the current statement.
    if (policy) {
      // APPROVED still current (defer no-op): lookup_policy answers with 30 days.
      expect(String(policy["statement"])).toContain("30 days");
    } else {
      // A carry-forward PROPOSED draft superseded the APPROVED one: lookup_policy
      // declines (needs re-confirmation), and the current draft carries the
      // CONFIRMED 30-day wording forward (asserted on the row above), never the
      // contradicting 7-day text.
      expect(answer["declined"]).toBe(true);
    }
  });

  it("AC-7 EDIT: edit-on-confirm makes the EDITED wording authoritative; the next derivation reflects it", async () => {
    // A FRESH topic (cancellation policy) so the EDIT path is exercised cleanly.
    const cancelKey = deriveProcedureKey("Cancellation policy");
    const ingest1 = await ingest(
      workspaceId,
      connectionId,
      fixture("cancel-thread-1", "Our cancellation policy lets customers cancel within 24 hours.", new Date("2026-05-11T10:00:00Z")),
      { title: "Cancellation policy", statement: "Customers may cancel within 24 hours." },
    );
    expect(ingest1.ok).toBe(true);

    const draft = await prisma.proceduralRecord.findFirstOrThrow({
      where: { workspaceId, procedureKey: cancelKey, isCurrent: true, status: "PROPOSED" },
    });

    // The owner EDITS the wording on confirm (the authoritative version).
    const EDITED = "Customers may cancel within 48 hours for a full refund.";
    const decided = await decidePolicy(prisma, {
      procedureId: draft.id,
      decision: "EDIT",
      editedStatement: EDITED,
      workspaceId,
    });
    expect(decided.ok).toBe(true);
    if (!decided.ok) return;
    expect(decided.data.statement).toBe(EDITED);

    // lookup_policy returns the EDITED wording (the owner's authoritative version).
    const answer = await lookupPolicy(workspaceId, "cancellation");
    const policy = answer["policy"] as Record<string, unknown>;
    expect(String(policy["statement"])).toBe(EDITED);

    // Exactly one current APPROVED row, carrying the edited wording.
    const current = await prisma.proceduralRecord.findMany({
      where: { workspaceId, procedureKey: cancelKey, isCurrent: true },
    });
    expect(current).toHaveLength(1);
    expect(current[0]?.status).toBe("APPROVED");
    expect(current[0]?.statement).toBe(EDITED);

    // The next derivation on the same topic reflects the EDITED wording: a
    // contradicting re-derivation does NOT overwrite the owner's edit.
    const ingest2 = await ingest(
      workspaceId,
      connectionId,
      fixture("cancel-thread-2", "Our cancellation policy is now no cancellations allowed.", new Date("2026-05-21T10:00:00Z")),
      { title: "Cancellation policy", statement: "No cancellations are allowed." },
    );
    expect(ingest2.ok).toBe(true);
    const after = await prisma.proceduralRecord.findMany({
      where: { workspaceId, procedureKey: cancelKey, isCurrent: true },
    });
    expect(after).toHaveLength(1);
    // The current statement carries the EDITED wording forward, NOT the contradiction.
    expect(after[0]?.statement).toContain("48 hours");
    expect(after[0]?.statement).not.toContain("no cancellations");
    // The supersession chain is the visible learning record (a closed prior row exists).
    const all = await prisma.proceduralRecord.findMany({ where: { workspaceId, procedureKey: cancelKey } });
    expect(all.length).toBeGreaterThanOrEqual(2);
  });

  it("B5 REVERT: undoes a confirmed learning and restores the prior APPROVED version", async () => {
    // Construct a two-version state directly: v1 APPROVED (closed prior), v2
    // APPROVED+current superseding v1.
    const revertKey = "policy.revert_demo";
    const now = new Date("2026-05-30T10:00:00Z");
    const v1 = await prisma.proceduralRecord.create({
      data: {
        workspaceId,
        procedureKey: revertKey,
        title: "Turnaround",
        statement: "Turnaround is two business days.",
        status: "APPROVED",
        isCurrent: false,
        validFrom: new Date("2026-05-01T00:00:00Z"),
        validTo: now,
        supersededAt: now,
        breadcrumb: { provider: "gmail", externalId: "t-revert", permalink: "https://m/x" },
      },
    });
    const v2 = await prisma.proceduralRecord.create({
      data: {
        workspaceId,
        procedureKey: revertKey,
        title: "Turnaround",
        statement: "Turnaround is one business day.",
        status: "APPROVED",
        isCurrent: true,
        validFrom: now,
        supersedesId: v1.id,
        breadcrumb: { provider: "gmail", externalId: "t-revert", permalink: "https://m/x" },
      },
    });

    const reverted = await decidePolicy(prisma, { procedureId: v2.id, decision: "REVERT", workspaceId });
    expect(reverted.ok).toBe(true);
    if (!reverted.ok) return;
    expect(reverted.data.status).toBe("REVERTED");
    expect(reverted.data.currentId).toBe(v1.id);

    // Exactly one current row for the key, and it is the restored v1.
    const current = await prisma.proceduralRecord.findMany({
      where: { workspaceId, procedureKey: revertKey, isCurrent: true },
    });
    expect(current).toHaveLength(1);
    expect(current[0]?.id).toBe(v1.id);
    expect(current[0]?.statement).toContain("two business days");

    // A second REVERT of the (now non-current) v2 is rejected (not current/approved-current).
    const again = await decidePolicy(prisma, { procedureId: v2.id, decision: "REVERT", workspaceId });
    expect(again.ok).toBe(false);
  });

  it("B5 REVERT (first confirmation): no APPROVED predecessor REMOVES the learning (currentId null)", async () => {
    // A first confirmation: a single APPROVED current row with NO supersedesId.
    // Reverting it cannot fall back to a prior version, so the learning is removed
    // outright: no current row remains and currentId is null.
    const firstKey = "policy.first_confirmation_demo";
    const v1 = await prisma.proceduralRecord.create({
      data: {
        workspaceId,
        procedureKey: firstKey,
        title: "Greeting",
        statement: "Greet customers by first name.",
        status: "APPROVED",
        isCurrent: true,
        validFrom: new Date("2026-05-01T00:00:00Z"),
        breadcrumb: { provider: "gmail", externalId: "t-first", permalink: "https://m/x" },
      },
    });

    const reverted = await decidePolicy(prisma, { procedureId: v1.id, decision: "REVERT", workspaceId });
    expect(reverted.ok).toBe(true);
    if (!reverted.ok) return;
    expect(reverted.data.status).toBe("REVERTED");
    // No prior version to restore: currentId is null (the learning is removed).
    expect(reverted.data.currentId).toBeNull();

    // NO current row remains for the key (the learning is gone).
    const current = await prisma.proceduralRecord.findMany({
      where: { workspaceId, procedureKey: firstKey, isCurrent: true },
    });
    expect(current).toHaveLength(0);

    // The reverted row is closed and its (absent) supersession link stays null.
    const closed = await prisma.proceduralRecord.findFirstOrThrow({ where: { id: v1.id } });
    expect(closed.isCurrent).toBe(false);
    expect(closed.validTo).not.toBeNull();
    expect(closed.supersedesId).toBeNull();
  });

  it("B5 REVERT (non-APPROVED predecessor): a set supersedesId pointing at a non-APPROVED prior is NOT restored", async () => {
    // The third revert arm: supersedesId IS set, but the predecessor is non-APPROVED
    // (a closed PROPOSED draft, never confirmed). The `status: APPROVED` filter on the
    // predecessor lookup must reject it, so the learning is removed (currentId null),
    // NOT reactivated. This pins that filter against an accidental drop in refactors.
    const npKey = "policy.nonapproved_predecessor_demo";
    const p = await prisma.proceduralRecord.create({
      data: {
        workspaceId,
        procedureKey: npKey,
        title: "Draft predecessor",
        statement: "An earlier unconfirmed draft.",
        status: "PROPOSED",
        isCurrent: false,
        validFrom: new Date("2026-05-01T00:00:00Z"),
        validTo: new Date("2026-05-10T00:00:00Z"),
        supersededAt: new Date("2026-05-10T00:00:00Z"),
        breadcrumb: { provider: "gmail", externalId: "t-np1", permalink: "https://m/x" },
      },
    });
    const r = await prisma.proceduralRecord.create({
      data: {
        workspaceId,
        procedureKey: npKey,
        title: "Confirmed current",
        statement: "The confirmed wording.",
        status: "APPROVED",
        isCurrent: true,
        validFrom: new Date("2026-05-10T00:00:00Z"),
        supersedesId: p.id,
        breadcrumb: { provider: "gmail", externalId: "t-np2", permalink: "https://m/x" },
      },
    });

    const reverted = await decidePolicy(prisma, { procedureId: r.id, decision: "REVERT", workspaceId });
    expect(reverted.ok).toBe(true);
    if (!reverted.ok) return;
    expect(reverted.data.status).toBe("REVERTED");
    // The PROPOSED predecessor is NOT restored: the learning is removed (currentId null).
    expect(reverted.data.currentId).toBeNull();
    const current = await prisma.proceduralRecord.findMany({
      where: { workspaceId, procedureKey: npKey, isCurrent: true },
    });
    expect(current).toHaveLength(0);
    // The PROPOSED predecessor stays closed (never reactivated).
    const stillP = await prisma.proceduralRecord.findFirstOrThrow({ where: { id: p.id } });
    expect(stillP.isCurrent).toBe(false);
    expect(stillP.status).toBe("PROPOSED");
  });

  it("B5 REVERT (non-APPROVED guard): reverting a PROPOSED current row is rejected (409 NOT_DECIDABLE)", async () => {
    const propKey = "policy.proposed_revert_demo";
    const draft = await prisma.proceduralRecord.create({
      data: {
        workspaceId,
        procedureKey: propKey,
        title: "Draft policy",
        statement: "An unconfirmed derived draft.",
        status: "PROPOSED",
        isCurrent: true,
        validFrom: new Date("2026-05-02T00:00:00Z"),
        breadcrumb: { provider: "gmail", externalId: "t-prop", permalink: "https://m/x" },
      },
    });
    const denied = await decidePolicy(prisma, { procedureId: draft.id, decision: "REVERT", workspaceId });
    expect(denied.ok).toBe(false);
    if (denied.ok) return;
    expect(denied.error.code).toBe("POLICY_NOT_DECIDABLE");
    expect(denied.error.statusHint).toBe(409);
    // The draft is untouched (still PROPOSED + current).
    const still = await prisma.proceduralRecord.findFirstOrThrow({ where: { id: draft.id } });
    expect(still.status).toBe("PROPOSED");
    expect(still.isCurrent).toBe(true);
  });

  it("B5 REVERT (cross-tenant): a workspace cannot REVERT another workspace's learning (404)", async () => {
    const sharedKey = "policy.cross_tenant_revert_demo";
    const bRow = await runWithWorkspace(otherWorkspaceId, () =>
      prisma.proceduralRecord.create({
        data: {
          workspaceId: otherWorkspaceId,
          procedureKey: sharedKey,
          title: "B's policy",
          statement: "Workspace B confirmed wording.",
          status: "APPROVED",
          isCurrent: true,
          validFrom: new Date("2026-05-03T00:00:00Z"),
          breadcrumb: { provider: "gmail", externalId: "t-bx", permalink: "https://m/x" },
        },
      }),
    );
    // Workspace A tries to REVERT B's learning: denied (not found in A's scope).
    const denied = await decidePolicy(prisma, { procedureId: bRow.id, decision: "REVERT", workspaceId });
    expect(denied.ok).toBe(false);
    if (denied.ok) return;
    expect(denied.error.code).toBe("POLICY_NOT_FOUND");
    expect(denied.error.statusHint).toBe(404);
    // B's learning is untouched (still APPROVED + current).
    const still = await prisma.proceduralRecord.findFirstOrThrow({ where: { id: bRow.id } });
    expect(still.status).toBe("APPROVED");
    expect(still.isCurrent).toBe(true);
  });

  it("B5 REVERT (regression): after revert, a genuine re-derivation re-supersedes without a unique collision", async () => {
    // Reproduces the data-integrity bug: REVERT closes v2 but used to leave
    // v2.supersedesId = v1.id. Because supersedesId is @unique, the NEXT ingest's
    // insert(... supersedesId: v1.id) (carry-forward over the restored v1) collided
    // with v2, permanently breaking re-derivation for the key. The fix nulls
    // v2.supersedesId on revert so v1.id is free again.
    const escTitle = "Escalation policy";
    const escKey = deriveProcedureKey(escTitle, "gmail");
    const v1 = await prisma.proceduralRecord.create({
      data: {
        workspaceId,
        procedureKey: escKey,
        title: escTitle,
        statement: "Escalate to a manager after two replies.",
        status: "APPROVED",
        isCurrent: false,
        validFrom: new Date("2026-05-01T00:00:00Z"),
        validTo: new Date("2026-05-15T00:00:00Z"),
        supersededAt: new Date("2026-05-15T00:00:00Z"),
        breadcrumb: { provider: "gmail", externalId: "t-esc1", permalink: "https://m/x" },
      },
    });
    const v2 = await prisma.proceduralRecord.create({
      data: {
        workspaceId,
        procedureKey: escKey,
        title: escTitle,
        statement: "Escalate to a manager after one reply.",
        status: "APPROVED",
        isCurrent: true,
        validFrom: new Date("2026-05-15T00:00:00Z"),
        supersedesId: v1.id,
        breadcrumb: { provider: "gmail", externalId: "t-esc2", permalink: "https://m/x" },
      },
    });

    // Revert v2 -> restores v1 as current, and (the fix) frees v1.id by nulling v2.supersedesId.
    const reverted = await decidePolicy(prisma, { procedureId: v2.id, decision: "REVERT", workspaceId });
    expect(reverted.ok).toBe(true);
    if (!reverted.ok) return;
    expect(reverted.data.currentId).toBe(v1.id);
    const closedV2 = await prisma.proceduralRecord.findFirstOrThrow({ where: { id: v2.id } });
    expect(closedV2.supersedesId).toBeNull(); // the link is released

    // A genuine re-derivation on the SAME key now supersedes the restored v1. With
    // the bug this insert collided on supersedesId=v1.id and the ingest threw.
    const result = await ingest(
      workspaceId,
      connectionId,
      fixture(
        "esc-thread-3",
        "Our escalation policy now requires that we always escalate immediately, with no replies first.",
        new Date("2026-05-25T10:00:00Z"),
      ),
      { title: escTitle, statement: "Escalate immediately, no replies." },
    );
    expect(result.ok).toBe(true);

    // Exactly one current row for the key, and v1 has been re-superseded (closed).
    const current = await prisma.proceduralRecord.findMany({
      where: { workspaceId, procedureKey: escKey, isCurrent: true },
    });
    expect(current).toHaveLength(1);
    expect(current[0]?.supersedesId).toBe(v1.id); // the new draft now owns v1.id
    const reClosedV1 = await prisma.proceduralRecord.findFirstOrThrow({ where: { id: v1.id } });
    expect(reClosedV1.isCurrent).toBe(false);
  });

  it("PRIVACY: 0 forbidden durable fields in any ProceduralRecord written", async () => {
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId,
        raw: {
          subjects: [RAW_SUBJECT],
          bodies: [RAW_BODY],
          names: [RAW_NAME],
          addresses: [RAW_ADDRESS],
        },
      }),
    ).resolves.toBeUndefined();
  });

  it("PRIVACY (non-vacuous): a forced ProceduralRecord carrying a name is CAUGHT", async () => {
    const ep = await prisma.episode.findFirstOrThrow({ where: { workspaceId, externalId: "refund-thread-1" } });
    void ep;
    await runWithWorkspace(workspaceId, () =>
      prisma.proceduralRecord.create({
        data: {
          workspaceId,
          procedureKey: "gmail:policy:leak",
          title: "Leaky policy",
          statement: `Refer all refunds to ${RAW_NAME} at ${RAW_ADDRESS}.`,
          status: "PROPOSED",
          isCurrent: true,
          validFrom: new Date(),
          breadcrumb: { provider: "GMAIL", externalId: "leak", permalink: "https://x" },
        },
      }),
    );
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId,
        raw: { names: [RAW_NAME], addresses: [RAW_ADDRESS] },
      }),
    ).rejects.toThrow(/FORBIDDEN durable field/);
    // Clean up the planted row so later assertions in the file are unaffected.
    await runWithWorkspace(workspaceId, () =>
      prisma.proceduralRecord.deleteMany({ where: { workspaceId, procedureKey: "gmail:policy:leak" } }),
    );
  });

  it("TENANCY: a workspace cannot CONFIRM another workspace's policy; the reader is scoped", async () => {
    // Seed a PROPOSED draft in workspace B via ingest.
    await ingest(
      otherWorkspaceId,
      otherConnectionId,
      fixture("b-refund-1", REFUND_DERIVED, new Date("2026-05-10T10:00:00Z")),
      { title: "Refund policy", statement: "We refund within 30 days of purchase." },
    );
    const bDraft = await prisma.proceduralRecord.findFirstOrThrow({
      where: { workspaceId: otherWorkspaceId, isCurrent: true, status: "PROPOSED" },
    });

    // Workspace A tries to confirm B's draft: denied (not found in A's scope).
    const denied = await decidePolicy(prisma, { procedureId: bDraft.id, decision: "CONFIRM", workspaceId });
    expect(denied.ok).toBe(false);
    if (denied.ok) return;
    expect(denied.error.code).toBe("POLICY_NOT_FOUND");
    expect(denied.error.statusHint).toBe(404);

    // B's draft is untouched (still PROPOSED, never confirmed by A).
    const stillDraft = await prisma.proceduralRecord.findFirstOrThrow({ where: { id: bDraft.id } });
    expect(stillDraft.status).toBe("PROPOSED");

    // The reader is scoped: a fresh empty workspace sees no refund policy.
    const emptyWs = await prisma.workspace.create({ data: { name: "Empty M10 WS" } });
    const answer = await lookupPolicy(emptyWs.id, "refund");
    expect(answer["declined"]).toBe(true);
  });
});

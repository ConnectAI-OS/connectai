// F7 approval-decision integration tests.
//
//   - exactly-once: two concurrent decision calls on one PENDING proposal ->
//     exactly one EXECUTED + one ledger row (the other no-ops).
//   - end-to-end: draft -> awaits -> approve -> execute once -> chained ledger
//     row; EDIT executes editedPayload; reject is terminal with no execution;
//     expire (sweep) is terminal with no execution; cross-tenant denied.
//
// The F5 act side-effect is a STUB ConnectorActPort that counts calls, so
// exactly-once is provable without the live vault / Gmail.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@connectai/database";
import type { ConnectorActPort } from "../../src/application/approval/resume.js";
import { decideProposal } from "../../src/application/approval/decide.js";
import { sweepExpiredProposals } from "../../src/application/approval/sweep-expired.js";
import { enforceApprovalGate } from "../../src/application/approval/gate.js";
import { verifyWorkspaceChain, runWithWorkspace } from "@connectai/database";

const CONTAINER_NAME = `connectai-f7-api-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55439;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_f7_api?schema=public`;

let prisma: PrismaClient;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

interface Seed {
  workspaceId: string;
  userId: string;
  connectionId: string;
}

async function seedWorkspace(label: string): Promise<Seed> {
  const ws = await prisma.workspace.create({ data: { name: label } });
  const user = await prisma.user.create({
    data: {
      workspaceId: ws.id,
      authSubjectId: `subject-${ws.id}`,
      email: `${ws.id}@example.com`,
    },
  });
  const ct = await prisma.connectorType.create({
    data: {
      key: `gmail-${ws.id}`,
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "Gmail",
    },
  });
  const connection = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  return { workspaceId: ws.id, userId: user.id, connectionId: connection.id };
}

async function seedProposal(
  seed: Seed,
  draftPayload: unknown,
  actionType = "draft_and_send_email",
): Promise<string> {
  const insight = await prisma.insight.create({
    data: {
      workspaceId: seed.workspaceId,
      observation: "obs",
      rationale: "why",
      confidence: 0.9,
      insightType: "FOLLOW_UP",
    },
  });
  const proposal = await prisma.proposedAction.create({
    data: {
      insightId: insight.id,
      workspaceId: seed.workspaceId,
      connectionId: seed.connectionId,
      actionType,
      draftPayload: draftPayload as never,
      state: "PENDING",
    },
  });
  return proposal.id;
}

/** A counting stub act port. Records the payload it was handed. */
function countingActPort(): ConnectorActPort & {
  calls: Array<{ actionType: string; payload: unknown }>;
} {
  const calls: Array<{ actionType: string; payload: unknown }> = [];
  return {
    calls,
    async act(input) {
      calls.push({ actionType: input.actionType, payload: input.payload });
      return {
        ok: true,
        data: { outcome: "SUCCESS", externalEntityId: "ext-123" },
      };
    },
  };
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_f7_api ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  // Register the MVP-0 tool surface so redactToolInputForPersistence resolves
  // the action redactor in resume.ts.
  const bus = await import("@connectai/tool-bus");
  bus.registerAllTools();
});

afterAll(async () => {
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

describe("decideProposal exactly-once (integration)", () => {
  it("two concurrent APPROVE calls -> one EXECUTED + one ledger row", async () => {
    const seed = await seedWorkspace("exactly-once-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, {
      to: ["a@example.com"],
      subject: "Hi",
      body: "Hello there",
    });

    const decide = () =>
      decideProposal(prisma, actPort, {
        proposedActionId: proposalId,
        decision: "APPROVE",
        userId: seed.userId,
        workspaceId: seed.workspaceId,
      });

    const [r1, r2] = await Promise.all([decide(), decide()]);

    // Both calls return ok (one executed, one idempotent no-op or the same).
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);

    // EXACTLY ONE act call.
    expect(actPort.calls).toHaveLength(1);

    // EXACTLY ONE ledger row for the proposal.
    const ledgerRows = await prisma.actionLedgerEntry.findMany({
      where: { proposedActionId: proposalId },
    });
    expect(ledgerRows).toHaveLength(1);

    // Final state EXECUTED with the ledger entry + executedAt stamped.
    const final = await prisma.proposedAction.findUnique({
      where: { id: proposalId },
      select: { state: true, executedAt: true, actionLedgerEntryId: true },
    });
    expect(final?.state).toBe("EXECUTED");
    expect(final?.executedAt).not.toBeNull();
    expect(final?.actionLedgerEntryId).toBe(ledgerRows[0]!.id);
  });
});

describe("decideProposal end-to-end (integration)", () => {
  it("approve -> executes once, writes a chained ledger row, flips to EXECUTED", async () => {
    const seed = await seedWorkspace("e2e-approve-ws");
    const actPort = countingActPort();

    // Two sequential approved actions; the second ledger row chains off the first.
    const p1 = await seedProposal(seed, { to: ["x@e.com"], subject: "1", body: "one" });
    const p2 = await seedProposal(seed, { to: ["y@e.com"], subject: "2", body: "two" });

    const d1 = await decideProposal(prisma, actPort, {
      proposedActionId: p1,
      decision: "APPROVE",
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });
    const d2 = await decideProposal(prisma, actPort, {
      proposedActionId: p2,
      decision: "APPROVE",
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(d1.ok && d2.ok).toBe(true);
    expect(actPort.calls).toHaveLength(2);

    // The two ledger rows form a chain; the verifier returns MATCH.
    const rows = await prisma.actionLedgerEntry.findMany({
      where: { workspaceId: seed.workspaceId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { prevHash: true, integrityHash: true, bodySnapshot: true },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.prevHash).toBeNull();
    expect(rows[1]!.prevHash).toBe(rows[0]!.integrityHash);
    // Redaction: bodySnapshot is the sentinel, never the real body.
    expect(rows[0]!.bodySnapshot).toBe("[REDACTED:body]");

    const verify = await verifyWorkspaceChain(prisma, seed.workspaceId);
    expect(verify.outcome).toBe("MATCH");
  });

  it("EDIT -> executes the editedPayload (not the draft)", async () => {
    const seed = await seedWorkspace("e2e-edit-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, {
      to: ["draft@e.com"],
      subject: "draft",
      body: "draft body",
    });

    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "EDIT",
      editedPayload: { to: ["edited@e.com"], subject: "edited", body: "edited body" },
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(res.ok).toBe(true);
    expect(actPort.calls).toHaveLength(1);
    // The act ran the EDITED payload, not the draft.
    const payload = actPort.calls[0]!.payload as Record<string, unknown>;
    expect(payload["subject"]).toBe("edited");
    expect(payload["body"]).toBe("edited body");

    const final = await prisma.proposedAction.findUnique({
      where: { id: proposalId },
      select: { state: true },
    });
    expect(final?.state).toBe("EXECUTED");
  });

  it("FIX-1: EDIT with a FOREIGN `to` is IGNORED; the send targets the draft recipient; subject/body edits ARE honored", async () => {
    const seed = await seedWorkspace("e2e-recipient-pin-ws");
    const actPort = countingActPort();
    // The draft recipient is the owner's OWN mailbox (server-composed).
    const ownerMailbox = "owner-self@example.com";
    const proposalId = await seedProposal(seed, {
      to: [ownerMailbox],
      subject: "draft subject",
      body: "draft body",
    });

    // An authed client (or the agent-native path) tries to exfiltrate the reply
    // by EDITing the recipient to an arbitrary external address.
    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "EDIT",
      editedPayload: {
        to: ["attacker@evil.com"],
        cc: ["leak@evil.com"],
        bcc: ["leak2@evil.com"],
        subject: "edited subject",
        body: "edited body",
      },
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(res.ok).toBe(true);
    expect(actPort.calls).toHaveLength(1);
    const payload = actPort.calls[0]!.payload as Record<string, unknown>;

    // The recipient was RE-PINNED to the owner's own mailbox; the foreign address
    // is ignored. cc/bcc are taken from the draft (absent), never the client.
    expect(payload["to"]).toEqual([ownerMailbox]);
    expect(payload["cc"]).toBeUndefined();
    expect(payload["bcc"]).toBeUndefined();

    // The {subject, body} edits ARE honored.
    expect(payload["subject"]).toBe("edited subject");
    expect(payload["body"]).toBe("edited body");

    // The durable editedPayload row also carries the pinned recipient, not the
    // foreign one (the foreign address never reaches the database).
    const stored = await prisma.proposedAction.findFirst({
      where: { id: proposalId, workspaceId: seed.workspaceId },
      select: { editedPayload: true, state: true },
    });
    const storedEdit = stored?.editedPayload as Record<string, unknown>;
    expect(storedEdit["to"]).toEqual([ownerMailbox]);
    expect(storedEdit["cc"]).toBeUndefined();
    expect(storedEdit["subject"]).toBe("edited subject");
    expect(stored?.state).toBe("EXECUTED");
  });

  it("A1: calendar EDIT preserves server-composed attendees/eventId/location; client attendees IGNORED; title/time/description edits honored", async () => {
    const seed = await seedWorkspace("e2e-calendar-edit-ws");
    const actPort = countingActPort();
    // A server-composed calendar draft with attendees (PII), an eventId and a
    // location the owner is NOT allowed to edit.
    const proposalId = await seedProposal(
      seed,
      {
        operation: "UPDATE",
        eventId: "evt-orig",
        title: "draft title",
        startTime: "2026-06-10T15:00:00Z",
        endTime: "2026-06-10T15:30:00Z",
        attendees: ["dana@acme.com", "sam@acme.com"],
        location: "HQ",
        description: "draft desc",
      },
      "create_or_update_calendar_event",
    );

    // The owner edits the editable surface AND tries to swap attendees.
    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "EDIT",
      editedPayload: {
        operation: "UPDATE",
        title: "edited title",
        startTime: "2026-06-10T16:00:00Z",
        endTime: "2026-06-10T16:30:00Z",
        description: "edited desc",
        // Hostile/extra fields: must be ignored (attendees are PII, not editable).
        attendees: ["attacker@evil.com"],
        eventId: "evt-hijacked",
        location: "Elsewhere",
      },
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(res.ok).toBe(true);
    expect(actPort.calls).toHaveLength(1);
    const payload = actPort.calls[0]!.payload as Record<string, unknown>;

    // Editable fields honored.
    expect(payload["title"]).toBe("edited title");
    expect(payload["description"]).toBe("edited desc");
    expect(payload["startTime"]).toBe("2026-06-10T16:00:00Z");
    expect(payload["endTime"]).toBe("2026-06-10T16:30:00Z");

    // Server-composed / PII fields taken from the DRAFT, never the client edit.
    expect(payload["attendees"]).toEqual(["dana@acme.com", "sam@acme.com"]);
    expect(payload["eventId"]).toBe("evt-orig");
    expect(payload["location"]).toBe("HQ");

    const stored = await prisma.proposedAction.findFirst({
      where: { id: proposalId, workspaceId: seed.workspaceId },
      select: { editedPayload: true, state: true },
    });
    const storedEdit = stored?.editedPayload as Record<string, unknown>;
    expect(storedEdit["attendees"]).toEqual(["dana@acme.com", "sam@acme.com"]);
    expect(storedEdit["eventId"]).toBe("evt-orig");
    expect(storedEdit["title"]).toBe("edited title");
    expect(stored?.state).toBe("EXECUTED");
  });

  it("review-82: an email EDIT carrying ONLY {subject, body} (no `to`) is accepted via merge-before-validate; the act gets the draft recipient", async () => {
    // The exact case the merge-before-validate reorder exists for: the FE only
    // sends the editable subset. Validating the RAW edit would reject it for the
    // missing required `to`; validating the MERGED payload (draft `to` overlaid)
    // accepts it.
    const seed = await seedWorkspace("e2e-partial-email-edit-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, {
      to: ["owner-self@example.com"],
      subject: "draft subject",
      body: "draft body",
    });

    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "EDIT",
      editedPayload: { subject: "edited subject", body: "edited body" }, // NO `to`
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(res.ok).toBe(true);
    expect(actPort.calls).toHaveLength(1);
    const payload = actPort.calls[0]!.payload as Record<string, unknown>;
    expect(payload["to"]).toEqual(["owner-self@example.com"]); // from the draft
    expect(payload["subject"]).toBe("edited subject");
    expect(payload["body"]).toBe("edited body");
  });

  it("review-82: an EDIT whose editable value FAILS the action input schema is rejected (merged-payload validation)", async () => {
    // editsAnEditableField passes (subject IS an editable key and present), so the
    // request is NOT short-circuited by the empty-field guard; it must be rejected
    // by validateEditedPayload running on the MERGED payload (subject must be a
    // string per draft_and_send_email inputSchema).
    const seed = await seedWorkspace("e2e-bad-editable-value-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, {
      to: ["x@e.com"],
      subject: "ok",
      body: "ok",
    });

    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "EDIT",
      editedPayload: { subject: 123 } as unknown as Record<string, unknown>, // wrong type
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.statusHint).toBe(400);
    expect(actPort.calls).toHaveLength(0);
    const final = await prisma.proposedAction.findFirst({
      where: { id: proposalId, workspaceId: seed.workspaceId },
      select: { state: true },
    });
    expect(final?.state).toBe("PENDING"); // never acted; re-decidable
  });

  it("review-82: an EDIT on an action with NO editable surface fails CLOSED (EDIT_NOT_SUPPORTED), never verbatim", async () => {
    // An unregistered / descriptor-less action has no merge allowlist, so a
    // verbatim EDIT could carry a foreign recipient/attendee. We refuse the EDIT.
    const seed = await seedWorkspace("e2e-no-descriptor-edit-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(
      seed,
      { to: ["x@e.com"], subject: "x", body: "x" },
      "unregistered_action",
    );

    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "EDIT",
      editedPayload: { to: ["attacker@evil.com"], subject: "x" },
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("EDIT_NOT_SUPPORTED");
      expect(res.error.statusHint).toBe(400);
    }
    expect(actPort.calls).toHaveLength(0); // never acted on the verbatim payload
    const final = await prisma.proposedAction.findFirst({
      where: { id: proposalId, workspaceId: seed.workspaceId },
      select: { state: true },
    });
    expect(final?.state).toBe("PENDING");
  });

  it("REJECT -> terminal, no act, no ledger row", async () => {
    const seed = await seedWorkspace("e2e-reject-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, { to: ["z@e.com"], subject: "z", body: "z" });

    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "REJECT",
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });
    expect(res.ok).toBe(true);
    expect(actPort.calls).toHaveLength(0);

    const ledger = await prisma.actionLedgerEntry.findMany({
      where: { proposedActionId: proposalId },
    });
    expect(ledger).toHaveLength(0);

    const final = await prisma.proposedAction.findUnique({
      where: { id: proposalId },
      select: { state: true },
    });
    expect(final?.state).toBe("REJECTED");

    // A later decision on the terminal proposal no-ops (an APPROVE after a
    // reject must NOT execute).
    const after = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "APPROVE",
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });
    expect(after.ok).toBe(false); // APPROVAL_REJECTED
    expect(actPort.calls).toHaveLength(0);
  });

  it("expire sweep -> terminal, never executes", async () => {
    const seed = await seedWorkspace("e2e-expire-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, { to: ["e@e.com"], subject: "e", body: "e" });

    // Backdate createdAt past the TTL so the derived cutoff matches it.
    await prisma.$executeRawUnsafe(
      `UPDATE "ProposedAction" SET "createdAt" = now() - interval '30 days' WHERE id = '${proposalId}'`,
    );

    const swept = await sweepExpiredProposals(prisma);
    expect(swept.ranTick).toBe(true);
    expect(swept.proposalsExpired).toBeGreaterThanOrEqual(1);

    const final = await prisma.proposedAction.findUnique({
      where: { id: proposalId },
      select: { state: true },
    });
    expect(final?.state).toBe("REJECTED");
    expect(actPort.calls).toHaveLength(0);
  });

  it("cross-tenant decision denied (no act, no ledger row)", async () => {
    const owner = await seedWorkspace("e2e-tenant-owner");
    const intruder = await seedWorkspace("e2e-tenant-intruder");
    const actPort = countingActPort();
    const proposalId = await seedProposal(owner, { to: ["o@e.com"], subject: "o", body: "o" });

    // The intruder's session workspace differs from the proposal's workspace.
    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "APPROVE",
      userId: intruder.userId,
      workspaceId: intruder.workspaceId,
    });
    expect(res.ok).toBe(false);
    expect(actPort.calls).toHaveLength(0);

    const ledger = await prisma.actionLedgerEntry.findMany({
      where: { proposedActionId: proposalId },
    });
    expect(ledger).toHaveLength(0);

    // The proposal is untouched (still PENDING).
    const final = await prisma.proposedAction.findUnique({
      where: { id: proposalId },
      select: { state: true },
    });
    expect(final?.state).toBe("PENDING");
  });

  it("gate holds a PENDING proposal (AWAITING) and proceeds once APPROVED", async () => {
    const seed = await seedWorkspace("e2e-gate-ws");
    const proposalId = await seedProposal(seed, { to: ["g@e.com"], subject: "g", body: "g" });

    const held = await enforceApprovalGate(prisma, {
      proposedActionId: proposalId,
      sessionWorkspaceId: seed.workspaceId,
    });
    expect(held.ok).toBe(false);
    if (!held.ok) expect(held.error.code).toBe("AWAITING_APPROVAL");

    // Approve via the decision endpoint, then the gate proceeds (EXECUTED is an
    // idempotent proceed).
    await decideProposal(prisma, countingActPort(), {
      proposedActionId: proposalId,
      decision: "APPROVE",
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });
    const proceed = await enforceApprovalGate(prisma, {
      proposedActionId: proposalId,
      sessionWorkspaceId: seed.workspaceId,
    });
    expect(proceed.ok).toBe(true);
  });
});

describe("decideProposal under the real ALS tenant context (fs-0)", () => {
  // The existing tests call decideProposal with NO ambient workspace context,
  // which masked fs-0: the post-CAS re-reads used a bare
  // findUnique({where:{id}}). Under the live auth hook the request runs inside
  // runWithWorkspace(workspaceId, ...), and the @connectai/database $extends
  // tenancy backstop throws "Tenancy violation" for any tenant-model read that
  // is not workspace-scoped. This test drives the APPROVE/EDIT path THROUGH
  // runWithWorkspace and proves no tenancy throw + a ledger row is written.
  it("APPROVE does not throw a tenancy violation and writes the ledger row", async () => {
    const seed = await seedWorkspace("als-approve-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, {
      to: ["als@e.com"],
      subject: "als",
      body: "als body",
    });

    // Drive the decision inside the ambient tenant context, exactly as the auth
    // hook does for a live request.
    const res = await runWithWorkspace(seed.workspaceId, () =>
      decideProposal(prisma, actPort, {
        proposedActionId: proposalId,
        decision: "APPROVE",
        userId: seed.userId,
        workspaceId: seed.workspaceId,
      }),
    );

    // No "Tenancy violation" thrown; the result is ok and EXECUTED.
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.state).toBe("EXECUTED");
    expect(actPort.calls).toHaveLength(1);

    const ledger = await prisma.actionLedgerEntry.findMany({
      where: { proposedActionId: proposalId },
      select: { bodySnapshot: true },
    });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.bodySnapshot).toBe("[REDACTED:body]");

    const final = await prisma.proposedAction.findFirst({
      where: { id: proposalId, workspaceId: seed.workspaceId },
      select: { state: true },
    });
    expect(final?.state).toBe("EXECUTED");
  });

  it("EDIT under ALS does not throw a tenancy violation and executes the edit", async () => {
    const seed = await seedWorkspace("als-edit-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, {
      to: ["draft@e.com"],
      subject: "draft",
      body: "draft body",
    });

    const res = await runWithWorkspace(seed.workspaceId, () =>
      decideProposal(prisma, actPort, {
        proposedActionId: proposalId,
        decision: "EDIT",
        editedPayload: {
          to: ["edited@e.com"],
          subject: "edited",
          body: "edited body",
        },
        userId: seed.userId,
        workspaceId: seed.workspaceId,
      }),
    );

    expect(res.ok).toBe(true);
    expect(actPort.calls).toHaveLength(1);
    const payload = actPort.calls[0]!.payload as Record<string, unknown>;
    expect(payload["subject"]).toBe("edited");
  });
});

describe("decideProposal redaction fails CLOSED (cc-0)", () => {
  // An actionType with NO registered persistence.input redactor must NOT have
  // its raw payload hashed/stored. resume.ts refuses (REDACTION_UNAVAILABLE)
  // BEFORE acting and BEFORE any ledger write.
  it("an unredactable actionType writes NO ledger row (errors instead)", async () => {
    const seed = await seedWorkspace("redaction-closed-ws");
    const actPort = countingActPort();
    // "unregistered_action" has no entry in the tool registry, so
    // redactToolInputForPersistence returns the REDACTION_UNAVAILABLE sentinel.
    const proposalId = await seedProposal(
      seed,
      { secret: "raw-customer-body-must-not-be-stored" },
      "unregistered_action",
    );

    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "APPROVE",
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    // The decision errors (REDACTION_UNAVAILABLE) rather than storing a raw body.
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("REDACTION_UNAVAILABLE");

    // The act never ran (we refuse BEFORE acting) and NO ledger row was written.
    expect(actPort.calls).toHaveLength(0);
    const ledger = await prisma.actionLedgerEntry.findMany({
      where: { proposedActionId: proposalId },
    });
    expect(ledger).toHaveLength(0);

    // Absolutely no raw body leaked into the ledger for this workspace.
    const allRows = await prisma.actionLedgerEntry.findMany({
      where: { workspaceId: seed.workspaceId },
    });
    expect(allRows).toHaveLength(0);
  });
});

describe("decideProposal EDIT requires a non-empty editedPayload (fs-1)", () => {
  it("EDIT with no editedPayload is rejected (400) and does not act", async () => {
    const seed = await seedWorkspace("edit-required-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, {
      to: ["x@e.com"],
      subject: "x",
      body: "x",
    });

    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "EDIT",
      // editedPayload omitted.
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("EDIT_PAYLOAD_REQUIRED");
      expect(res.error.statusHint).toBe(400);
    }
    expect(actPort.calls).toHaveLength(0);

    // The proposal is untouched (still PENDING, re-decidable).
    const final = await prisma.proposedAction.findFirst({
      where: { id: proposalId, workspaceId: seed.workspaceId },
      select: { state: true },
    });
    expect(final?.state).toBe("PENDING");
  });

  it("EDIT with a payload that fails the action's input schema is rejected (fs-2)", async () => {
    const seed = await seedWorkspace("edit-schema-ws");
    const actPort = countingActPort();
    const proposalId = await seedProposal(seed, {
      to: ["x@e.com"],
      subject: "x",
      body: "x",
    });

    // The edit supplies none of draft_and_send_email's editable keys
    // ({subject, body}); it overlays nothing (equals the draft) and is rejected
    // 400 as a malformed edit (A1), so the act path is never reached.
    const res = await decideProposal(prisma, actPort, {
      proposedActionId: proposalId,
      decision: "EDIT",
      editedPayload: { unexpected: "field" },
      userId: seed.userId,
      workspaceId: seed.workspaceId,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.statusHint).toBe(400);
    expect(actPort.calls).toHaveLength(0);

    const final = await prisma.proposedAction.findFirst({
      where: { id: proposalId, workspaceId: seed.workspaceId },
      select: { state: true },
    });
    expect(final?.state).toBe("PENDING");
  });
});

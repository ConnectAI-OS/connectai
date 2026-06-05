// Integration: the S4 CONTENT-PROPOSAL pass over governed raw, FAITHFULNESS-GATED
// (database.md section 2; the design AI-slop flag). A proposal drafted from recent
// Chunk.rawText MUST cite the raw chunk(s) it is grounded in; an ungrounded /
// fabricated proposal is DECLINED by the SAME deterministic faithfulness discipline
// the query router uses (every cited id maps to a returned chunk; nothing cited =>
// unbacked => decline).
//
// This test proves: (a) a grounded proposal carries a citation to a real raw chunk
// and passes the gate, AND wires into the UNCHANGED ProposedAction path (a PENDING
// row the approval gate + ledger already handle); (b) an ungrounded proposal (the
// negative control) is declined and NO ProposedAction is written; (c) the durable-
// write assertion stays green (no raw body leaks into a NON-rawText durable column).
//
// Hermetic: the compose LLM is INJECTED (a deterministic stub, no Ollama). Throwaway
// pgvector container with migrations applied. Run with --no-file-parallelism.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok } from "@connectai/result";
import type { PrismaClient } from "@connectai/database";
import {
  proposeFromRaw,
  type ProposalComposeLLM,
} from "../../src/application/insights/content-proposal.js";
import { assertNoForbiddenDurableFields } from "../privacy/durable-write-assertion.js";

const CONTAINER_NAME = `connectai-s4cp-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 59300 + Math.floor(Math.random() * 600);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}
function breadcrumb(externalId: string) {
  return { provider: "GMAIL", externalId, permalink: `https://example.test/gmail/${externalId}` };
}

async function seedWs(name: string): Promise<{ workspaceId: string; connectionId: string }> {
  const ct = await prisma.connectorType.upsert({
    where: { key: `gmail-${name}` },
    update: {},
    create: { key: `gmail-${name}`, mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const ws = await prisma.workspace.create({ data: { name } });
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  return { workspaceId: ws.id, connectionId: conn.id };
}

async function seedRawChunk(
  ws: { workspaceId: string; connectionId: string },
  externalId: string,
  rawText: string,
  occurredAt: Date,
): Promise<string> {
  const ep = await prisma.episode.create({
    data: {
      workspaceId: ws.workspaceId,
      connectionId: ws.connectionId,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt,
      breadcrumb: breadcrumb(externalId),
      coverageState: "RECENT_WINDOW",
    },
  });
  const chunk = await prisma.chunk.create({
    data: {
      workspaceId: ws.workspaceId,
      episodeId: ep.id,
      rawText,
      derivedText: "A derived placeholder (not the retrieval source for this pass).",
      breadcrumb: breadcrumb(externalId),
      tokenCount: rawText.split(/\s+/).length,
    },
  });
  return chunk.id;
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(`DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`);
  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
}, 180_000);

afterAll(async () => {
  try { if (prisma) await prisma.$disconnect(); } catch { /* ignore */ }
  try { sh(`docker stop ${CONTAINER_NAME}`); } catch { /* ignore */ }
});

describe("S4 content-proposal pass over raw (faithfulness-gated)", () => {
  it("a proposal GROUNDED in a raw chunk carries a citation, passes the gate, and creates a PENDING ProposedAction", async () => {
    const ws = await seedWs("cp-grounded");
    const chunkId = await seedRawChunk(
      ws,
      "cp-1",
      "Customer asked whether the annual maintenance plan covers parts replacement. They want a written confirmation this week.",
      new Date("2026-06-04T10:00:00Z"),
    );

    // INJECTED compose LLM: emits a draft that CITES the real raw chunk id (grounded).
    const composeLLM: ProposalComposeLLM = async (input) => {
      // The evidence wrapping (in the user message) carries the real chunk id; cite it.
      const userContent = input.messages.map((m) => m.content).join("\n");
      expect(userContent).toContain(chunkId);
      return ok({
        finalText: `Confirm in writing that the annual maintenance plan covers parts replacement, before end of week. [${chunkId}]`,
        finishReason: "end_turn",
        contractOk: true,
        contractRetries: 0,
      });
    };

    const result = await runWithWorkspace(ws.workspaceId, () =>
      proposeFromRaw(prisma, ws.workspaceId, { dispatchLLM: composeLLM }, new Date("2026-06-05T12:00:00Z")),
    );

    expect(result.declined).toBe(false);
    if (result.declined) throw new Error("expected a grounded proposal");
    // The proposal cites the real raw chunk it is grounded in.
    expect(result.citedChunkIds).toContain(chunkId);
    // It wired into the UNCHANGED ProposedAction path: a PENDING row exists.
    const proposal = await prisma.proposedAction.findUniqueOrThrow({
      where: { id: result.proposedActionId },
      select: { state: true, actionType: true, draftPayload: true, workspaceId: true },
    });
    expect(proposal.state).toBe("PENDING");
    expect(proposal.workspaceId).toBe(ws.workspaceId);

    // DURABLE-WRITE ASSERTION stays green: the raw body did not leak into a
    // NON-rawText durable column. The exact raw body is passed as a forbidden
    // string; it must NOT appear in any scanned (non-rawText) column, including the
    // proposal's draftPayload (which the assertion does not scan, but we ALSO check
    // the draftPayload below explicitly).
    await assertNoForbiddenDurableFields({
      prisma,
      workspaceId: ws.workspaceId,
      raw: { bodies: ["covers parts replacement. They want a written confirmation"] },
    });
    // Belt-and-suspenders: the proposal draftPayload must carry only the DERIVED
    // nudge + the citation chunk ids, never the verbatim raw body.
    const payload = JSON.stringify(proposal.draftPayload);
    expect(payload).not.toContain("They want a written confirmation this week");
  });

  it("NEGATIVE CONTROL: an UNGROUNDED proposal (cites nothing real) is DECLINED and writes NO ProposedAction", async () => {
    const ws = await seedWs("cp-ungrounded");
    await seedRawChunk(
      ws,
      "cp-2",
      "Invoice 8841 is overdue by ten days; the customer promised payment by Friday.",
      new Date("2026-06-04T11:00:00Z"),
    );

    // INJECTED compose LLM that FABRICATES: it cites an id that is NOT a returned
    // chunk (a hallucinated citation), so the deterministic faithfulness gate
    // rejects it.
    const fabricatingLLM: ProposalComposeLLM = async () =>
      ok({
        finalText: "Offer the customer a 20% discount to close the deal today. [chunk_fabricated_999]",
        finishReason: "end_turn",
        contractOk: true,
        contractRetries: 0,
      });

    const before = await prisma.proposedAction.count({ where: { workspaceId: ws.workspaceId } });
    const result = await runWithWorkspace(ws.workspaceId, () =>
      proposeFromRaw(prisma, ws.workspaceId, { dispatchLLM: fabricatingLLM }, new Date("2026-06-05T12:00:00Z")),
    );

    expect(result.declined).toBe(true);
    if (!result.declined) throw new Error("expected a decline");
    expect(result.reason).toBe("ungrounded");
    // No ProposedAction was written: an ungrounded proposal never reaches approval.
    const after = await prisma.proposedAction.count({ where: { workspaceId: ws.workspaceId } });
    expect(after).toBe(before);
  });

  it("NEGATIVE CONTROL: a proposal that cites NOTHING at all is DECLINED (unbacked)", async () => {
    const ws = await seedWs("cp-uncited");
    await seedRawChunk(ws, "cp-3", "A short raw note about a shipment delay on order 12.", new Date("2026-06-04T12:00:00Z"));

    const uncitedLLM: ProposalComposeLLM = async () =>
      ok({ finalText: "Send a friendly check-in to everyone this week.", finishReason: "end_turn", contractOk: true, contractRetries: 0 });

    const result = await runWithWorkspace(ws.workspaceId, () =>
      proposeFromRaw(prisma, ws.workspaceId, { dispatchLLM: uncitedLLM }, new Date("2026-06-05T12:00:00Z")),
    );
    expect(result.declined).toBe(true);
  });

  it("declines cleanly when the workspace has NO recent raw chunks (nothing to ground in)", async () => {
    const ws = await seedWs("cp-empty");
    const neverCalled: ProposalComposeLLM = async () => {
      throw new Error("compose must not run when there is no raw to ground in");
    };
    const result = await runWithWorkspace(ws.workspaceId, () =>
      proposeFromRaw(prisma, ws.workspaceId, { dispatchLLM: neverCalled }, new Date("2026-06-05T12:00:00Z")),
    );
    expect(result.declined).toBe(true);
    if (!result.declined) throw new Error("expected a decline");
    expect(result.reason).toBe("no-raw");
  });
});

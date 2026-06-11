// Live app-proof for query-usability-redirection STAGE 1c, over the REAL pipeline: the dev DB, real
// Ollama (qwen3.5 routing + mxbai-embed-large retrieval), and the actual routeAndAnswer entry point
// that BOTH the web POST /query controller and the MCP `ask` tool call. Proves the S1c golden rows
// describe REAL running-app behavior (not just the hermetic seeded harness):
//
//   The FROZEN capability-gap golden rows (Slack + Notion, derived here from buildGoldenSet so the
//   proof cannot drift from the committed corpus) each run through the real DEFAULT (loop) router on
//   a workspace that connects Gmail but NEITHER Slack NOR Notion, over real Ollama, and return
//   reason="capability-gap" with honest connect copy, NEVER the generic "could not find an answer".
//   This is the deterministic namedProviderGapKind path the declineClassGate now pins in the harness.
//   Cross-check (independent of the router): a direct Prisma query confirms the workspace has >0
//   connected sources but ZERO Slack/Notion connections, so the gap is real, not a seeding artifact.
//
// Run (against a dev postgres + Ollama):
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest OLLAMA_EMBED_MODEL=mxbai-embed-large \
//   OLLAMA_BASE_URL=http://localhost:11434 NODE_ENV=development npx tsx scripts/dev/prove-qur-s1c.ts
// No em dashes (CLAUDE.md).
import { prisma, runWithWorkspace } from "@connectai/database";
import { embed } from "@connectai/inference";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer } from "../../apps/api/src/application/services/query/router.js";
import type { AppContext } from "../../apps/api/src/application/context.js";
import { buildGoldenSet } from "../../apps/api/test/eval/golden-set.js";
import type { FixtureBrain } from "../../apps/api/test/eval/fixture-brain.js";

const NOW = new Date();

// A deliberate partial AppContext stub for this throwaway proof (matches the prove-*.ts idiom):
// routeAndAnswer reads only requestId, actor (workspaceId), and now.
function ctxFor(workspaceId: string): AppContext {
  return {
    requestId: "req_prove_s1c",
    actor: { userId: "usr_prove_s1c", workspaceId },
    now: NOW,
  } as unknown as AppContext;
}

// A minimal synthetic FixtureBrain: buildGoldenSet reads these fields to bind OTHER rows' fixture
// ids, but the capability-gap rows we extract do NOT depend on fixture ids (expectedMembership is
// 'DECLINE'). Mirrors test/eval/golden-set.unit.test.ts so the corpus builds without a DB seed.
function syntheticFixture(): FixtureBrain {
  return {
    acme: {
      workspaceId: "ws-acme", gmailConnectionId: "g", calendarConnectionId: "c", githubConnectionId: "h",
      intercomConnectionId: "i", jiraConnectionId: "j", stripeConnectionId: "s", attioConnectionId: "a",
      shippingChunkId: "ACME_SHIP", offsiteGmailChunkId: "ACME_OFF_G", offsiteCalendarChunkId: "ACME_OFF_C",
      offsiteGitHubChunkId: "ACME_OFF_H", intercomTicketChunkId: "ACME_INTERCOM_TICKET",
      dealEntityId: "ACME_DEAL_E", dealClosedFactId: "ACME_DEAL_CLOSED", dealOpenFactId: "ACME_DEAL_OPEN",
      personEntityId: "ACME_PERSON", refundPolicyId: "ACME_POLICY", offsiteCalendarFactId: "ACME_OFF_FACT",
      quickBooksConnectionId: "qbo", quickBooksInvoiceChunkId: "ACME_QBO_INVOICE",
      quickBooksBillChunkId: "ACME_QBO_BILL", quickBooksCashFactId: "ACME_QBO_CASH_FACT",
      jiraBlockerChunkId: "ACME_JIRA_BLOCKER", jiraSprintChunkId: "ACME_JIRA_SPRINT",
      jiraBlockerFactId: "ACME_JIRA_BLOCKER_FACT", stripeRevenueChunkId: "ACME_STRIPE_REV",
      attioCrmChunkId: "ACME_ATTIO_CRM",
    },
    globex: {
      workspaceId: "ws-globex", gmailConnectionId: "g2", calendarConnectionId: "c2", githubConnectionId: "h2",
      intercomConnectionId: "i2", jiraConnectionId: "j2", stripeConnectionId: "s2", attioConnectionId: "a2",
      shippingChunkId: "GBX_SHIP", refundPolicyId: "GBX_POLICY", histEntityId: "GBX_HE",
      histClosedFactId: "GBX_HCLOSED", histOpenFactId: "GBX_HOPEN", edgeEntityId: "GBX_EDGE",
      edgeLinkedEntityId: "GBX_EDGE_L", staleLeadEntityId: "GBX_LEAD", staleLeadFactId: "GBX_LEAD_FACT",
    },
    dealTransitionAt: new Date("2026-05-01T00:00:00Z"),
    beforeTransition: new Date("2026-04-15T00:00:00Z"),
  } as unknown as FixtureBrain;
}

// Seed a workspace that connects Gmail (so connected.length > 0) with one OFF-TOPIC chunk, and
// NEITHER Slack NOR Notion. Returns the workspace id.
async function seedGmailOnlyWorkspace(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "QURs1cProof Gmail-only" } });
  const ct =
    (await prisma.connectorType.findFirst({ where: { key: "gmail" } })) ??
    (await prisma.connectorType.create({
      data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
    }));
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  await prisma.providerConnection.create({
    data: { workspaceId: ws.id, provider: "GMAIL", status: "READY" },
  });

  const externalId = "qurs1c-gmail-offtopic";
  const episode = await prisma.episode.create({
    data: {
      workspaceId: ws.id,
      connectionId: conn.id,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt: NOW,
      breadcrumb: { provider: "GMAIL", externalId, permalink: `https://mail.google.com/mail/u/0/#inbox/${externalId}` },
      coverageState: "RECENT_WINDOW",
    },
  });
  const rawText = "Office plant watering rota\n\nReminder to water the office ferns on Tuesdays and Fridays.";
  const chunk = await prisma.chunk.create({
    data: {
      workspaceId: ws.id,
      episodeId: episode.id,
      rawText,
      derivedText: rawText,
      breadcrumb: { provider: "GMAIL", externalId, permalink: `https://mail.google.com/mail/u/0/#inbox/${externalId}` },
      tokenCount: rawText.split(/\s+/).length,
    },
  });
  const embedded = await embed({ workspaceId: ws.id, texts: [rawText], model: "OLLAMA_EMBED" });
  if (!embedded.ok) throw new Error(`embed failed: ${JSON.stringify(embedded.error)}`);
  const literal = `[${embedded.data.vectors[0]!.join(",")}]`;
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Embedding" ("id","workspaceId","chunkId","vector","model","embeddingSource","createdAt") VALUES ($1,$2,$3,$4::vector,$5,'raw',now())`,
    `emb_${chunk.id}`,
    ws.id,
    chunk.id,
    literal,
    embedded.data.model,
  );
  return ws.id;
}

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`\n[${ok ? "PASS" : "FAIL"}] ${name}\n  ${detail.replace(/\n/g, "\n  ")}`);
  ok ? pass++ : fail++;
}

async function main(): Promise<void> {
  registerQueryToolBodies();
  console.log("\n==== QUR STAGE 1c LIVE PROOF (golden capability-gap rows over the real loop) ====");

  // Derive the FROZEN capability-gap rows straight from the committed corpus (no drift).
  const goldenCapRows = buildGoldenSet(syntheticFixture()).filter(
    (r) => r.expectedDecline === "capability-gap",
  );
  check(
    "corpus: buildGoldenSet yields >= 4 capability-gap rows (Slack + Notion)",
    goldenCapRows.length >= 4 &&
      goldenCapRows.some((r) => /slack/i.test(r.phrasing)) &&
      goldenCapRows.some((r) => /notion/i.test(r.phrasing)),
    `count=${goldenCapRows.length} phrasings=${JSON.stringify(goldenCapRows.map((r) => r.phrasing))}`,
  );

  const ws = await seedGmailOnlyWorkspace();
  try {
    // Independent cross-check: the workspace has connected sources but no Slack/Notion.
    const connectedCount = await prisma.connection.count({ where: { workspaceId: ws, status: "READY" } });
    const slackCount = await prisma.connection.count({
      where: { workspaceId: ws, connectorType: { key: "slack" } },
    });
    const notionCount = await prisma.connection.count({
      where: { workspaceId: ws, connectorType: { key: "notion" } },
    });
    check(
      "cross-check: workspace has > 0 connected sources but ZERO Slack/Notion connections",
      connectedCount > 0 && slackCount === 0 && notionCount === 0,
      `connected=${connectedCount} slack=${slackCount} notion=${notionCount}`,
    );

    // Each frozen golden capability-gap phrasing, through the REAL default (loop) router + Ollama.
    for (const row of goldenCapRows) {
      const res = await routeAndAnswer(ctxFor(ws), row.phrasing, {});
      if (!res.ok) throw new Error(`routeAndAnswer failed for ${row.id}: ${JSON.stringify(res.error)}`);
      const reason = (res.data as { reason?: string }).reason;
      const answer = res.data.answer;
      check(
        `${row.id}: "${row.phrasing}" -> capability-gap (declined + honest connect copy)`,
        res.data.declined === true &&
          reason === "capability-gap" &&
          answer.includes("/connections") &&
          !/could not find an answer to that in your connected data/i.test(answer),
        `declined=${res.data.declined} reason=${reason}\n  answer: ${answer}`,
      );
    }
  } finally {
    try {
      await prisma.embedding.deleteMany({ where: { workspaceId: ws } });
      await prisma.chunk.deleteMany({ where: { workspaceId: ws } });
      await prisma.episode.deleteMany({ where: { workspaceId: ws } });
      await prisma.connection.deleteMany({ where: { workspaceId: ws } });
      await prisma.providerConnection.deleteMany({ where: { workspaceId: ws } });
      await prisma.workspace.deleteMany({ where: { id: ws } });
    } catch (e) {
      console.error("[cleanup] failed to fully remove throwaway workspace:", e);
    }
    await prisma.$disconnect();
  }

  console.log(`\n==== QUR STAGE 1c LIVE PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

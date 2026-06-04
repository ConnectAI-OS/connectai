// draft-reply: create a PENDING draft_and_send_email proposal that sends a SHORT
// test email TO THE CONNECTED OWNER'S OWN ADDRESS, so approving it via
// POST /proposals/:id/decision drives a REAL Gmail send to self.
//
// WARNING: once approved against a real connected Gmail, this sends a REAL email
// to the owner's OWN inbox (the address resolved from the READY ProviderAccount).
// The recipient is ALWAYS the owner's own mailbox: this dev script does NOT allow
// an arbitrary recipient.
//
// HOW THE REAL SEND HAPPENS: the proposal targets the brain-side `gmail`
// Connection. On approval, resume.ts (F7) redacts the body fail-closed, then the
// act port (real-or-stub-act-port.ts) routes to the LIVE connector act because a
// real (non-placeholder) gmail credential exists -> GmailConnector.act ->
// sendGmailMessage -> a real send -> EXECUTED + a hash-chained ledger row.
//
// RUN (after connect-gmail; with dev:stack running and the seeded owner):
//   1. npx tsx scripts/dev/draft-reply.ts     # prints the proposal id
//   2. Approve it through the API (real emulator-authed POST), e.g. the
//      functional-e2e harness, or:
//        POST /proposals/<id>/decision { "decision": "APPROVE" }
//      with a valid Bearer token for the seeded owner.
//
// If no real Gmail credential is connected, prints "run connect-gmail first".
//
// No em dashes (CLAUDE.md).

import { requireEnv } from "./load-env-local.js";

const WORKSPACE_ID = "wsp_seed_default";
const GMAIL_CONNECTOR_KEY = "gmail";
const DEMO_PLACEHOLDER_REFRESH_TOKEN = "demo-refresh-token-not-real";
const PROPOSAL_ID = "pra_dev_gmail_self_test";
const INSIGHT_ID = "ins_dev_gmail_self_test";

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");

  const { prisma, ProposedActionState } = await import(
    "@connectai/database"
  );
  const { readSecret } = await import("@connectai/vault");

  // Resolve the READY Gmail ProviderAccount + the owner's own address.
  const account = await prisma.providerAccount.findFirst({
    where: {
      workspaceId: WORKSPACE_ID,
      provider: "GMAIL",
      kind: "GMAIL_MAILBOX",
      status: "READY",
    },
    select: {
      id: true,
      externalAccountId: true,
      credentialId: true,
      connection: { select: { credentialId: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!account) {
    console.error(
      "[draft-reply] no READY Gmail account for " +
        WORKSPACE_ID +
        ". Run connect-gmail first:\n  npx tsx scripts/dev/connect-gmail.ts",
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  // Reject the demo placeholder (approving would fail at the real send).
  const credentialId = account.credentialId ?? account.connection?.credentialId;
  if (credentialId) {
    try {
      const parsed = JSON.parse(await readSecret(`cred_${credentialId}`)) as {
        refreshToken?: unknown;
        emailAddress?: unknown;
      };
      if (parsed.refreshToken === DEMO_PLACEHOLDER_REFRESH_TOKEN) {
        console.error(
          "[draft-reply] the connected credential is the DEMO PLACEHOLDER. " +
            "Run connect-gmail first:\n  npx tsx scripts/dev/connect-gmail.ts",
        );
        await prisma.$disconnect();
        process.exit(1);
      }
    } catch {
      // Vault unreadable: let the later real send surface it.
    }
  }

  // The recipient is ALWAYS the owner's own mailbox (send to self). No arbitrary
  // recipient is accepted by this dev script.
  const ownAddress = account.externalAccountId;

  // The proposal targets the brain-side `gmail` Connection (the act port resolves
  // the connector type from it, then a READY provider account).
  const connectorType = await prisma.connectorType.findUnique({
    where: { key: GMAIL_CONNECTOR_KEY },
    select: { id: true },
  });
  if (!connectorType) {
    console.error(
      "[draft-reply] missing connectorType 'gmail'. Run the lean seed:\n" +
        "  npm run db:seed -w @connectai/database",
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  // Run WITHOUT the ALS workspace context (like the demo seed): these are
  // seed-style writes that carry explicit workspaceId, and unscoped upsert
  // `where: { id }` selectors would otherwise trip the F1 tenancy backstop.
  await (async () => {
    // Resolve-or-create the brain gmail Connection (shared with ingest-gmail).
    const existingConn = await prisma.connection.findFirst({
      where: { workspaceId: WORKSPACE_ID, connectorTypeId: connectorType.id },
      select: { id: true },
    });
    const brainConnectionId =
      existingConn?.id ??
      (
        await prisma.connection.create({
          data: {
            workspaceId: WORKSPACE_ID,
            connectorTypeId: connectorType.id,
            status: "READY",
            config: {},
          },
          select: { id: true },
        })
      ).id;

    // A paired Insight (ProposedAction.insightId is unique + required).
    await prisma.insight.upsert({
      where: { id: INSIGHT_ID },
      update: {},
      create: {
        id: INSIGHT_ID,
        workspaceId: WORKSPACE_ID,
        observation: "A live Gmail self-test send verifies the real act path.",
        rationale: "Sending to the owner's own inbox proves end-to-end live send.",
        confidence: 0.99,
        insightType: "DEV_SELF_TEST",
      },
    });

    // Idempotent: reset to PENDING on re-run so the approve e2e is repeatable.
    const proposal = await prisma.proposedAction.upsert({
      where: { id: PROPOSAL_ID },
      update: {
        state: ProposedActionState.PENDING,
        approvedByUserId: null,
        decidedAt: null,
        executedAt: null,
        actionLedgerEntryId: null,
        draftPayload: {
          to: [ownAddress],
          subject: "ConnectAI live self-test",
          body:
            "This is a ConnectAI gmail-live self-test send. " +
            "If you received this, the real approve -> send path works.",
        },
      },
      create: {
        id: PROPOSAL_ID,
        insightId: INSIGHT_ID,
        workspaceId: WORKSPACE_ID,
        connectionId: brainConnectionId,
        actionType: "draft_and_send_email",
        state: ProposedActionState.PENDING,
        draftPayload: {
          to: [ownAddress],
          subject: "ConnectAI live self-test",
          body:
            "This is a ConnectAI gmail-live self-test send. " +
            "If you received this, the real approve -> send path works.",
        },
      },
      select: { id: true },
    });

    console.log("[draft-reply] OK. PENDING proposal created:");
    console.log(
      JSON.stringify(
        {
          proposalId: proposal.id,
          recipient: ownAddress + " (owner's own mailbox)",
          connectionId: brainConnectionId,
        },
        null,
        2,
      ),
    );
    console.log("");
    console.log(
      "[draft-reply] Approve it via POST /proposals/" +
        proposal.id +
        "/decision { decision: APPROVE } (real emulator-authed). " +
        "This sends a REAL email to your own inbox.",
    );
  })();

  await prisma.$disconnect();
}

main().catch((e: unknown) => {
  console.error(
    "[draft-reply] threw:",
    e instanceof Error ? e.stack ?? e.message : e,
  );
  process.exit(1);
});

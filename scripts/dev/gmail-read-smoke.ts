// gmail-read-smoke: prove a LIVE Gmail read against the connected mailbox.
//
// Reuses the LIFTED live factory buildServerConnectors (connectors/
// server-connectors.ts) to assemble the real GmailConnector for the seeded
// workspace's READY GMAIL ProviderAccount: it reads the refresh token from the
// vault, refreshes a real Google access token, and wires the live Gmail
// search/thread transports. Then it calls GmailConnector.read({kind:
// 'email.thread'}) and prints the DERIVED summaries + breadcrumbs only.
//
// PRIVACY: read() is synthesize-and-discard (gmail-connector.ts). The LakeRecord
// carries ONLY derived text + a {provider, externalId, permalink} breadcrumb +
// an opaque participantsHash. NO raw bodies, subjects, snippets, or addresses
// are printed (none are available to print: they never cross the read boundary).
//
// NOTE on the search window: the lifted GmailConnector search uses a fixed
// "mailbox mentions me" Gmail query (search.ts buildGmailConversationSearchQuery)
// and does not yet thread a caller `filter` (e.g. newer_than:30d) through. So
// this smoke reads the account's recent threads matching that mailbox query. The
// optional FILTER env is printed for visibility but is advisory until the
// connector plumbs ReadQuery.filter into the search.
//
// RUN (after connect-gmail):
//   npx tsx scripts/dev/gmail-read-smoke.ts
//
// If no real Gmail credential is connected, prints "run connect-gmail first"
// and exits non-zero.
//
// No em dashes (CLAUDE.md).

import { requireEnv } from "./load-env-local.js";
import { buildServerConnectors } from "@connectai/connections";

const WORKSPACE_ID = "wsp_seed_default";
const DEMO_PLACEHOLDER_REFRESH_TOKEN = "demo-refresh-token-not-real";

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");

  const { prisma } = await import("@connectai/database");
  const { readSecret } = await import("@connectai/vault");

  // Resolve the workspace's READY GMAIL ProviderAccount.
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
      "[gmail-read-smoke] no READY Gmail account for " +
        WORKSPACE_ID +
        ". Run connect-gmail first:\n  npx tsx scripts/dev/connect-gmail.ts",
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  // Guard against the demo placeholder credential (a real read would fail at the
  // Google token refresh). Surface the connect-gmail guidance instead.
  const credentialId = account.credentialId ?? account.connection?.credentialId;
  if (credentialId) {
    try {
      const parsed = JSON.parse(await readSecret(`cred_${credentialId}`)) as {
        refreshToken?: unknown;
      };
      if (parsed.refreshToken === DEMO_PLACEHOLDER_REFRESH_TOKEN) {
        console.error(
          "[gmail-read-smoke] the connected credential is the DEMO PLACEHOLDER " +
            "(not a real Google refresh token). Run connect-gmail first:\n" +
            "  npx tsx scripts/dev/connect-gmail.ts",
        );
        await prisma.$disconnect();
        process.exit(1);
      }
    } catch {
      // Vault unreadable: let buildServerConnectors surface the structured error.
    }
  }

  const filter = process.env["GMAIL_SEARCH_FILTER"] ?? "newer_than:30d";
  console.log(`[gmail-read-smoke] mailbox: ${account.externalAccountId}`);
  console.log(`[gmail-read-smoke] advisory filter (not yet plumbed): ${filter}`);

  // LIFTED: assemble the live connectors (real token refresh + live transports).
  const built = await buildServerConnectors({
    workspaceId: WORKSPACE_ID,
    providerAccountId: account.id,
  });
  if (!built.ok) {
    console.error(
      `[gmail-read-smoke] could not build live connectors: ${built.error.code}: ${built.error.message}`,
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  const read = await built.data.gmail.read({
    kind: "email.thread",
    workspaceId: WORKSPACE_ID,
    providerAccountId: account.id,
    filter,
  });
  if (!read.ok) {
    console.error(
      `[gmail-read-smoke] read failed: ${read.error.code}: ${read.error.message}`,
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log(`[gmail-read-smoke] OK. ${read.data.records.length} thread(s) read.`);
  for (const record of read.data.records) {
    console.log("---");
    console.log(`  derived   : ${record.derived}`);
    console.log(`  occurredAt: ${record.occurredAt?.toISOString() ?? "null"}`);
    console.log(
      `  breadcrumb: ${record.breadcrumb.provider} ${record.breadcrumb.externalId}`,
    );
    if (record.breadcrumb.permalink) {
      console.log(`  permalink : ${record.breadcrumb.permalink}`);
    }
    if (record.participantsHash) {
      console.log(`  participantsHash: ${record.participantsHash}`);
    }
  }

  await prisma.$disconnect();
}

main().catch((e: unknown) => {
  console.error(
    "[gmail-read-smoke] threw:",
    e instanceof Error ? e.stack ?? e.message : e,
  );
  process.exit(1);
});

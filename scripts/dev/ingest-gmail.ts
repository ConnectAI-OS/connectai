// ingest-gmail: read REAL Gmail threads -> derive facts -> write BrainFacts.
//
// The read->brain pipeline for a connected mailbox. It:
//   1. resolves the seeded workspace's READY GMAIL ProviderAccount,
//   2. ensures a brain-side `gmail` Connection exists (Episodes FK to it),
//   3. assembles the live GmailConnector via the LIFTED buildServerConnectors,
//   4. runs ingestGmailRecords (apps/api ingest service): for each derived
//      thread summary it calls dispatchLLMCall (Ollama) to extract 0..3 atomic
//      facts, then writes each as a BrainFact (APPROVED, bi-temporal, with the
//      thread breadcrumb) + a per-thread Episode, idempotent-ish on a stable
//      factKey.
// After this, /query answers over the REAL email.
//
// PRIVACY: only the connector's DERIVED summary feeds the extractor; raw bodies
// never reach this script (synthesize-and-discard at the read boundary). Facts
// are derived statements with breadcrumbs (.claude/rules/database.md sec 2/3).
//
// All BrainFact / Episode writes run inside runWithWorkspace so the F1 tenancy
// backstop sees the workspace context and the workspaceId-scoped writes pass.
//
// RUN (after connect-gmail; needs Ollama up, COBRAIN_INFERENCE_PROVIDER=ollama):
//   npx tsx scripts/dev/ingest-gmail.ts
//
// If no real Gmail credential is connected, prints "run connect-gmail first".
//
// No em dashes (CLAUDE.md).

import { requireEnv } from "./load-env-local.js";
import { buildServerConnectors } from "@cobrain/connections";
import { dispatchLLMCall } from "@cobrain/inference";
import {
  ingestGmailRecords,
  type FactToPersist,
  type EpisodeToPersist,
} from "../../apps/api/src/application/services/ingest/ingest-gmail.js";
import { makeOllamaGmailSynthesize } from "../../apps/api/src/application/services/ingest/gmail-synthesize.js";

const WORKSPACE_ID = "wsp_seed_default";
const GMAIL_CONNECTOR_KEY = "gmail";
const DEMO_PLACEHOLDER_REFRESH_TOKEN = "demo-refresh-token-not-real";
// Bi-temporal valid-from floor for ingested facts (now).
const VALID_FROM = new Date();
// Cap the demo run to the newest N threads so a per-thread local-model synthesize
// completes in a few minutes. Override with GMAIL_INGEST_LIMIT (0 / unset = use
// the default cap; a negative value means no cap).
function resolveThreadLimit(): number | undefined {
  const raw = process.env["GMAIL_INGEST_LIMIT"];
  if (raw === undefined || raw.trim() === "") return 20;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 20;
  if (n <= 0) return undefined; // explicit 0 / negative => no cap
  return Math.floor(n);
}

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");

  const { prisma, runWithWorkspace, BrainFactKind, BrainStatus, EpisodeKind } =
    await import("@cobrain/database");
  const { readSecret } = await import("@cobrain/vault");

  // Resolve the READY Gmail ProviderAccount.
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
      "[ingest-gmail] no READY Gmail account for " +
        WORKSPACE_ID +
        ". Run connect-gmail first:\n  npx tsx scripts/dev/connect-gmail.ts",
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  // Reject the demo placeholder credential (a real read would fail at refresh).
  const credentialId = account.credentialId ?? account.connection?.credentialId;
  if (credentialId) {
    try {
      const parsed = JSON.parse(await readSecret(`cred_${credentialId}`)) as {
        refreshToken?: unknown;
      };
      if (parsed.refreshToken === DEMO_PLACEHOLDER_REFRESH_TOKEN) {
        console.error(
          "[ingest-gmail] the connected credential is the DEMO PLACEHOLDER. " +
            "Run connect-gmail first:\n  npx tsx scripts/dev/connect-gmail.ts",
        );
        await prisma.$disconnect();
        process.exit(1);
      }
    } catch {
      // Vault unreadable: let buildServerConnectors surface it.
    }
  }

  // Ensure the brain-side `gmail` Connection exists (Episodes FK to a Connection).
  const connectorType = await prisma.connectorType.findUnique({
    where: { key: GMAIL_CONNECTOR_KEY },
    select: { id: true },
  });
  if (!connectorType) {
    console.error(
      "[ingest-gmail] missing connectorType 'gmail'. Run the lean seed first:\n" +
        "  npm run db:seed -w @cobrain/database",
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  // Resolve-or-create the brain Connection for gmail in this workspace. Scoped
  // to the workspace so the tenancy backstop passes under runWithWorkspace.
  const brainConnectionId = await runWithWorkspace(WORKSPACE_ID, async () => {
    const existing = await prisma.connection.findFirst({
      where: { workspaceId: WORKSPACE_ID, connectorTypeId: connectorType.id },
      select: { id: true },
    });
    if (existing) return existing.id;
    const created = await prisma.connection.create({
      data: {
        workspaceId: WORKSPACE_ID,
        connectorTypeId: connectorType.id,
        status: "READY",
        config: {},
      },
      select: { id: true },
    });
    return created.id;
  });

  console.log(`[ingest-gmail] mailbox: ${account.externalAccountId}`);

  // The Ollama-backed raw->derived synthesizer. It sends each thread's RAW bodies
  // to the LOCAL model (synthesize-and-discard) and returns ONLY a derived,
  // email-stripped summary. The connector then drops the raw bodies; only the
  // derived summary reaches the LakeRecord (and feeds the fact extractor).
  const gmailSynthesize = makeOllamaGmailSynthesize({
    workspaceId: WORKSPACE_ID,
    dispatch: (input) =>
      dispatchLLMCall({
        workspaceId: input.workspaceId,
        system: input.system,
        messages: input.messages,
        kind: input.kind,
        maxTokens: input.maxTokens,
      }),
    onWarn: (m) => console.warn(`[ingest-gmail] WARN synthesize ${m}`),
  });

  const threadLimit = resolveThreadLimit();
  if (threadLimit !== undefined) {
    console.log(`[ingest-gmail] capping to the newest ${threadLimit} thread(s).`);
  }

  // LIFTED: assemble the live connector (real token refresh + live transports),
  // with the REAL synthesizer injected so read() returns derived CONTENT.
  const built = await buildServerConnectors({
    workspaceId: WORKSPACE_ID,
    providerAccountId: account.id,
    gmailSynthesize,
    ...(threadLimit !== undefined ? { gmailThreadLimit: threadLimit } : {}),
  });
  if (!built.ok) {
    console.error(
      `[ingest-gmail] could not build live connectors: ${built.error.code}: ${built.error.message}`,
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  // Persist sinks, workspace-scoped. Episode upsert is keyed on the natural
  // (workspaceId, provider, externalId) so a re-run does not duplicate threads.
  const persistEpisode = (episode: EpisodeToPersist): Promise<void> =>
    runWithWorkspace(WORKSPACE_ID, async () => {
      const existing = await prisma.episode.findFirst({
        where: {
          workspaceId: WORKSPACE_ID,
          provider: episode.provider,
          externalId: episode.externalId,
        },
        select: { id: true },
      });
      if (existing) return;
      await prisma.episode.create({
        data: {
          workspaceId: WORKSPACE_ID,
          connectionId: brainConnectionId,
          provider: episode.provider,
          externalId: episode.externalId,
          kind: EpisodeKind.EMAIL_THREAD,
          occurredAt: episode.occurredAt ?? new Date(),
          breadcrumb: episode.breadcrumb,
          ...(episode.participantsHash
            ? { participantsHash: { hash: episode.participantsHash } }
            : {}),
          synthesizedAt: new Date(),
        },
      });
    });

  const persistFact = (
    fact: FactToPersist,
  ): Promise<{ written: boolean }> =>
    runWithWorkspace(WORKSPACE_ID, async () => {
      // Idempotent-ish: skip if a fact with this (workspace, factKey) already exists.
      const existing = await prisma.brainFact.findFirst({
        where: { workspaceId: WORKSPACE_ID, factKey: fact.factKey },
        select: { id: true },
      });
      if (existing) return { written: false };
      await prisma.brainFact.create({
        data: {
          workspaceId: WORKSPACE_ID,
          factKey: fact.factKey,
          kind: BrainFactKind[fact.kind],
          statement: fact.statement,
          confidence: fact.confidence,
          validFrom: VALID_FROM,
          validTo: null,
          status: BrainStatus.APPROVED,
          breadcrumb: fact.breadcrumb,
        },
      });
      return { written: true };
    });

  const result = await ingestGmailRecords({
    workspaceId: WORKSPACE_ID,
    read: () =>
      built.data.gmail.read({
        kind: "email.thread",
        workspaceId: WORKSPACE_ID,
        providerAccountId: account.id,
      }),
    dispatch: (input) =>
      dispatchLLMCall({
        workspaceId: input.workspaceId,
        system: input.system,
        messages: input.messages,
        kind: input.kind,
        maxTokens: input.maxTokens,
      }),
    persistEpisode,
    persistFact,
    onWarn: (m) => console.warn(`[ingest-gmail] WARN ${m}`),
  });

  await prisma.$disconnect();

  if (!result.ok) {
    console.error(
      `[ingest-gmail] ingest failed: ${result.error.code}: ${result.error.message}`,
    );
    process.exit(1);
  }

  console.log("[ingest-gmail] OK.");
  console.log(JSON.stringify(result.data, null, 2));
  console.log(
    "[ingest-gmail] Next: run dev:stack and ask /query about your email.",
  );
}

main().catch((e: unknown) => {
  console.error(
    "[ingest-gmail] threw:",
    e instanceof Error ? e.stack ?? e.message : e,
  );
  process.exit(1);
});

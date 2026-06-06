// ingest-gmail: run ONE sync phase for the connected mailbox through the M3 orchestrator.
//
// M3 re-points this dev CLI at syncConnectionCore (the SAME orchestration the pg-boss scheduler
// uses), so the dev path and the scheduled path exercise one code path. It:
//   1. resolves the seeded workspace's READY GMAIL ProviderAccount + ensures a brain Connection,
//   2. builds the live windowed effects (the connector with the Ollama synthesizer + M1 sinks +
//      the cursor/coverage repo),
//   3. runs ONE phase (default COLD_START_RECENT; override with --phase INCREMENTAL|RECONCILE), which
//      drives M1's per-episode derive over a WINDOWED read, then advances the cursor + stamps
//      freshness/coverage.
// After a COLD_START_RECENT run, /query answers over the recent window (the AC-1 minutes-to-answer
// gate); the scheduled backfill (sync.backfill) expands coverage behind it.
//
// PRIVACY: only the connector's DERIVED summary feeds the derive; raw bodies are synthesize-and-
// discarded at the read boundary (.claude/rules/database.md sec 2/3). Every write runs inside
// runWithWorkspace.
//
// RUN (after connect-gmail; needs Ollama up, COBRAIN_INFERENCE_PROVIDER=ollama):
//   npx tsx scripts/dev/ingest-gmail.ts --phase COLD_START_RECENT
//
// If no real Gmail credential is connected, prints "run connect-gmail first".
//
// No em dashes (CLAUDE.md).

import { requireEnv } from "./load-env-local.js";
import {
  syncConnectionCore,
  type SyncConnectionEffects,
} from "../../apps/loop-svc/src/sync/sync-connection.js";
import {
  buildSyncStateRepo,
  liveDispatch,
  liveEmbed,
  liveEmbedRawIfEnabled,
  buildLiveSyncEffects,
} from "../../apps/loop-svc/src/sync/live.js";
import type { SyncPhase } from "../../apps/loop-svc/src/sync/phases.js";

const WORKSPACE_ID = "wsp_seed_default";
const GMAIL_CONNECTOR_KEY = "gmail";
const DEMO_PLACEHOLDER_REFRESH_TOKEN = "demo-refresh-token-not-real";

function resolvePhase(): SyncPhase {
  const idx = process.argv.indexOf("--phase");
  const raw = idx >= 0 ? process.argv[idx + 1] : undefined;
  const phase = (raw ?? "COLD_START_RECENT").toUpperCase();
  if (
    phase === "COLD_START_RECENT" ||
    phase === "INCREMENTAL" ||
    phase === "RECONCILE" ||
    phase === "BACKFILL"
  ) {
    return phase;
  }
  console.error(`[ingest-gmail] invalid --phase '${raw}'. Use COLD_START_RECENT|INCREMENTAL|RECONCILE|BACKFILL.`);
  process.exit(1);
}

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");
  const phase = resolvePhase();

  const { prisma, runWithWorkspace } = await import("@connectai/database");
  const { readSecret } = await import("@connectai/vault");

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
      // Vault unreadable: let buildLiveSyncEffects surface it.
    }
  }

  const connectorType = await prisma.connectorType.findUnique({
    where: { key: GMAIL_CONNECTOR_KEY },
    select: { id: true },
  });
  if (!connectorType) {
    console.error(
      "[ingest-gmail] missing connectorType 'gmail'. Run the lean seed first:\n" +
        "  npm run db:seed -w @connectai/database",
    );
    await prisma.$disconnect();
    process.exit(1);
  }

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

  console.log(`[ingest-gmail] mailbox: ${account.externalAccountId}; phase: ${phase}`);

  const built = await buildLiveSyncEffects({
    prisma,
    workspaceId: WORKSPACE_ID,
    connectionId: brainConnectionId,
  });
  if (!built.ok) {
    console.error(
      `[ingest-gmail] could not build live effects: ${built.error.code}: ${built.error.message}`,
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  // GOVERNED-RAW: include the raw embedder so ingest writes durable Chunk.rawText (default-on flag).
  const embedRaw = liveEmbedRawIfEnabled();
  const effects: SyncConnectionEffects = {
    read: built.data.read,
    dispatch: liveDispatch,
    embed: liveEmbed,
    ...(embedRaw ? { embedRaw } : {}),
    sinks: built.data.sinks,
    repo: buildSyncStateRepo(prisma),
    onWarn: (m) => console.warn(`[ingest-gmail] WARN ${m}`),
  };
  console.log(`[ingest-gmail] governed-raw embedder ${embedRaw ? "ENABLED" : "disabled"}`);

  const started = Date.now();
  const result = await syncConnectionCore(
    { workspaceId: WORKSPACE_ID, connectionId: brainConnectionId, phase },
    effects,
  );

  await prisma.$disconnect();

  if (!result.ok) {
    console.error(
      `[ingest-gmail] ${phase} failed: ${result.error.code}: ${result.error.message}`,
    );
    process.exit(1);
  }

  console.log(`[ingest-gmail] OK in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
  console.log(JSON.stringify(result.data, null, 2));
  console.log("[ingest-gmail] Next: run dev:stack and ask /query about your email.");
}

main().catch((e: unknown) => {
  console.error(
    "[ingest-gmail] threw:",
    e instanceof Error ? (e.stack ?? e.message) : e,
  );
  process.exit(1);
});

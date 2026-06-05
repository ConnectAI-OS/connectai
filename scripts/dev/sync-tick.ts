// sync-tick: fire ONE sync pass without waiting for the pg-boss cron cadence, so the two-tick
// incremental proof is runnable by hand.
//
// Modes:
//   npx tsx scripts/dev/sync-tick.ts                 -> run the due-connection scan + INCREMENTAL
//                                                       sync each due connection (the scheduled tick).
//   npx tsx scripts/dev/sync-tick.ts --connection ID -> INCREMENTAL sync exactly that connection.
//   npx tsx scripts/dev/sync-tick.ts --phase RECONCILE [--connection ID]
//
// Run it twice after a cold-start: the second run ingests ZERO new episodes (the windowed read
// returns only the post-cursor delta, which is empty) when no new mail arrived, proving the
// historyId cursor makes the re-sync incremental, not re-ingest-everything.
//
// No em dashes (CLAUDE.md).

import { requireEnv } from "./load-env-local.js";
import { runSyncTick } from "../../apps/loop-svc/src/sync/tick.js";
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

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function syncOne(
  prisma: import("@connectai/database").PrismaClient,
  workspaceId: string,
  connectionId: string,
  phase: SyncPhase,
): Promise<void> {
  const built = await buildLiveSyncEffects({ prisma, workspaceId, connectionId });
  if (!built.ok) {
    console.error(`[sync-tick] effects ${connectionId}: ${built.error.code}: ${built.error.message}`);
    return;
  }
  const embedRaw = liveEmbedRawIfEnabled();
  const effects: SyncConnectionEffects = {
    read: built.data.read,
    dispatch: liveDispatch,
    embed: liveEmbed,
    ...(embedRaw ? { embedRaw } : {}),
    sinks: built.data.sinks,
    repo: buildSyncStateRepo(prisma),
    onWarn: (m) => console.warn(`[sync-tick] WARN ${m}`),
  };
  const result = await syncConnectionCore({ workspaceId, connectionId, phase }, effects);
  if (!result.ok) {
    console.error(`[sync-tick] ${phase} ${connectionId}: ${result.error.code}: ${result.error.message}`);
    return;
  }
  console.log(
    `[sync-tick] ${phase} ${connectionId}: +${result.data.ingest.episodesWritten} episode(s), ` +
      `cursorReset=${result.data.cursorReset}, cursor=${JSON.stringify(result.data.cursor)}`,
  );
}

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");
  const { prisma } = await import("@connectai/database");

  const phase = ((arg("--phase") ?? "INCREMENTAL").toUpperCase() as SyncPhase) ?? "INCREMENTAL";
  const connectionId = arg("--connection");

  if (connectionId) {
    const connection = await prisma.connection.findFirst({
      where: { id: connectionId },
      select: { workspaceId: true },
    });
    if (!connection) {
      console.error(`[sync-tick] connection ${connectionId} not found`);
      await prisma.$disconnect();
      process.exit(1);
    }
    await syncOne(prisma, connection.workspaceId, connectionId, phase);
    await prisma.$disconnect();
    return;
  }

  const tick = await runSyncTick({ prisma });
  if (!tick.ranTick) {
    console.log("[sync-tick] tick skipped (advisory lock held by another process)");
    await prisma.$disconnect();
    return;
  }
  console.log(`[sync-tick] due connections: ${tick.due.length}`);
  for (const due of tick.due) {
    await syncOne(prisma, due.workspaceId, due.connectionId, phase);
  }
  await prisma.$disconnect();
}

main().catch((e: unknown) => {
  console.error("[sync-tick] threw:", e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});

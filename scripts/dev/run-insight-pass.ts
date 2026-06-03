// run-insight-pass: fire ONE read-only insight pass without waiting for the pg-boss cron cadence, so
// the M4 proactivity proof is runnable by hand (parity with sync-tick.ts / ingest-gmail.ts).
//
// Modes:
//   npx tsx scripts/dev/run-insight-pass.ts                  -> run the pass for EVERY workspace that
//                                                               has a direction-carrying EMAIL_THREAD.
//   npx tsx scripts/dev/run-insight-pass.ts --workspace ID   -> run the pass for exactly that workspace.
//
// It prints, per workspace, the created / skipped counts + the created insight ids. Re-run it: the
// second run prints created=0 (the dedupe key collides on the unchanged condition). No ProposedAction
// is ever created (M4 is read-only).
//
// No em dashes (CLAUDE.md).

import { requireEnv } from "./load-env-local.js";
import { runInsightPass } from "../../apps/api/src/application/insights/run-insight-pass.js";
import { dueInsightWorkspaces } from "../../apps/loop-svc/src/insight-pass.js";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function runOne(
  prisma: import("@connectai/database").PrismaClient,
  workspaceId: string,
): Promise<void> {
  const result = await runInsightPass({ workspaceId, deps: { prisma } });
  const ids = await prisma.insight.findMany({
    where: { workspaceId, dedupeKey: { not: null } },
    select: { id: true, insightType: true },
  });
  console.log(
    `[run-insight-pass] ${workspaceId}: created ${result.insightsCreated}, ` +
      `skipped-duplicate ${result.insightsSkippedDuplicate} ` +
      `(${Object.entries(result.byType).map(([t, n]) => `${t}=${n}`).join(", ") || "none"}); ` +
      `total insight cards: ${ids.length} [${ids.map((i) => `${i.insightType}:${i.id}`).join(", ")}]`,
  );
}

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");
  const { prisma } = await import("@connectai/database");

  const workspaceId = arg("--workspace");
  const workspaces = workspaceId ? [workspaceId] : await dueInsightWorkspaces(prisma);
  console.log(`[run-insight-pass] workspaces: ${workspaces.length}`);
  for (const ws of workspaces) {
    await runOne(prisma, ws);
  }
  await prisma.$disconnect();
}

main().catch((e: unknown) => {
  console.error("[run-insight-pass] threw:", e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});

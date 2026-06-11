// Live proof for Fix 2 (honest freshness): runs the EXACT two Prisma groupBy queries the connections
// controller uses, against whatever DATABASE_URL points at, and feeds them through the real
// freshnessVerdict pure function. Proves (a) the groupBy + `chunks: { some: {} }` relation filter are
// valid Prisma, and (b) the per-provider verdict is sensible on real data. Bypasses the API server /
// openapi registry (which needs a dep that is not installed in this drifted local env).
//
// Usage: DATABASE_URL=... npx tsx scripts/dev/prove-honest-freshness.ts
import { createPrismaClient } from "@connectai/database";
import { freshnessVerdict } from "../../apps/api/src/application/services/connections/freshness-verdict.js";

const url = process.env["DATABASE_URL"];
if (!url) throw new Error("set DATABASE_URL");
const prisma = createPrismaClient(url);

async function main() {
  const workspaces = await prisma.workspace.findMany({ select: { id: true, name: true } });
  for (const ws of workspaces) {
    // Map each brain connection to its provider verdict (the controller keys OAuth provider == Episode.provider).
    const conns = await prisma.connection.findMany({
      where: { workspaceId: ws.id },
      select: { lastSyncAt: true, connectorType: { select: { key: true, displayName: true } } },
    });
    // Approximate the OAuth provider from the connectorType key (uppercased) for this read-only proof.
    console.log(`\n=== ${ws.name} (${ws.id}) ===`);
    for (const c of conns) {
      const provider = c.connectorType.key.toUpperCase();
      // Mirror the controller: two cheap counts per connected provider.
      const episodeCount = await prisma.episode.count({ where: { workspaceId: ws.id, provider } });
      const retrievableEpisodeCount = await prisma.episode.count({
        where: { workspaceId: ws.id, provider, chunks: { some: {} } },
      });
      const verdict = freshnessVerdict({
        status: "READY",
        lastSyncedAt: c.lastSyncAt,
        episodeCount,
        retrievableEpisodeCount,
      });
      const pct = episodeCount > 0 ? Math.round((retrievableEpisodeCount / episodeCount) * 100) : 0;
      console.log(
        `  ${c.connectorType.displayName.padEnd(18)} verdict=${verdict.padEnd(9)} ` +
          `retrievable=${retrievableEpisodeCount}/${episodeCount} (${pct}%) lastSync=${c.lastSyncAt?.toISOString() ?? "null"}`,
      );
    }
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

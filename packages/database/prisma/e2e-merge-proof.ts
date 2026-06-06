// Merge-proof fixture (Phase 2): add a SECOND "Jane Doe" email address and a BULK GitHub
// sender to wsp_seed_default, so "who emails me most" proves (a) a person's two addresses
// merge into ONE row by personKey, and (b) a bulk sender is excluded from the human ranking.
// Idempotent: deletes its own rows (externalId prefix `mrgproof_`) before re-inserting.
// Writes personKey + isBulk directly (mirrors deriveMergeKey) since this is a fixture, not ingest.
// No em dashes (CLAUDE.md).

import { createHash } from "node:crypto";
import { PrismaClient, EpisodeKind, EpisodeParticipantRole, ConnectionStatus } from "../src/generated/prisma/index.js";

const prisma = new PrismaClient();
const WS = "wsp_seed_default";
const PROVIDER = "GMAIL";
const PREFIX = "mrgproof_";
const YEAR = 2026;

function handle(id: string): string {
  return createHash("sha256").update(`mrgproof:${id}`).digest("hex");
}

// id -> { count, label, personKey, isBulk }. Two distinct handles share personKey "name:jane doe"
// (merge). The GitHub sender is bulk (excluded). carla stays separate (handle-keyed email label).
const ROWS = [
  { id: "jane-work", count: 4, label: "Jane Doe", personKey: "name:jane doe", isBulk: false },
  { id: "jane-home", count: 3, label: "Jane Doe", personKey: "name:jane doe", isBulk: false },
  { id: "gh", count: 5, label: "GitHub", personKey: `handle:${handle("gh")}`, isBulk: true },
];

async function main(): Promise<void> {
  const gmailType = await prisma.connectorType.findUnique({ where: { key: "gmail" } });
  if (!gmailType) throw new Error("run the lean seed first (connectorType gmail missing)");
  let connection = await prisma.connection.findFirst({ where: { workspaceId: WS, connectorTypeId: gmailType.id } });
  if (!connection) {
    connection = await prisma.connection.create({
      data: { workspaceId: WS, connectorTypeId: gmailType.id, status: ConnectionStatus.READY, config: { seededBy: "e2e-merge-proof" } },
    });
  }

  // Idempotent cleanup of our prior fixture rows.
  const prior = await prisma.episode.findMany({ where: { workspaceId: WS, externalId: { startsWith: PREFIX } }, select: { id: true } });
  if (prior.length > 0) {
    const ids = prior.map((e) => e.id);
    await prisma.episodeParticipant.deleteMany({ where: { episodeId: { in: ids } } });
    await prisma.episode.deleteMany({ where: { id: { in: ids } } });
  }

  let made = 0;
  for (const row of ROWS) {
    for (let i = 0; i < row.count; i++) {
      const externalId = `${PREFIX}${row.id}_${i}`;
      const occurredAt = new Date(`${YEAR}-0${(i % 4) + 1}-1${(i % 8)}T12:00:00.000Z`);
      await prisma.$transaction(async (tx) => {
        const ep = await tx.episode.create({
          data: {
            workspaceId: WS, connectionId: connection!.id, provider: PROVIDER, externalId,
            kind: EpisodeKind.EMAIL_THREAD, occurredAt,
            breadcrumb: { provider: PROVIDER, externalId, permalink: `https://mail.example/${externalId}` },
            messageCount: 1,
          },
        });
        await tx.episodeParticipant.create({
          data: {
            workspaceId: WS, episodeId: ep.id, participantHandle: handle(row.id),
            role: EpisodeParticipantRole.ORIGINATOR, isOwnerSide: false,
            label: row.label, personKey: row.personKey, isBulk: row.isBulk,
            provider: PROVIDER, occurredAt,
          },
        });
      });
      made++;
    }
  }

  // Cross-check: the merged Jane count (jane-work + jane-home) and that GitHub is bulk.
  const janeMerged = await prisma.episodeParticipant.count({
    where: { workspaceId: WS, personKey: "name:jane doe", isBulk: false },
  });
  const gh = await prisma.episodeParticipant.count({ where: { workspaceId: WS, label: "GitHub", isBulk: true } });
  console.log(JSON.stringify({ made, janeMergedAcrossAllJaneRows: janeMerged, githubBulkRows: gh }, null, 2));
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });

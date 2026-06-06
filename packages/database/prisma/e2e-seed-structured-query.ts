// Deterministic, verifiable seed for the structured_query live e2e (plan Step 3).
// Writes a KNOWN set of GMAIL Episode rows (so a count is exact and LLM-independent)
// plus EpisodeParticipant rows (so "who emails me most" has ranking signal) into the
// lean-seed workspace wsp_seed_default. Idempotent: it deletes its own prior rows
// (externalId prefix `sqe2e_`) before re-inserting, so re-runs are safe.
//
// Privacy (binding, .claude/rules/database.md): NO raw bodies / subjects / names /
// addresses. participantHandle is an OPAQUE sha256 hex digest of a synthetic id (never
// a real address); the breadcrumb carries only { provider, externalId, permalink }.
//
// Expected answers (the independent cross-check the e2e asserts against):
//   - "how many emails did I receive this year"  -> 12  (THIS_YEAR GMAIL episodes)
//   - prior-year GMAIL episodes                   ->  5  (proves the Jan 1 filter narrows)
//   - "who emails me most" (ORIGINATOR, not owner-side), by opaque handle:
//        handle A -> 6, handle B -> 4, handle C -> 2   (top = A with 6)
//
// No em dashes (CLAUDE.md).

import { createHash } from "node:crypto";
import {
  PrismaClient,
  EpisodeKind,
  EpisodeParticipantRole,
  ConnectionStatus,
} from "../src/generated/prisma/index.js";

const prisma = new PrismaClient();

const WORKSPACE_ID = "wsp_seed_default";
const PROVIDER = "GMAIL";
const EXT_PREFIX = "sqe2e_"; // marks our rows for idempotent cleanup
const THIS_YEAR = 2026; // today is 2026-06-04 (see currentDate)
const PRIOR_YEAR = 2025;
const THIS_YEAR_COUNT = 12;
const PRIOR_YEAR_COUNT = 5;

// Opaque, stable participant handle (sha256 hex of a synthetic id). NEVER a real address.
function handle(syntheticId: string): string {
  return createHash("sha256").update(`sqe2e:${syntheticId}`).digest("hex");
}

// Normalize a name label the SAME way privacy.deriveMergeKey/normalizeName does: trim, collapse
// internal whitespace, lowercase, strip surrounding punctuation. Kept byte-identical to
// connections/privacy.ts normalizeName so a seeded "name:" key matches a freshly-ingested one.
function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^[\s"'`.,;]+/, "")
    .replace(/[\s"'`.,;]+$/, "")
    .trim();
}

// Compute the DENORMALIZED { personKey, isBulk } for an ORIGINATOR the SAME way deriveMergeKey does
// from a label (so the e2e demo merges person rows WITHOUT a backfill). A name label ("Jane Doe")
// -> "name:<normalized>"; an email label ("carla@vendor.example") -> "handle:<originatorHandle>".
// None of the seeded senders are bulk/no-reply, so isBulk is always false here.
function originatorMergeKey(
  label: string | null,
  originatorHandle: string,
): { personKey: string; isBulk: boolean } {
  const l = (label ?? "").trim();
  const isEmailLabel = /^[^\s@]+@[^\s@]+$/.test(l.toLowerCase());
  if (l.length > 0 && !isEmailLabel) {
    return { personKey: `name:${normalizeName(l)}`, isBulk: false };
  }
  return { personKey: `handle:${originatorHandle}`, isBulk: false };
}

// ORIGINATOR distribution across THIS_YEAR episodes: A on 6, B on 4, C on 2 (top = A).
// label is the display-label carve-out (database.md section 2): a name, a bare email (C, to
// prove the email-as-label fallback), or null (to prove the short-handle fallback path).
const ORIGINATORS: { id: string; count: number; label: string | null }[] = [
  { id: "person-a", count: 6, label: "Jane Doe" },
  { id: "person-b", count: 4, label: "Bob Smith" },
  { id: "person-c", count: 2, label: "carla@vendor.example" },
];

async function main(): Promise<void> {
  // 1. The GMAIL connectorType must exist (lean seed creates it). Resolve its id.
  const gmailType = await prisma.connectorType.findUnique({ where: { key: "gmail" } });
  if (!gmailType) {
    throw new Error(
      "connectorType 'gmail' missing: run the lean seed (npm run db:seed) before this e2e seed.",
    );
  }

  // 2. Ensure a READY Connection for this workspace+connectorType (episodes need a connectionId FK).
  //    Idempotent: reuse an existing one, else create. config is a non-sensitive metadata blob.
  let connection = await prisma.connection.findFirst({
    where: { workspaceId: WORKSPACE_ID, connectorTypeId: gmailType.id },
  });
  if (!connection) {
    connection = await prisma.connection.create({
      data: {
        workspaceId: WORKSPACE_ID,
        connectorTypeId: gmailType.id,
        status: ConnectionStatus.READY,
        lastSyncAt: new Date(`${THIS_YEAR}-06-01T00:00:00.000Z`),
        config: { seededBy: "e2e-seed-structured-query" },
      },
    });
  }

  // 3. Idempotent cleanup: drop our prior rows (participants first for the FK).
  const priorEpisodes = await prisma.episode.findMany({
    where: { workspaceId: WORKSPACE_ID, externalId: { startsWith: EXT_PREFIX } },
    select: { id: true },
  });
  if (priorEpisodes.length > 0) {
    const ids = priorEpisodes.map((e) => e.id);
    await prisma.episodeParticipant.deleteMany({ where: { episodeId: { in: ids } } });
    await prisma.episode.deleteMany({ where: { id: { in: ids } } });
  }

  // 4. Create the episodes. THIS_YEAR ones get an ORIGINATOR participant (round-robin by the
  //    distribution) plus the owner as RECIPIENT (owner-side). Prior-year ones are bare counts.
  const originatorPlan: string[] = [];
  for (const o of ORIGINATORS) for (let i = 0; i < o.count; i++) originatorPlan.push(o.id);
  if (originatorPlan.length !== THIS_YEAR_COUNT) {
    throw new Error(
      `originator distribution (${originatorPlan.length}) must equal THIS_YEAR_COUNT (${THIS_YEAR_COUNT})`,
    );
  }

  let made = 0;
  for (let i = 0; i < THIS_YEAR_COUNT; i++) {
    // Spread across Jan..May of THIS_YEAR (months 1..5), ALL clearly BEFORE today
    // (2026-06-04). This keeps the count exactly THIS_YEAR_COUNT whether or not the
    // classifier bounds the range with an upper 'to: today' (a reasonable reading of
    // "this year"): an episode dated after today would otherwise drop from the count.
    const month = String((i % 5) + 1).padStart(2, "0");
    const day = String((i % 27) + 1).padStart(2, "0");
    const occurredAt = new Date(`${THIS_YEAR}-${month}-${day}T15:00:00.000Z`);
    const externalId = `${EXT_PREFIX}ty_${i}`;
    const originatorId = originatorPlan[i]!;
    const originatorHandle = handle(originatorId);
    const originatorLabel = ORIGINATORS.find((o) => o.id === originatorId)!.label;
    const originatorMerge = originatorMergeKey(originatorLabel, originatorHandle);
    const ownerHandle = handle("owner");
    await prisma.$transaction(async (tx) => {
      const ep = await tx.episode.create({
        data: {
          workspaceId: WORKSPACE_ID,
          connectionId: connection!.id,
          provider: PROVIDER,
          externalId,
          kind: EpisodeKind.EMAIL_THREAD,
          occurredAt,
          breadcrumb: { provider: PROVIDER, externalId, permalink: `https://mail.example/${externalId}` },
          messageCount: 1,
        },
      });
      await tx.episodeParticipant.createMany({
        data: [
          {
            workspaceId: WORKSPACE_ID,
            episodeId: ep.id,
            participantHandle: originatorHandle,
            role: EpisodeParticipantRole.ORIGINATOR,
            isOwnerSide: false,
            label: originatorLabel,
            personKey: originatorMerge.personKey,
            isBulk: originatorMerge.isBulk,
            provider: PROVIDER,
            occurredAt,
          },
          {
            workspaceId: WORKSPACE_ID,
            episodeId: ep.id,
            participantHandle: ownerHandle,
            role: EpisodeParticipantRole.RECIPIENT,
            isOwnerSide: true,
            personKey: `handle:${ownerHandle}`,
            isBulk: false,
            provider: PROVIDER,
            occurredAt,
          },
        ],
      });
    });
    made++;
  }

  for (let i = 0; i < PRIOR_YEAR_COUNT; i++) {
    const month = String((i % 6) + 1).padStart(2, "0");
    const occurredAt = new Date(`${PRIOR_YEAR}-${month}-15T15:00:00.000Z`);
    const externalId = `${EXT_PREFIX}py_${i}`;
    await prisma.episode.create({
      data: {
        workspaceId: WORKSPACE_ID,
        connectionId: connection.id,
        provider: PROVIDER,
        externalId,
        kind: EpisodeKind.EMAIL_THREAD,
        occurredAt,
        breadcrumb: { provider: PROVIDER, externalId, permalink: `https://mail.example/${externalId}` },
        messageCount: 1,
      },
    });
  }

  // 5. Report the expected answers + an independent in-DB count (the cross-check).
  // Both counts are scoped to OUR seeded rows (the EXT_PREFIX) so the documented "exactly
  // 12 / 5" invariant holds regardless of any other GMAIL episodes the shared workspace
  // may carry (a prior real sync, a stale run). We ALSO compute the unscoped workspace
  // this-year total so a live e2e knows whether the answer "12" can drift: if
  // thisYearSeeded != thisYearWorkspaceTotal, the workspace has extra this-year GMAIL
  // episodes and the rendered count will exceed 12.
  const jan1 = new Date(`${THIS_YEAR}-01-01T00:00:00.000Z`);
  const thisYearSeeded = await prisma.episode.count({
    where: {
      workspaceId: WORKSPACE_ID,
      provider: PROVIDER,
      externalId: { startsWith: `${EXT_PREFIX}ty_` },
    },
  });
  const thisYearWorkspaceTotal = await prisma.episode.count({
    where: { workspaceId: WORKSPACE_ID, provider: PROVIDER, occurredAt: { gte: jan1 } },
  });
  const priorYear = await prisma.episode.count({
    where: {
      workspaceId: WORKSPACE_ID,
      provider: PROVIDER,
      externalId: { startsWith: `${EXT_PREFIX}py_` },
    },
  });

  console.log(JSON.stringify({
    seeded: { thisYearEpisodes: made, priorYearEpisodes: PRIOR_YEAR_COUNT },
    crosscheck: {
      thisYearSeededInDb: thisYearSeeded,
      thisYearWorkspaceTotal,
      priorYearSeededInDb: priorYear,
    },
    expected: { howManyThisYear: THIS_YEAR_COUNT, whoMostTopHandle: handle("person-a"), whoMostTopCount: 6 },
    workspaceId: WORKSPACE_ID,
    connectionId: connection.id,
  }, null, 2));

  if (thisYearSeeded !== THIS_YEAR_COUNT) {
    throw new Error(
      `expected exactly ${THIS_YEAR_COUNT} seeded this-year GMAIL episodes, in-DB count is ${thisYearSeeded}`,
    );
  }
  if (thisYearWorkspaceTotal !== THIS_YEAR_COUNT) {
    // Not fatal (the seed itself is correct), but the rendered "how many this year"
    // answer will be thisYearWorkspaceTotal, not 12. Surface it loudly.
    console.warn(
      `WARNING: workspace has ${thisYearWorkspaceTotal} this-year GMAIL episodes total ` +
        `(${thisYearWorkspaceTotal - THIS_YEAR_COUNT} beyond the seeded ${THIS_YEAR_COUNT}); ` +
        `the live "how many emails this year" answer will be ${thisYearWorkspaceTotal}, not ${THIS_YEAR_COUNT}.`,
    );
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });

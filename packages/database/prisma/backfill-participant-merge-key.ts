// Idempotent backfill for the Phase 2 person-merge key (IDENTITY_LABELS_FOLLOWUP.md). Existing
// EpisodeParticipant edges predate the personKey/isBulk columns, so they have personKey = NULL. The
// raw identifier is long gone (raw-ephemeral), but the stored display LABEL plus the email-stable
// participantHandle are enough to recompute the SAME key the ingest seam now writes:
//   - a row whose label is a BULK / role / no-reply token (or a "+"-tagged / "via" address) ->
//     isBulk = true, personKey = participantHandle (its own bucket, never a merge target);
//   - a row with a clean NAME label (not the bare email, not null) -> personKey = "name:" +
//     normalizeName(label) (merges a person's addresses that share that name);
//   - a row with a bare-email / null label -> personKey = "handle:" + participantHandle (no merge
//     signal, keeps its own email-stable bucket).
// This mirrors privacy.deriveMergeKey EXACTLY, but derives from the label (the raw is unavailable).
// CONSERVATIVE: when in doubt it does NOT merge. Idempotent: only rows with personKey IS NULL are
// touched, so a re-run is a no-op. No em dashes (CLAUDE.md).

import { PrismaClient } from "../src/generated/prisma/index.js";

// Same bulk local-part patterns as privacy.deriveMergeKey (kept in lockstep; a change there must be
// reflected here so a backfilled key matches a freshly-ingested one).
const BULK_LOCALPARTS = new Set([
  "noreply",
  "no-reply",
  "donotreply",
  "do-not-reply",
  "notification",
  "notifications",
  "notify",
  "mailer-daemon",
  "bounce",
  "postmaster",
  "support",
  "help",
  "info",
  "hello",
  "team",
]);

function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^[\s"'`.,;]+/, "")
    .replace(/[\s"'`.,;]+$/, "")
    .trim();
}

// Extract the email substring from a label (the angle-addressed form, or a bare email), else
// undefined. A backfill label is usually a name OR a bare email (the ingest carve-out), but handle
// the angle form defensively.
function emailOf(label: string): string | undefined {
  const angled = label.match(/<([^>]+)>/);
  const candidate = (angled ? angled[1]! : label).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+$/.test(candidate) ? candidate : undefined;
}

function looksBulk(label: string): boolean {
  const email = emailOf(label);
  if (email) {
    const local = email.slice(0, email.indexOf("@"));
    if (local.includes("+")) return true;
    if (BULK_LOCALPARTS.has(local)) return true;
  }
  if (/\bvia\b/i.test(label)) return true;
  return false;
}

// Recompute { personKey, isBulk } from the stored label + handle (the raw is gone). Mirrors
// privacy.deriveMergeKey, reading the label in place of the raw identifier.
function deriveFromLabel(
  label: string | null,
  handle: string,
): { personKey: string; isBulk: boolean } {
  const l = (label ?? "").trim();
  if (l.length > 0 && looksBulk(l)) {
    return { personKey: handle, isBulk: true };
  }
  const email = emailOf(l);
  const isBareEmail = email !== undefined && l.toLowerCase() === email;
  if (l.length > 0 && !isBareEmail) {
    const norm = normalizeName(l);
    if (norm.length > 0) return { personKey: `name:${norm}`, isBulk: false };
  }
  return { personKey: `handle:${handle}`, isBulk: false };
}

async function main(): Promise<void> {
  const url = process.env["DATABASE_URL"];
  if (!url) throw new Error("DATABASE_URL is required");
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    let updated = 0;
    let scanned = 0;
    // Page through NULL-personKey rows so a large table does not load at once. Each page is
    // re-queried for personKey IS NULL, so progress monotonically shrinks the remaining set.
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const batch = await prisma.episodeParticipant.findMany({
        where: { personKey: null },
        select: { id: true, participantHandle: true, label: true },
        take: 500,
      });
      if (batch.length === 0) break;
      for (const row of batch) {
        scanned++;
        const { personKey, isBulk } = deriveFromLabel(row.label, row.participantHandle);
        await prisma.episodeParticipant.update({
          where: { id: row.id },
          data: { personKey, isBulk },
        });
        updated++;
      }
    }
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({ backfill: "participant-merge-key", scanned, updated }, null, 2),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});

// REUSABLE durable-write privacy assertion (M1, reworked for GOVERNED-RAW in S2;
// .claude/rules/database.md sections 2 and 7). The cross-cutting privacy gate
// named in PLAN.md section 2: after an ingest, scan every durable row written for
// a workspace and FAIL if a display name, an email address, a per-message
// provider id, or a verbatim raw body leaks into a NON-RAW column (the
// allowed-durable set is section 2), or if a row escapes its workspace
// (cross-tenant isolation, section 7), OR if any EpisodeRaw row survives past
// synthesis. M3/M4/M5 import and re-run this.
//
// GOVERNED-RAW REWORK (S2, founder decision 2026-06-05). Under governed-raw,
// Chunk.rawText is ALLOWED durable (section 2, allowed durable: chunked raw
// provider content): it is the retrieval substrate, so it legitimately holds raw
// bodies, addresses, names, per-message content. Therefore this gate
// deliberately does NOT scan Chunk.rawText (scanning it would RED the very thing
// governed-raw stores). EVERY other protection is unchanged and still live: a
// raw body / name / address / per-message id leaking into a NON-rawText column
// (Chunk.derivedText, breadcrumb, participant handle, BrainFact.statement,
// Summary.summaryText, DerivedEntity, EntityEdge, Insight, ProceduralRecord)
// still FAILS, a cross-tenant row still FAILS (the scan is workspace-scoped), and
// a surviving EpisodeRaw row still FAILS (its removal is DEFERRED; the gate keeps
// asserting it does not survive synthesis).
//
// NOTE (S2 DEFERRED): EpisodeRaw + withEpisodeRawBuffer are kept as the transient
// synth buffer for now (removal is a later cleanup); the surviving-EpisodeRaw
// check below stays. Encryption-at-rest of the raw zone (SR-10) is a PROD-DEPLOY
// precondition, not asserted by this dev-path gate.
//
// This is a plain importable helper (NOT a *.test.ts) so the integration tests
// and later milestones can call it; its OWN test is durable-write-assertion.test.ts.
//
// It throws an Error (with the offending column + value snippet) on a violation,
// so a caller can `await assertNoForbiddenDurableFields(...)` and let the test
// fail with a precise message. It returns void on a clean scan.

import type { PrismaClient } from "@connectai/database";

/** An email address anywhere in derived text is a hard violation (the strip backstop failed). */
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/;

export interface ForbiddenRawInputs {
  /** Raw message bodies that must never appear (as a substring) in any durable text. */
  readonly bodies?: readonly string[];
  /** Raw subjects / snippets that must never appear. */
  readonly subjects?: readonly string[];
  /** Display names that must never appear. */
  readonly names?: readonly string[];
  /** Email addresses that must never appear. */
  readonly addresses?: readonly string[];
  /** Per-message provider ids (beyond the episode-unit externalId breadcrumb) that must never appear. */
  readonly perMessageIds?: readonly string[];
}

export interface AssertArgs {
  readonly prisma: PrismaClient;
  readonly workspaceId: string;
  readonly raw?: ForbiddenRawInputs;
}

/** Collect every textual value worth scanning out of a JSON breadcrumb/attributes blob. */
function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) collectStrings(v, out);
  }
}

/**
 * The breadcrumb is ALLOWED to carry the episode-unit externalId + permalink (a
 * mailbox thread URL). So when scanning breadcrumb JSON we exempt the known
 * breadcrumb keys (provider/externalId/permalink) from the substring scans for
 * subjects/names/bodies (those keys are the legitimate re-fetch handle), but we
 * still run the EMAIL_RE over everything (no address may appear anywhere).
 */
const BREADCRUMB_KEYS = new Set(["provider", "externalId", "permalink"]);

function collectNonBreadcrumbStrings(blob: unknown, out: string[]): void {
  if (!blob || typeof blob !== "object") {
    collectStrings(blob, out);
    return;
  }
  if (Array.isArray(blob)) {
    for (const v of blob) collectNonBreadcrumbStrings(v, out);
    return;
  }
  for (const [key, v] of Object.entries(blob as Record<string, unknown>)) {
    if (BREADCRUMB_KEYS.has(key)) continue;
    collectStrings(v, out);
  }
}

function fail(column: string, reason: string, sample: string): never {
  throw new Error(
    `FORBIDDEN durable field (privacy violation): ${column} ${reason}. ` +
      `Offending value: ${JSON.stringify(sample.slice(0, 120))}`,
  );
}

/**
 * Scan one derived-text string for forbidden content. `column` names the source
 * for the error. `allowBreadcrumbHandles` is false for derived-text columns
 * (statement/derivedText/summaryText): NO email, and none of the supplied raw
 * substrings, may appear.
 */
function scanDerivedText(column: string, text: string, raw: ForbiddenRawInputs): void {
  if (EMAIL_RE.test(text)) {
    fail(column, "contains an email address", text);
  }
  for (const body of raw.bodies ?? []) {
    if (body.length >= 8 && text.includes(body)) fail(column, "contains a raw message body", text);
  }
  for (const subject of raw.subjects ?? []) {
    if (subject.length >= 4 && text.includes(subject)) fail(column, "contains a raw subject/snippet", text);
  }
  for (const name of raw.names ?? []) {
    if (name.length >= 3 && text.includes(name)) fail(column, "contains a display name", text);
  }
  for (const address of raw.addresses ?? []) {
    if (address.length >= 4 && text.includes(address)) fail(column, "contains an email address", text);
  }
  for (const pmid of raw.perMessageIds ?? []) {
    if (pmid.length >= 6 && text.includes(pmid)) fail(column, "contains a per-message provider id", text);
  }
}

/**
 * Scan all durable rows the ingest wrote for a workspace and throw on any
 * forbidden field. Covers Episode (breadcrumb + participantsHash),
 * Chunk.derivedText, BrainFact.statement, DerivedEntity.attributes, EntityEdge,
 * Summary.summaryText, and Embedding.model; and fails if any EpisodeRaw survives.
 */
export async function assertNoForbiddenDurableFields(args: AssertArgs): Promise<void> {
  const { prisma, workspaceId } = args;
  const raw = args.raw ?? {};

  // 1. EpisodeRaw must NOT survive synthesis (synthesize-and-discard).
  const survivingRaw = await prisma.episodeRaw.count({ where: { workspaceId } });
  if (survivingRaw > 0) {
    throw new Error(
      `FORBIDDEN: ${survivingRaw} EpisodeRaw row(s) survived synthesis for workspace ${workspaceId}. ` +
        `EpisodeRaw is synthesize-and-discard: it must be DELETED after synthesis (database.md section 2).`,
    );
  }

  // 2. Episode: breadcrumb (exempt the re-fetch handle keys) + participantsHash.
  //    participantsHash must be an opaque hash, never a name/address.
  const episodes = await prisma.episode.findMany({
    where: { workspaceId },
    select: { id: true, breadcrumb: true, participantsHash: true },
  });
  for (const ep of episodes) {
    const strings: string[] = [];
    collectNonBreadcrumbStrings(ep.breadcrumb, strings);
    collectStrings(ep.participantsHash, strings);
    for (const s of strings) scanDerivedText(`Episode.breadcrumb/participantsHash (${ep.id})`, s, raw);
  }

  // 3. Chunk.derivedText (the derived enrichment text; must be derived only) + breadcrumb.
  //    GOVERNED-RAW: Chunk.rawText is the allowed durable raw substrate (section 2), so it is
  //    intentionally NOT selected / scanned here (scanning it would RED the very thing governed-raw
  //    stores). derivedText and the breadcrumb stay fully scanned: a raw body / name / address leaking
  //    into THOSE non-raw columns is still a hard violation.
  const chunks = await prisma.chunk.findMany({
    where: { workspaceId },
    select: { id: true, derivedText: true, breadcrumb: true },
  });
  for (const c of chunks) {
    scanDerivedText(`Chunk.derivedText (${c.id})`, c.derivedText, raw);
    const bc: string[] = [];
    collectNonBreadcrumbStrings(c.breadcrumb, bc);
    for (const s of bc) scanDerivedText(`Chunk.breadcrumb (${c.id})`, s, raw);
  }

  // 4. BrainFact.statement.
  const facts = await prisma.brainFact.findMany({
    where: { workspaceId },
    select: { id: true, statement: true, factKey: true },
  });
  for (const f of facts) {
    scanDerivedText(`BrainFact.statement (${f.id})`, f.statement, raw);
    // factKey is a hash of derived text; an email there is a violation too.
    if (EMAIL_RE.test(f.factKey)) fail(`BrainFact.factKey (${f.id})`, "contains an email address", f.factKey);
  }

  // 5. DerivedEntity.attributes (generic, no-PII) + breadcrumb.
  const entities = await prisma.derivedEntity.findMany({
    where: { workspaceId },
    select: { id: true, attributes: true, breadcrumb: true, entityKey: true },
  });
  for (const e of entities) {
    const attrs: string[] = [];
    collectStrings(e.attributes, attrs);
    for (const s of attrs) scanDerivedText(`DerivedEntity.attributes (${e.id})`, s, raw);
    if (EMAIL_RE.test(e.entityKey)) fail(`DerivedEntity.entityKey (${e.id})`, "contains an email address", e.entityKey);
    const bc: string[] = [];
    collectNonBreadcrumbStrings(e.breadcrumb, bc);
    for (const s of bc) scanDerivedText(`DerivedEntity.breadcrumb (${e.id})`, s, raw);
  }

  // 6. EntityEdge.kind (a label; must carry no PII).
  const edges = await prisma.entityEdge.findMany({
    where: { workspaceId },
    select: { id: true, kind: true },
  });
  for (const edge of edges) scanDerivedText(`EntityEdge.kind (${edge.id})`, edge.kind, raw);

  // 7. Summary.summaryText + breadcrumbs.
  const summaries = await prisma.summary.findMany({
    where: { workspaceId },
    select: { id: true, summaryText: true, breadcrumbs: true },
  });
  for (const s of summaries) {
    scanDerivedText(`Summary.summaryText (${s.id})`, s.summaryText, raw);
    const bc: string[] = [];
    collectNonBreadcrumbStrings(s.breadcrumbs, bc);
    for (const str of bc) scanDerivedText(`Summary.breadcrumbs (${s.id})`, str, raw);
  }

  // 8. Embedding.model metadata (non-sensitive, but scan anyway: no address).
  const embeddings = await prisma.embedding.findMany({
    where: { workspaceId },
    select: { id: true, model: true },
  });
  for (const emb of embeddings) {
    if (EMAIL_RE.test(emb.model)) fail(`Embedding.model (${emb.id})`, "contains an email address", emb.model);
  }

  // 8b. EpisodeParticipant (Task 4): opaque per-person handle + role-tag + provider. NO name/address
  //     may appear in participantHandle / rawRoleTag / provider (allowed-durable set, database rules
  //     section 2). NOTE: EpisodeParticipant.label is the permitted display-label carve-out (database
  //     rules section 2, the participant display label carve-out, founder decision 2026-06-04): it
  //     legitimately holds a name/email, so it is intentionally NOT scanned here.
  //     EpisodeParticipant.personKey is part of the same carve-out (a DERIVED grouping token that may
  //     hold a normalized display name, "name:<normalized>"), so it is also intentionally NOT scanned.
  //     isBulk is a derived boolean. Only handle/rawRoleTag/provider must stay PII-free.
  const participants = await prisma.episodeParticipant.findMany({
    where: { workspaceId },
    select: { id: true, participantHandle: true, rawRoleTag: true, provider: true },
  });
  for (const p of participants) {
    scanDerivedText(`EpisodeParticipant.participantHandle (${p.id})`, p.participantHandle, raw);
    if (p.rawRoleTag) scanDerivedText(`EpisodeParticipant.rawRoleTag (${p.id})`, p.rawRoleTag, raw);
    scanDerivedText(`EpisodeParticipant.provider (${p.id})`, p.provider, raw);
  }

  // 9. Insight.observation / rationale (M4 durable derived text). The proffered-insight cards are
  //    derived templates; no raw body / subject / name / address may appear. insightType + dedupeKey
  //    are scanned for an email too (the dedupeKey folds the breadcrumb externalId, which is allowed,
  //    but never an address).
  await assertNoForbiddenInsightFields(args);

  // 10. ProceduralRecord.title / statement (M10 durable derived text). The policy
  //     store is DERIVED-only: the title + statement are derived/owner wording,
  //     stripEmails-guarded; no raw policy body / subject / name / address may
  //     appear. procedureKey is a hash of the derived title (an email there is a
  //     violation too). The breadcrumb's re-fetch handle keys are exempt.
  await assertNoForbiddenProceduralFields(args);
}

/**
 * Scan every ProceduralRecord row the workspace owns and throw on any forbidden field (M10;
 * database.md section 2, allowed durable: derived text + handles). Covers title / statement
 * (derived/owner wording), procedureKey
 * (a hash of the derived title), and the breadcrumb (exempting the re-fetch handle keys).
 * Exported separately so the M10 privacy test can target just the procedural surface, and reused
 * inside assertNoForbiddenDurableFields above so the gate now also covers M10's rows.
 */
export async function assertNoForbiddenProceduralFields(args: AssertArgs): Promise<void> {
  const { prisma, workspaceId } = args;
  const raw = args.raw ?? {};
  const procedures = await prisma.proceduralRecord.findMany({
    where: { workspaceId },
    select: { id: true, title: true, statement: true, procedureKey: true, breadcrumb: true },
  });
  for (const p of procedures) {
    scanDerivedText(`ProceduralRecord.title (${p.id})`, p.title, raw);
    scanDerivedText(`ProceduralRecord.statement (${p.id})`, p.statement, raw);
    // procedureKey is a hash of derived title text; an email there is a violation too.
    if (EMAIL_RE.test(p.procedureKey)) {
      fail(`ProceduralRecord.procedureKey (${p.id})`, "contains an email address", p.procedureKey);
    }
    const bc: string[] = [];
    collectNonBreadcrumbStrings(p.breadcrumb, bc);
    for (const s of bc) scanDerivedText(`ProceduralRecord.breadcrumb (${p.id})`, s, raw);
  }
}

/**
 * Scan every Insight row the pass wrote for a workspace and throw on any forbidden field (M4;
 * database.md section 2, allowed durable: derived / synthesized text). Covers observation /
 * rationale (derived text) + insightType + dedupeKey.
 * Exported separately so the M4 privacy test can target just the Insight surface, and reused inside
 * assertNoForbiddenDurableFields above so the M1 gate now also covers M4's rows.
 */
export async function assertNoForbiddenInsightFields(args: AssertArgs): Promise<void> {
  const { prisma, workspaceId } = args;
  const raw = args.raw ?? {};
  const insights = await prisma.insight.findMany({
    where: { workspaceId },
    select: { id: true, observation: true, rationale: true, insightType: true, dedupeKey: true },
  });
  for (const ins of insights) {
    scanDerivedText(`Insight.observation (${ins.id})`, ins.observation, raw);
    scanDerivedText(`Insight.rationale (${ins.id})`, ins.rationale, raw);
    if (EMAIL_RE.test(ins.insightType)) fail(`Insight.insightType (${ins.id})`, "contains an email address", ins.insightType);
    if (ins.dedupeKey && EMAIL_RE.test(ins.dedupeKey)) {
      fail(`Insight.dedupeKey (${ins.id})`, "contains an email address", ins.dedupeKey);
    }
  }
}

// learned-preference-view (CON-29, MVP-1): the READ projection that surfaces the
// learning loop to the owner in apps/web.
//
// Two owner-facing reads sit on top of the durable PREFERENCE BrainFacts that the
// edit-learning write path (commit-learning.ts) lays down:
//
//   1. activePreferenceKeys(prefs) -> the DraftPreferenceKeys currently shaping an
//      email draft. The proposals list attaches this as `personalizedBy` so a card
//      whose next draft already shifted can show a "Learned from your edit" chip.
//
//   2. projectLearnedPreferenceCards(facts, lastSignal) -> the learned-preferences
//      VIEW: one human row per learned preference (the derived statement + when it
//      was learned), plus a note about the most recent edit ConnectAI learned from.
//
// The DB shell loadLearnedPreferenceCards does the workspace-scoped queries and
// hands the rows to the pure projection, so the projection is unit-testable without
// a stack (mirrors read-preferences.ts / apply-preferences.ts).
//
// PRIVACY (database.md, BINDING): reads only DERIVED text. The BrainFact.statement
// is a derived preference sentence; the signature value is the owner's OWN authored
// sign-off (a derived identity label, the section 2 carve-out). The LearningSignal
// editDiff carries structured lengths, never a raw body. Nothing here reads or
// emits a third-party provider body.

import {
  type PrismaClient,
  type Prisma,
  BrainFactKind,
  BrainStatus,
  LearningDecision,
} from '@connectai/database';
import type { LearnedDraftPreferences } from './apply-preferences.js';
import { DRAFT_PREF_FACTKEY_PREFIX, signatureValueFromBreadcrumb } from './read-preferences.js';
import type { DraftPreferenceKey } from './infer-preferences.js';

/**
 * Short, owner-facing labels for the chip and the learned-preferences view. The
 * BrainFact.statement is the fuller sentence; this is the glanceable tag.
 */
export const PREFERENCE_LABELS: Record<DraftPreferenceKey, string> = {
  omit_attribution: 'Skips the ConnectAI attribution',
  brevity: 'Keeps replies short',
  signature: 'Adds your sign-off',
};

/** Stable display order so the chip and the view list preferences consistently. */
const PREFERENCE_ORDER: readonly DraftPreferenceKey[] = ['omit_attribution', 'brevity', 'signature'];

/** A single learned preference, projected for the learned-preferences view. */
export interface LearnedPreferenceCard {
  readonly key: DraftPreferenceKey;
  readonly label: string;
  /** The derived BrainFact sentence (no raw provider text). */
  readonly statement: string;
  /** When this preference was learned (the fact's validFrom), ISO, or null. */
  readonly learnedAt: string | null;
  /** For "signature": the owner's own learned sign-off block; null otherwise. */
  readonly value: string | null;
}

/** A glanceable note about the most recent edit ConnectAI learned from. */
export interface LastLearnedEdit {
  readonly learnedAt: string | null;
  /** True when the owner's edit was materially shorter than the base draft. */
  readonly shorter: boolean;
  readonly baseLength: number | null;
  readonly editedLength: number | null;
}

export interface LearnedPreferencesView {
  readonly preferences: LearnedPreferenceCard[];
  readonly lastEdit: LastLearnedEdit | null;
}

/**
 * The DraftPreferenceKeys currently shaping an email draft, in display order. Empty
 * when nothing has been learned (the draft is the base template unchanged), which is
 * exactly when the card should NOT show a "Learned from your edit" chip.
 */
export function activePreferenceKeys(prefs: LearnedDraftPreferences): DraftPreferenceKey[] {
  const keys: DraftPreferenceKey[] = [];
  if (prefs.omitAttribution) keys.push('omit_attribution');
  if (prefs.brevity) keys.push('brevity');
  if (prefs.signature) keys.push('signature');
  return keys;
}

/** The shape the projection consumes (a subset of a BrainFact row). */
export interface LearnedPreferenceFactRow {
  readonly factKey: string;
  readonly statement: string;
  readonly validFrom: Date | null;
  readonly breadcrumb: Prisma.JsonValue;
}

/** The shape the projection consumes for the last edit (a subset of a LearningSignal row). */
export interface LearningSignalRow {
  readonly createdAt: Date;
  readonly editDiff: Prisma.JsonValue;
}

function lengthFromEditDiff(editDiff: Prisma.JsonValue, field: 'baseLength' | 'editedLength'): number | null {
  if (!editDiff || typeof editDiff !== 'object' || Array.isArray(editDiff)) return null;
  const v = (editDiff as Record<string, unknown>)[field];
  return typeof v === 'number' ? v : null;
}

/**
 * PURE projection: fold the open PREFERENCE facts (+ the latest EDITED signal) into
 * the learned-preferences view. Facts with an unknown key are ignored (forward
 * compatibility); preferences are returned in the stable PREFERENCE_ORDER.
 */
export function projectLearnedPreferenceCards(
  facts: readonly LearnedPreferenceFactRow[],
  lastSignal: LearningSignalRow | null,
): LearnedPreferencesView {
  const byKey = new Map<DraftPreferenceKey, LearnedPreferenceCard>();
  for (const fact of facts) {
    if (!fact.factKey.startsWith(DRAFT_PREF_FACTKEY_PREFIX)) continue;
    const key = fact.factKey.slice(DRAFT_PREF_FACTKEY_PREFIX.length) as DraftPreferenceKey;
    if (!(key in PREFERENCE_LABELS)) continue;
    // Keep the first (most recent) open fact per key; the read query orders desc.
    if (byKey.has(key)) continue;
    byKey.set(key, {
      key,
      label: PREFERENCE_LABELS[key],
      statement: fact.statement,
      learnedAt: fact.validFrom ? fact.validFrom.toISOString() : null,
      value: signatureValueFromBreadcrumb(fact.breadcrumb),
    });
  }

  const preferences = PREFERENCE_ORDER.flatMap((key) => {
    const card = byKey.get(key);
    return card ? [card] : [];
  });

  let lastEdit: LastLearnedEdit | null = null;
  if (lastSignal) {
    const baseLength = lengthFromEditDiff(lastSignal.editDiff, 'baseLength');
    const editedLength = lengthFromEditDiff(lastSignal.editDiff, 'editedLength');
    lastEdit = {
      learnedAt: lastSignal.createdAt.toISOString(),
      shorter: baseLength !== null && editedLength !== null && editedLength < baseLength,
      baseLength,
      editedLength,
    };
  }

  return { preferences, lastEdit };
}

/**
 * Load the workspace's learned-preferences view. Workspace-scoped (fs-0): every
 * query carries an explicit workspaceId predicate for the ALS tenancy backstop.
 * Degrades to an empty view on a read error so a brain hiccup never blanks the feed.
 */
export async function loadLearnedPreferenceCards(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<LearnedPreferencesView> {
  try {
    const [facts, lastSignal] = await Promise.all([
      prisma.brainFact.findMany({
        where: {
          workspaceId,
          kind: BrainFactKind.PREFERENCE,
          status: BrainStatus.APPROVED,
          validTo: null,
          expiredAt: null,
          factKey: { startsWith: DRAFT_PREF_FACTKEY_PREFIX },
        },
        select: { factKey: true, statement: true, validFrom: true, breadcrumb: true },
        orderBy: { validFrom: 'desc' },
      }),
      prisma.learningSignal.findFirst({
        where: { workspaceId, decision: LearningDecision.EDITED },
        select: { createdAt: true, editDiff: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    return projectLearnedPreferenceCards(facts, lastSignal);
  } catch {
    return { preferences: [], lastEdit: null };
  }
}

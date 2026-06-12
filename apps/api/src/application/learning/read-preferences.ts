// loadDraftPreferences (CON-4, MVP-1): the durable READ of the learning loop.
//
// Project the workspace's open email-reply PREFERENCE BrainFacts into the
// structured LearnedDraftPreferences the APPLY step consumes. This is what the
// compose path calls so a freshly-learned preference shows up in the very next
// draft. With no learned facts it returns NO_LEARNED_PREFERENCES (the base draft
// is returned unchanged), so the loop is inert until the owner has actually edited.
//
// Preference facts are keyed "draft_pref:email_reply:<key>" (see commit-learning).
// We read the OPEN interval (validTo null, expiredAt null) and APPROVED status. The
// signature value is stored on the fact's breadcrumb (its provenance carrier), not
// in the prose statement, so it round-trips reliably.

import { type PrismaClient, type Prisma, BrainFactKind, BrainStatus } from '@connectai/database';
import { type LearnedDraftPreferences, NO_LEARNED_PREFERENCES } from './apply-preferences.js';
import type { DraftPreferenceKey } from './infer-preferences.js';

/** The stable factKey prefix for all email-reply draft preferences. */
export const DRAFT_PREF_FACTKEY_PREFIX = 'draft_pref:email_reply:';

/** Read the signature value off a learned PREFERENCE fact's breadcrumb, or null. */
export function signatureValueFromBreadcrumb(
  breadcrumb: Prisma.JsonValue | null | undefined,
): string | null {
  if (!breadcrumb || typeof breadcrumb !== 'object' || Array.isArray(breadcrumb)) {
    return null;
  }
  const value = (breadcrumb as Record<string, unknown>)['value'];
  return typeof value === 'string' ? value : null;
}

/**
 * Load the workspace's learned email-reply preferences. Workspace-scoped (fs-0):
 * the query carries an explicit workspaceId predicate so it passes the ALS tenancy
 * backstop. Falls back to NO_LEARNED_PREFERENCES on any read error so a brain
 * hiccup degrades to the base draft rather than failing the draft entirely.
 */
export async function loadDraftPreferences(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<LearnedDraftPreferences> {
  let rows: Array<{ factKey: string; breadcrumb: Prisma.JsonValue }>;
  try {
    rows = await prisma.brainFact.findMany({
      where: {
        workspaceId,
        kind: BrainFactKind.PREFERENCE,
        status: BrainStatus.APPROVED,
        validTo: null,
        expiredAt: null,
        factKey: { startsWith: DRAFT_PREF_FACTKEY_PREFIX },
      },
      select: { factKey: true, breadcrumb: true },
    });
  } catch {
    return NO_LEARNED_PREFERENCES;
  }

  let omitAttribution = false;
  let brevity = false;
  let signature: string | null = null;
  for (const row of rows) {
    const key = row.factKey.slice(DRAFT_PREF_FACTKEY_PREFIX.length) as DraftPreferenceKey;
    if (key === 'omit_attribution') omitAttribution = true;
    else if (key === 'brevity') brevity = true;
    else if (key === 'signature') signature = signatureValueFromBreadcrumb(row.breadcrumb);
  }
  return { omitAttribution, brevity, signature };
}

/**
 * Pure freshness / label helpers (@connectai/ui), extracted from the SPA's
 * `useFreshness` hook so the freshness stamp and stale flags read identically
 * across both apps. The DATA-FETCHING `useFreshness` hook stays in each app
 * (bound to that app's async hook + client); only these pure formatters are
 * shared. No em dashes (CLAUDE.md).
 */

/** Human label for a provider enum, no raw mailbox / address. */
export function providerLabel(provider: string): string {
  if (provider === 'GMAIL') return 'Gmail';
  if (provider === 'GOOGLE_CALENDAR') return 'Google Calendar';
  if (provider === 'INTERCOM') return 'Intercom';
  if (provider === 'QUICKBOOKS_ONLINE') return 'QuickBooks Online';
  if (provider === 'ZOOM') return 'Zoom';
  if (provider === 'STRIPE') return 'Stripe';
  if (provider === 'ATTIO') return 'Attio';
  return provider;
}

/** A "as of last sync ..." stamp from an ISO timestamp, or the pending texture. */
export function freshnessLabel(lastSyncedAt: string | null): string {
  if (!lastSyncedAt) return 'as of last sync (pending)';
  const d = new Date(lastSyncedAt);
  if (Number.isNaN(d.getTime())) return 'as of last sync (pending)';
  return `as of last sync ${d.toLocaleString()}`;
}

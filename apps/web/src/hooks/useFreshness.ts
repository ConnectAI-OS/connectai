/**
 * useFreshness (M5b, REQ-S4): resolve per-source freshness + coverage so the
 * freshness stamp and the stale banner are CONSISTENT across surfaces (the feed,
 * the ask answer, the connections page).
 *
 * Two inputs:
 *   - GET /connections (the durable per-provider status + lastSyncedAt +
 *     freshness verdict), the source of truth for the shell pill + the feed
 *     stale banner;
 *   - the /query response's `freshness` (the per-source stamp on a single
 *     answer), surfaced by AnswerView alongside the connections view.
 *
 * The single rule both honor (database.md section 6, design-brief C-4): an
 * ACTION_REQUIRED source is STALE and must be flagged + reconnectable, NEVER
 * presented as current. `anyStale` drives the banner; `staleProviders` names
 * which sources to flag.
 *
 * No em dashes (CLAUDE.md).
 */

import { useMemo } from 'react';

import { useAsync } from '@/hooks/useAsync';
import { listConnections } from '@/services/generated/api-client';
import type { Connections } from '@/services/generated/api-types';

export type ConnectionRow = Connections['connections'][number];

export interface FreshnessState {
  connections: ConnectionRow[];
  loading: boolean;
  error: Error | null;
  reload: () => void;
  /** True when ANY connection needs owner attention (ACTION_REQUIRED -> stale). */
  anyStale: boolean;
  /** The providers to flag stale (so the UI can name them). */
  staleProviders: ConnectionRow['provider'][];
  /** True when at least one source is READY (so the loop has something to draw on). */
  anyReady: boolean;
}

/** Human label for a provider enum, no raw mailbox / address. */
export function providerLabel(provider: string): string {
  if (provider === "GMAIL") return "Gmail";
  if (provider === "GOOGLE_CALENDAR") return "Google Calendar";
  if (provider === "INTERCOM") return "Intercom";
  if (provider === "QUICKBOOKS_ONLINE") return "QuickBooks Online";
  if (provider === "ZOOM") return "Zoom";
  if (provider === 'GMAIL') return 'Gmail';
  if (provider === 'GOOGLE_CALENDAR') return 'Google Calendar';
  if (provider === 'STRIPE') return 'Stripe';
  if (provider === "ATTIO") return "Attio";
  return provider;
}

/** A "as of last sync ..." stamp from an ISO timestamp, or the pending texture. */
export function freshnessLabel(lastSyncedAt: string | null): string {
  if (!lastSyncedAt) return 'as of last sync (pending)';
  const d = new Date(lastSyncedAt);
  if (Number.isNaN(d.getTime())) return 'as of last sync (pending)';
  return `as of last sync ${d.toLocaleString()}`;
}

export function useFreshness(): FreshnessState {
  const { data, loading, error, reload } = useAsync((signal) => listConnections({ signal }), []);

  const connections = useMemo(() => data?.connections ?? [], [data]);

  const staleProviders = useMemo(
    () =>
      connections
        .filter((c) => c.status === 'ACTION_REQUIRED' || c.freshness === 'stale')
        .map((c) => c.provider),
    [connections],
  );

  const anyReady = connections.some((c) => c.status === 'READY');

  return {
    connections,
    loading,
    error,
    reload,
    anyStale: staleProviders.length > 0,
    staleProviders,
    anyReady,
  };
}

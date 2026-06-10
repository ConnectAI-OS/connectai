// The ConnectorType CATALOG: reference data that MUST exist in EVERY environment (prod included),
// because the OAuth connect callback resolves the brain Connection's ConnectorType by key and SILENTLY
// creates no brain Connection (so the source never syncs) when the row is absent. This is split out
// from seed.ts so prod can seed the catalog WITHOUT the dev-only demo Workspace + OWNER user that
// seed.ts also creates (running seed.ts verbatim in prod would pollute it with a fake workspace/user).
//
// Single source of truth: seed.ts (dev) and seed-catalog.ts (prod boot) both call seedConnectorCatalog.
// All writes are upserts keyed on ConnectorType.key, so this is idempotent and safe to re-run on boot.
// No em dashes (CLAUDE.md).

import { ConnectorMechanism, TosRisk, type PrismaClient } from './generated/prisma/index.js';

interface CatalogRow {
  readonly key: string;
  readonly displayName: string;
  readonly mechanism: ConnectorMechanism;
  readonly tosRisk: TosRisk;
  readonly capabilities: { read: string[]; act: string[] };
}

// The KEYS MUST match brainConnectorKeyForProvider (apps/api health-check.ts) and
// CONNECTOR_ID_TO_PROVIDER (apps/api connection-context.ts): lowercase with UNDERSCORES.
export const CONNECTOR_CATALOG_ROWS: readonly CatalogRow[] = [
  { key: 'gmail', displayName: 'Gmail', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['email_thread'], act: ['send_email_reply'] } },
  { key: 'google_calendar', displayName: 'Google Calendar', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['calendar_event'], act: ['create_calendar_event', 'update_calendar_event'] } },
  { key: 'granola', displayName: 'Granola', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['meeting_transcript'], act: [] } },
  { key: 'slack', displayName: 'Slack', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['chat_thread'], act: [] } },
  { key: 'notion', displayName: 'Notion', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['document'], act: [] } },
  { key: 'stripe', displayName: 'Stripe', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['payment'], act: [] } },
  { key: 'calendly', displayName: 'Calendly', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['calendar_event'], act: [] } },
  { key: 'linear', displayName: 'Linear', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['issue_item'], act: [] } },
  { key: 'github', displayName: 'GitHub', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['issue_item'], act: [] } },
  { key: 'intercom', displayName: 'Intercom', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['support_ticket'], act: [] } },
  { key: 'quickbooks_online', displayName: 'QuickBooks Online', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['payment'], act: [] } },
  { key: 'jira', displayName: 'Jira', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['issue_item'], act: [] } },
  { key: 'zoom', displayName: 'Zoom', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['meeting_transcript'], act: [] } },
  { key: 'attio', displayName: 'Attio', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['crm_record'], act: [] } },
  { key: 'hubspot', displayName: 'HubSpot', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['crm_record'], act: [] } },
  { key: 'discord', displayName: 'Discord', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.MEDIUM, capabilities: { read: ['chat_thread'], act: [] } },
  { key: 'microsoft_365', displayName: 'Microsoft 365', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['email_thread', 'calendar_event', 'document', 'chat_thread'], act: [] } },
];

/**
 * Upsert every ConnectorType in the catalog. Idempotent (upsert on key), pollution-free (no Workspace
 * or User writes), so it is safe to run on prod boot after `prisma migrate deploy`.
 */
export async function seedConnectorCatalog(prisma: PrismaClient): Promise<string[]> {
  for (const row of CONNECTOR_CATALOG_ROWS) {
    await prisma.connectorType.upsert({
      where: { key: row.key },
      update: { displayName: row.displayName, mechanism: row.mechanism, tosRisk: row.tosRisk, capabilities: row.capabilities },
      create: {
        key: row.key,
        mechanism: row.mechanism,
        capabilities: row.capabilities,
        tosRisk: row.tosRisk,
        displayName: row.displayName,
      },
    });
  }
  return CONNECTOR_CATALOG_ROWS.map((r) => r.key);
}

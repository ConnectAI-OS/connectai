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

// The closed read-kind vocabulary the seeded `capabilities.read` column may use (underscore form, the
// connector-platform convention). Typed as a union ONLY so a typo (e.g. 'issuse_item') is a COMPILE
// error rather than silently-seeded garbage.
//
// SCOPE (do not overstate): `capabilities` is DESCRIPTIVE metadata on the ConnectorType row. It is NOT
// the authoritative ingest read-kind taxonomy (that is apps/api EPISODE_KIND_BY_READ_KIND, dotted form
// like 'email.thread'), and nothing reads this column at query time (the planner answers over the
// EpisodeKind-typed CONNECTOR_CATALOG in apps/api connection-context.ts). This package is BELOW apps/api
// in the dependency graph, so it cannot reference that taxonomy; this union is therefore a self-
// consistent local allowlist, not a cross-checked mirror of what each connector actually ingests.
export type ConnectorReadKind =
  | "email_thread"
  | "calendar_event"
  | "meeting_transcript"
  | "chat_thread"
  | "document"
  | "payment"
  | "issue_item"
  | "support_ticket"
  | "crm_record";

interface CatalogRow {
  readonly key: string;
  readonly displayName: string;
  readonly mechanism: ConnectorMechanism;
  readonly tosRisk: TosRisk;
  readonly capabilities: { read: readonly ConnectorReadKind[]; act: readonly string[] };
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
  // Paperclip (CON-78): read-only REST connector over the Paperclip control plane (BYO durable token).
  { key: 'paperclip', displayName: 'Paperclip', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW, capabilities: { read: ['issue_item'], act: [] } },
];

/**
 * Upsert every ConnectorType in the catalog. Idempotent (upsert on key), pollution-free (no Workspace
 * or User writes), so it is safe to run on prod boot after `prisma migrate deploy`.
 *
 * RACE SAFETY: the prod boot CMD runs this on EVERY replica start, so N replicas can run it
 * concurrently against a freshly-wiped (empty) DB. Prisma `upsert` is a non-atomic SELECT-then-INSERT,
 * so two replicas can both miss the row and both INSERT the same key, and the loser hits a P2002 unique
 * violation. P2002 here is BENIGN (a peer just inserted the identical reference row), so we swallow it
 * rather than let it reject and crash-loop the replica's boot (the `&&` boot chain would otherwise never
 * start the API). Any OTHER error still propagates. The retry-as-update is unnecessary: the winning
 * insert wrote identical values, and a later redeploy with changed values finds the row and takes the
 * UPDATE path (no conflict).
 */
export async function seedConnectorCatalog(prisma: PrismaClient): Promise<string[]> {
  for (const row of CONNECTOR_CATALOG_ROWS) {
    try {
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
    } catch (e) {
      // P2002 = unique constraint violation: a concurrent replica inserted this exact reference row
      // first. Benign, treat as success. Re-throw anything else.
      if ((e as { code?: string }).code !== "P2002") throw e;
    }
  }
  return CONNECTOR_CATALOG_ROWS.map((r) => r.key);
}

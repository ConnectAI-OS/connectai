// HubSpotConnector: a read-only CRM source that turns HubSpot deals into crm.record LakeRecords.
//
// PRIVACY: the live transport reduces HubSpot deal JSON to safe CRM signal fields before this
// connector sees it. read() persists only derived text, a HUBSPOT breadcrumb, occurredAt, and an
// opaque participantsHash over provider ids. Deal names, contact/company names, emails, notes,
// descriptions, snippets, and exact amounts never appear on LakeRecords.

import { err, ok, type AppResult } from "@connectai/result";
import type {
  ActionOutcome,
  CapabilityDescriptor,
  ConnectionStatus,
  Connector,
  ConnectorAction,
  LakeRecord,
  ReadQuery,
  ReadResult,
  ReadWindow,
} from "@connectai/connectors-core";
import { normalizeGrantedScopes, refreshProbeToStatus } from "./connector-helpers.js";
import { hashParticipants } from "./privacy.js";

export const HUBSPOT_CONNECTOR_ID = "hubspot";
export const HUBSPOT_PROVIDER = "HUBSPOT";
export const HUBSPOT_CRM_RECORD_KIND = "crm.record";

export const HUBSPOT_CRM_READ_SCOPES = [
  "oauth",
  "crm.objects.deals.read",
  "crm.objects.companies.read",
  "crm.objects.contacts.read",
  "crm.objects.owners.read",
] as const;

export type HubSpotAmountClass = "none" | "small" | "medium" | "large" | "enterprise" | "unknown";
export type HubSpotCloseTiming =
  | "overdue"
  | "next_30_days"
  | "next_90_days"
  | "future"
  | "closed_or_unknown"
  | "unknown";
export type HubSpotEngagementSignal = "recent" | "stale" | "none" | "unknown";

export interface HubSpotDealSignal {
  stage: string | null;
  pipeline: string | null;
  amountClass: HubSpotAmountClass;
  closeTiming: HubSpotCloseTiming;
  ownerAssigned: boolean;
  companyAssociationCount: number;
  contactAssociationCount: number;
  recentEngagementSignal: HubSpotEngagementSignal;
  salesActivityCount: number | null;
  contactedCount: number | null;
  stalled: boolean;
  updatedAt: Date | null;
}

export interface HubSpotDeal {
  externalId: string;
  occurredAt: Date | null;
  signal: HubSpotDealSignal;
  participantHandles: string[];
  permalink?: string;
}

export interface HubSpotClient {
  listDeals(args: { window?: ReadWindow }): Promise<AppResult<{ items: HubSpotDeal[]; nextCursor?: string }>>;
  ping(): Promise<AppResult<string>>;
}

export type HubSpotSynthesize = (input: { deal: HubSpotDealSignal }) => string | Promise<string>;

export type HubSpotConnectorDeps = {
  client?: HubSpotClient;
  synthesize?: HubSpotSynthesize;
  scopes?: readonly string[] | string;
  refreshProbe?: () => Promise<AppResult<string>>;
};

const defaultSynthesize: HubSpotSynthesize = ({ deal }) => {
  const owner = deal.ownerAssigned ? "assigned" : "unassigned";
  const companies = deal.companyAssociationCount;
  const contacts = deal.contactAssociationCount;
  return [
    "HubSpot deal record:",
    `stage ${deal.stage ?? "unknown"}`,
    `pipeline ${deal.pipeline ?? "unknown"}`,
    `amount class ${deal.amountClass}`,
    `close timing ${deal.closeTiming}`,
    `owner ${owner}`,
    `associations ${companies} companies and ${contacts} contacts`,
    `engagement ${deal.recentEngagementSignal}`,
    `stalled ${deal.stalled ? "yes" : "no"}`,
  ].join(" ");
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "HUBSPOT_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

function missingRequiredScopes(granted: readonly string[]): string[] {
  const set = new Set(granted);
  return HUBSPOT_CRM_READ_SCOPES.filter((scope) => !set.has(scope));
}

function mapProbeError(code: string): ConnectionStatus {
  if (code === "HUBSPOT_AUTH_REQUIRED" || code === "HUBSPOT_FORBIDDEN") {
    return {
      state: "ACTION_REQUIRED",
      reason: `HubSpot auth check failed (${code}); re-authorize the connection.`,
    };
  }
  return { state: "ERROR", reason: `HubSpot auth check error (${code}).` };
}

export class HubSpotConnector implements Connector {
  constructor(private readonly deps: HubSpotConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: HUBSPOT_CONNECTOR_ID,
      provider: HUBSPOT_PROVIDER,
      reads: [HUBSPOT_CRM_RECORD_KIND],
      actions: [],
      scopes: normalizeGrantedScopes(this.deps.scopes, HUBSPOT_CRM_READ_SCOPES),
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== HUBSPOT_CRM_RECORD_KIND) {
      return err({
        code: "HUBSPOT_READ_KIND_UNSUPPORTED",
        message: `HubSpotConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("HubSpot read");

    const listed = await this.deps.client.listDeals({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const deal of listed.data.items) {
      const derived = await synthesize({ deal: deal.signal });
      const participantsHash = hashParticipants(deal.participantHandles);
      records.push({
        connectorId: HUBSPOT_CONNECTOR_ID,
        kind: HUBSPOT_CRM_RECORD_KIND,
        derived,
        breadcrumb: {
          provider: HUBSPOT_PROVIDER,
          externalId: deal.externalId,
          ...(deal.permalink ? { permalink: deal.permalink } : {}),
        },
        occurredAt: deal.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
      });
    }

    return ok({ records, ...(listed.data.nextCursor ? { nextCursor: listed.data.nextCursor } : {}) });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "HUBSPOT_ACT_UNSUPPORTED",
      message: `HubSpotConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    const scopes = normalizeGrantedScopes(this.deps.scopes, HUBSPOT_CRM_READ_SCOPES);
    const missing = missingRequiredScopes(scopes);
    if (missing.length > 0) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `HubSpot connection is missing required CRM read scopes: ${missing.join(", ")}`,
      });
    }
    if (this.deps.refreshProbe) {
      return refreshProbeToStatus(this.deps.refreshProbe, "HubSpot");
    }
    if (!this.deps.client) return notIntegrated("HubSpot health check");

    const probe = await this.deps.client.ping();
    if (probe.ok) return ok({ state: "HEALTHY" });
    return ok(mapProbeError(probe.error.code));
  }
}

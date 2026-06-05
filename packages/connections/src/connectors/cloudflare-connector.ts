// CloudflareConnector: read-only infrastructure and security findings over Cloudflare's sanctioned
// APIs. The MVP maps zone health, security events, analytics anomalies, and audit-log summaries to
// issue.item records. It never mutates Cloudflare state.
//
// PRIVACY: raw IPs, user agents, request paths, audit log text, actor emails, and provider samples
// are synthesize-and-discard. Durable records contain only derived findings, breadcrumbs, timestamps,
// and opaque participant handles.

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
import { hashParticipants } from "./privacy.js";

const CLOUDFLARE_CONNECTOR_ID = "cloudflare";
const CLOUDFLARE_PROVIDER = "CLOUDFLARE";

export const CLOUDFLARE_CONNECTOR_SCOPES = [
  "Zone Read",
  "Zone Settings Read",
  "DNS Read",
  "SSL and Certificates Read",
  "Analytics Read",
  "Firewall Services Read",
  "Account Settings Read",
] as const;

export type CloudflareFinding = {
  externalId: string;
  occurredAt: Date | null;
  rawText: string;
  participantHandles: string[];
  permalink?: string;
  severity?: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  source?: "ZONE_HEALTH" | "DNS_SSL" | "SECURITY_EVENT" | "ANALYTICS" | "AUDIT_LOG";
};

export interface CloudflareClient {
  listFindings(args: {
    window?: ReadWindow;
  }): Promise<AppResult<{ items: CloudflareFinding[]; nextCursor?: string }>>;
  healthCheck(): Promise<AppResult<string>>;
}

export type CloudflareSynthesize = (input: {
  text: string;
  severity?: CloudflareFinding["severity"];
  source?: CloudflareFinding["source"];
}) => string | Promise<string>;

export type CloudflareConnectorDeps = {
  client?: CloudflareClient;
  synthesize?: CloudflareSynthesize;
  scopes?: readonly string[];
};

const defaultSynthesize: CloudflareSynthesize = ({ severity, source }) => {
  const parts = ["Cloudflare infrastructure finding"];
  if (severity) parts.push(`severity ${severity}`);
  if (source) parts.push(`source ${source}`);
  return `${parts.join(", ")}.`;
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "CLOUDFLARE_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class CloudflareConnector implements Connector {
  constructor(private readonly deps: CloudflareConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: CLOUDFLARE_CONNECTOR_ID,
      provider: CLOUDFLARE_PROVIDER,
      reads: ["issue.item"],
      actions: [],
      scopes: this.deps.scopes
        ? [...this.deps.scopes]
        : [...CLOUDFLARE_CONNECTOR_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "issue.item") {
      return err({
        code: "CLOUDFLARE_READ_KIND_UNSUPPORTED",
        message: `CloudflareConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Cloudflare read");

    const listed = await this.deps.client.listFindings({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];
    for (const finding of listed.data.items) {
      const derived = await synthesize({
        text: finding.rawText,
        severity: finding.severity,
        source: finding.source,
      });
      const participantsHash = hashParticipants(finding.participantHandles);
      records.push({
        connectorId: CLOUDFLARE_CONNECTOR_ID,
        kind: "issue.item",
        derived,
        breadcrumb: {
          provider: CLOUDFLARE_PROVIDER,
          externalId: finding.externalId,
          ...(finding.permalink ? { permalink: finding.permalink } : {}),
        },
        occurredAt: finding.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "CLOUDFLARE_ACT_UNSUPPORTED",
      message: `CloudflareConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Cloudflare health check");
    const probe = await this.deps.client.healthCheck();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    if (
      code === "CLOUDFLARE_UNAUTHORIZED" ||
      code === "CLOUDFLARE_FORBIDDEN" ||
      code.startsWith("CLOUDFLARE_MISSING_SCOPE")
    ) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Cloudflare auth check failed (${code}); update the read-only API token.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Cloudflare auth check error (${code}).`,
    });
  }
}

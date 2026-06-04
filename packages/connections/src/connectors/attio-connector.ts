// AttioConnector: a read-only CRM connector built through the connector factory. Attio exposes a
// sanctioned REST API, so this is an API connector over https://api.attio.com/v2. The connector reads
// CRM records, deals, companies, people, and list membership context into crm.record LakeRecords.
//
// PRIVACY: read() synthesizes from transient Attio record values, then discards them. Returned
// LakeRecords carry only derived pipeline/relationship/status/count facts, a breadcrumb, timestamps,
// and a single participantsHash over opaque Attio actor/record ids. Raw record values, names, emails,
// phone numbers, addresses, notes, snippets, and provider text never appear on a LakeRecord.

import { err, ok, type AppResult } from "@connectai/result";
import type {
  Connector,
  CapabilityDescriptor,
  LakeRecord,
  ReadResult,
  ReadWindow,
  ActionOutcome,
  ConnectionStatus,
  ReadQuery,
  ConnectorAction,
} from "@connectai/connectors-core";
import { hashParticipants } from "./privacy.js";
import { ATTIO_REQUIRED_READ_SCOPES } from "./attio/scopes.js";

const ATTIO_CONNECTOR_ID = "attio";
const ATTIO_PROVIDER = "ATTIO";

export interface AttioCrmRecord {
  // The episode unit id. Use object slug/id + record id, never a raw record field.
  externalId: string;
  objectSlug: string;
  objectId?: string;
  recordId: string;
  occurredAt: Date | null;
  // Transient raw provider material for a caller-supplied synthesizer. Never copied to LakeRecord.
  rawText: string;
  // Opaque Attio actor ids / record ids for hashing. Never names or emails.
  participantHandles: string[];
  permalink: string;
  statusValueCount: number;
  relationshipValueCount: number;
  listEntryCount: number;
  timestampValueCount: number;
}

export interface AttioTokenIntrospection {
  workspaceId: string;
  scopes: string[];
}

export interface AttioClient {
  listCrmRecords(args: {
    workspaceId: string;
    providerAccountId: string;
    window?: ReadWindow;
  }): Promise<AppResult<{ items: AttioCrmRecord[]; nextCursor?: string }>>;
  introspect(): Promise<AppResult<AttioTokenIntrospection>>;
}

export type AttioSynthesize = (input: {
  record: AttioCrmRecord;
}) => string | Promise<string>;

function objectLabel(objectSlug: string): string {
  if (objectSlug === "deals") return "deal";
  if (objectSlug === "companies") return "company";
  if (objectSlug === "people") return "person";
  return "CRM";
}

const defaultSynthesize: AttioSynthesize = ({ record }) => {
  const label = objectLabel(record.objectSlug);
  const listPhrase =
    record.listEntryCount === 1
      ? "1 list membership"
      : `${record.listEntryCount} list memberships`;
  return (
    `Attio ${label} record has ${record.statusValueCount} active status value(s), ` +
    `${record.relationshipValueCount} relationship reference(s), ${listPhrase}, ` +
    `and ${record.timestampValueCount} timestamp marker(s).`
  );
};

export type AttioConnectorDeps = {
  client?: AttioClient;
  synthesize?: AttioSynthesize;
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "ATTIO_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class AttioConnector implements Connector {
  constructor(private readonly deps: AttioConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: ATTIO_CONNECTOR_ID,
      provider: ATTIO_PROVIDER,
      reads: ["crm.record"],
      actions: [],
      scopes: this.deps.scopes
        ? [...this.deps.scopes]
        : [...ATTIO_REQUIRED_READ_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "crm.record") {
      return err({
        code: "ATTIO_READ_KIND_UNSUPPORTED",
        message: `AttioConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Attio read");

    const listed = await this.deps.client.listCrmRecords({
      workspaceId: query.workspaceId,
      providerAccountId: query.providerAccountId,
      window: query.window,
    });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const crmRecord of listed.data.items) {
      // SYNTHESIZE-AND-DISCARD: crmRecord.rawText may contain names, emails, phone numbers, freeform
      // notes, and provider text. It is available only to the synthesizer and is never copied into the
      // LakeRecord. The default synthesizer ignores it and emits constrained derived facts.
      const derived = await synthesize({ record: crmRecord });
      const participantsHash = hashParticipants(crmRecord.participantHandles);

      records.push({
        connectorId: ATTIO_CONNECTOR_ID,
        kind: "crm.record",
        derived,
        breadcrumb: {
          provider: ATTIO_PROVIDER,
          externalId: crmRecord.externalId,
          ...(crmRecord.permalink ? { permalink: crmRecord.permalink } : {}),
        },
        occurredAt: crmRecord.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "ATTIO_ACT_UNSUPPORTED",
      message: `AttioConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Attio health check");
    const probe = await this.deps.client.introspect();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    if (code === "ATTIO_UNAUTHORIZED" || code === "ATTIO_INACTIVE_TOKEN") {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Attio auth check failed (${code}); re-authorize the connection.`,
      });
    }
    return ok({ state: "ERROR", reason: `Attio auth check error (${code}).` });
  }
}

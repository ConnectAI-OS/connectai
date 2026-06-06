// IntercomConnector: read-only support.ticket connector over Intercom's sanctioned REST API. It is
// OAuth-token backed and shaped like the Slack / Notion connector-platform implementations, with the
// provider transport injected so tests stay offline.
//
// PRIVACY (GOVERNED-RAW DEFAULT, database rules section 2): read() synthesizes derived support-ticket
// text from the conversation source + part text, AND token-windows that same human-readable raw onto the
// LakeRecord `rawChunks` field, the durable retrieval substrate. Raw conversation/note bodies and subjects
// are allowed THERE (and only there). Every NON-rawChunks field stays handle-only: the breadcrumb is
// {provider, externalId}, participantsHash is an opaque digest, and the derived line carries no verbatim
// body. Names, emails, company names, custom attributes, per-message part ids, attachment names/URLs, and
// email history never enter any field, including rawChunks (the transport assembles rawText from subject +
// body + conversation-part bodies only).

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
import { windowRawText } from "./raw-window.js";

const INTERCOM_CONNECTOR_ID = "intercom";
const INTERCOM_PROVIDER = "INTERCOM";
const INTERCOM_DEFAULT_SCOPES = ["read_conversations"];

export interface IntercomConversation {
  // The episode unit id: the Intercom conversation id. This is the only provider id persisted.
  externalId: string;
  occurredAt: Date | null;
  // Source + conversation-part text (human-readable message/note bodies). Feeds the synthesizer AND the
  // durable rawChunks substrate; carried verbatim only on LakeRecord.rawChunks (database rules section 2).
  rawText: string;
  // Provider ids only: contacts, admins, teams, bots. Never names or emails.
  participantHandles: string[];
  // Non-PII ticket state categories allowed to influence derived status text.
  status: "open" | "closed" | "snoozed" | "unknown";
  priority?: "priority" | "not_priority";
  slaStatus?: string;
  aiResolutionState?: string;
  salesOutcome?: string;
}

export interface IntercomClient {
  listConversations(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: IntercomConversation[]; nextCursor?: string }>
  >;
  identify(): Promise<AppResult<string>>;
}

export type IntercomSynthesize = (input: {
  text: string;
  status: IntercomConversation["status"];
  priority?: IntercomConversation["priority"];
  slaStatus?: string;
  aiResolutionState?: string;
  salesOutcome?: string;
}) => string | Promise<string>;

const defaultSynthesize: IntercomSynthesize = (input) => {
  const parts = [`Intercom support ticket status: ${input.status}.`];
  if (input.priority) parts.push(`Priority: ${input.priority}.`);
  if (input.slaStatus) parts.push(`SLA status: ${input.slaStatus}.`);
  if (input.aiResolutionState) parts.push(`AI resolution: ${input.aiResolutionState}.`);
  if (input.salesOutcome) parts.push(`Sales outcome: ${input.salesOutcome}.`);
  parts.push("Pain, product gap, and resolution synthesis pending.");
  return parts.join(" ");
};

export type IntercomParticipantsResolver = (ids: string[]) => string[];

export type IntercomConnectorDeps = {
  client?: IntercomClient;
  synthesize?: IntercomSynthesize;
  resolveParticipants?: IntercomParticipantsResolver;
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "INTERCOM_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class IntercomConnector implements Connector {
  constructor(private readonly deps: IntercomConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: INTERCOM_CONNECTOR_ID,
      provider: INTERCOM_PROVIDER,
      reads: ["support.ticket"],
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...INTERCOM_DEFAULT_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "support.ticket") {
      return err({
        code: "INTERCOM_READ_KIND_UNSUPPORTED",
        message: `IntercomConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Intercom read");

    const listed = await this.deps.client.listConversations({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const resolveParticipants = this.deps.resolveParticipants;
    const records: LakeRecord[] = [];

    for (const conversation of listed.data.items) {
      // rawText is the conversation source + part bodies (human-readable message/note text) the transport
      // assembled. It feeds the synthesizer AND the durable rawChunks substrate (GOVERNED-RAW, database
      // rules section 2). It is carried verbatim ONLY on rawChunks; the derived line below is synthesized.
      const derived = await synthesize({
        text: conversation.rawText,
        status: conversation.status,
        ...(conversation.priority ? { priority: conversation.priority } : {}),
        ...(conversation.slaStatus ? { slaStatus: conversation.slaStatus } : {}),
        ...(conversation.aiResolutionState
          ? { aiResolutionState: conversation.aiResolutionState }
          : {}),
        ...(conversation.salesOutcome ? { salesOutcome: conversation.salesOutcome } : {}),
      });
      const handles = resolveParticipants
        ? resolveParticipants(conversation.participantHandles)
        : conversation.participantHandles;
      const participantsHash = hashParticipants(handles);

      // The conversation rawText is token-windowed onto rawChunks (database rules section 2, allowed
      // durable: chunked raw provider content) via the shared windowRawText. Omitted when empty.
      const rawChunks = windowRawText(conversation.rawText);

      records.push({
        connectorId: INTERCOM_CONNECTOR_ID,
        kind: "support.ticket",
        derived,
        breadcrumb: {
          provider: INTERCOM_PROVIDER,
          externalId: conversation.externalId,
        },
        occurredAt: conversation.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "INTERCOM_ACT_UNSUPPORTED",
      message: `IntercomConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Intercom health check");
    const probe = await this.deps.client.identify();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    const isReauth =
      code === "INTERCOM_UNAUTHORIZED" ||
      code === "INTERCOM_FORBIDDEN" ||
      code === "INTERCOM_MISSING_SCOPE";
    if (isReauth) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Intercom auth check failed (${code}); re-authorize the connection.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Intercom auth check error (${code}).`,
    });
  }
}

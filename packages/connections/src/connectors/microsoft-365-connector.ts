// Microsoft365Connector: one suite connector over Microsoft Graph surfaces. It reads Outlook mail,
// Outlook calendar, OneDrive/SharePoint documents, and Teams chat through sanctioned Graph APIs.
// The live Graph transport is injected as `client`, keeping this connector unit-testable offline.
//
// PRIVACY (GOVERNED-RAW, database rules section 2): the human-readable raw text the connector already
// holds (mail bodies + subjects, calendar event titles + descriptions, document titles + bodies, Teams
// message text) is carried forward ONLY on the dedicated `rawChunks` field (the durable retrieval
// substrate), token-windowed via the shared windowRawText. Raw is allowed THERE and nowhere else: the
// derived line stays synthesized, the breadcrumb is { provider, externalId, permalink }, and
// participantsHash is a single opaque sha256 digest. Raw bodies, subjects, names, emails, Teams text,
// and per-message ids never appear in any NON-rawChunks field.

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
import { windowRawText } from "./raw-window.js";

const MICROSOFT_365_CONNECTOR_ID = "microsoft-365";
const MICROSOFT_365_PROVIDER = "MICROSOFT_365";

export const MICROSOFT_365_CONNECTOR_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "User.Read",
  "Mail.Read",
  "Calendars.Read",
  "Files.Read.All",
  "Sites.Read.All",
  "Chat.Read",
  "ChannelMessage.Read.All",
] as const;

export type Microsoft365Record = {
  externalId: string;
  occurredAt: Date | null;
  rawText: string;
  participantHandles: string[];
  permalink?: string;
  messageCount?: number;
  lastMessageDirection?: "INBOUND" | "OUTBOUND";
};

export interface Microsoft365Client {
  listMailThreads(args: {
    window?: ReadWindow;
  }): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>>;
  listCalendarEvents(args: {
    window?: ReadWindow;
  }): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>>;
  listDocuments(args: {
    window?: ReadWindow;
  }): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>>;
  listTeamsThreads(args: {
    window?: ReadWindow;
  }): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>>;
  healthCheck(): Promise<AppResult<string>>;
}

export type Microsoft365Synthesize = (input: {
  kind: ReadQuery["kind"];
  text: string;
}) => string | Promise<string>;

export type Microsoft365ConnectorDeps = {
  client?: Microsoft365Client;
  synthesize?: Microsoft365Synthesize;
  scopes?: readonly string[];
};

const defaultSynthesize: Microsoft365Synthesize = ({ kind }) =>
  `Microsoft 365 ${kind} record (derived summary pending; synthesizer not wired).`;

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "MICROSOFT_365_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

function unsupported(kind: string): AppResult<never> {
  return err({
    code: "MICROSOFT_365_READ_KIND_UNSUPPORTED",
    message: `Microsoft365Connector cannot read kind '${kind}'`,
    statusHint: 400,
  });
}

export class Microsoft365Connector implements Connector {
  constructor(private readonly deps: Microsoft365ConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: MICROSOFT_365_CONNECTOR_ID,
      provider: MICROSOFT_365_PROVIDER,
      reads: ["email.thread", "calendar.event", "document", "chat.thread"],
      actions: [],
      scopes: this.deps.scopes
        ? [...this.deps.scopes]
        : [...MICROSOFT_365_CONNECTOR_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (!this.deps.client) return notIntegrated("Microsoft 365 read");

    const listed = await this.listForKind(query);
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];
    for (const item of listed.data.items) {
      const participantsHash = hashParticipants(item.participantHandles);
      // GOVERNED-RAW: item.rawText (mail body + subject, event title + description, doc title + body, or
      // Teams message text) feeds the synthesizer AND the durable rawChunks substrate below. It stays out
      // of every NON-rawChunks field; the derived line is synthesized.
      const derived = await synthesize({ kind: query.kind, text: item.rawText });
      // Token-window the raw onto rawChunks (database rules section 2, allowed durable: chunked raw
      // provider content) via the shared windowRawText. Omitted when the record carries no raw text.
      const rawChunks = windowRawText(item.rawText);
      records.push({
        connectorId: MICROSOFT_365_CONNECTOR_ID,
        kind: query.kind,
        derived,
        breadcrumb: {
          provider: MICROSOFT_365_PROVIDER,
          externalId: item.externalId,
          ...(item.permalink ? { permalink: item.permalink } : {}),
        },
        occurredAt: item.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
        ...(query.kind === "email.thread" || query.kind === "chat.thread"
          ? {
              ...(item.lastMessageDirection
                ? { lastMessageDirection: item.lastMessageDirection }
                : {}),
              ...(typeof item.messageCount === "number"
                ? { messageCount: item.messageCount }
                : {}),
            }
          : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  private listForKind(
    query: ReadQuery,
  ): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>> {
    if (!this.deps.client) return Promise.resolve(notIntegrated("Microsoft 365 read"));
    switch (query.kind) {
      case "email.thread":
        return this.deps.client.listMailThreads({ window: query.window });
      case "calendar.event":
        return this.deps.client.listCalendarEvents({ window: query.window });
      case "document":
        return this.deps.client.listDocuments({ window: query.window });
      case "chat.thread":
        return this.deps.client.listTeamsThreads({ window: query.window });
      default:
        return Promise.resolve(unsupported(query.kind));
    }
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "MICROSOFT_365_ACT_UNSUPPORTED",
      message: `Microsoft365Connector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Microsoft 365 health check");
    const probe = await this.deps.client.healthCheck();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    if (
      code === "MICROSOFT_365_UNAUTHORIZED" ||
      code === "MICROSOFT_365_FORBIDDEN" ||
      code.startsWith("MICROSOFT_365_MISSING_SCOPE")
    ) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Microsoft 365 auth check failed (${code}); re-authorize the connection.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Microsoft 365 auth check error (${code}).`,
    });
  }
}

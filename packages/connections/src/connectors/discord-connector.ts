// DiscordConnector: a read-only Discord OAuth user-token chat source over Discord's sanctioned APIs.
// This connector intentionally does NOT use a bot token and does NOT install a bot. The live client
// reads only messages the authorizing user is allowed to read, using approved Discord OAuth scopes.
//
// PRIVACY (GOVERNED-RAW, database rules section 2): the channel/thread message content the connector
// already holds is carried forward ONLY on the dedicated `rawChunks` field (the durable retrieval
// substrate), token-windowed via the shared windowRawText. Raw is allowed THERE and nowhere else: the
// derived line stays synthesized, the breadcrumb is { provider, externalId, permalink }, and
// participantsHash is a single opaque sha256 digest. Message text, author names, and per-message ids
// never appear in any NON-rawChunks field.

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

const DISCORD_CONNECTOR_ID = "discord";
const DISCORD_PROVIDER = "DISCORD";

export const DISCORD_CONNECTOR_SCOPES = [
  "messages.read",
  "identify",
  "guilds",
] as const;

export type DiscordThread = {
  externalId: string;
  occurredAt: Date | null;
  rawText: string;
  participantHandles: string[];
  permalink?: string;
  messageCount?: number;
  lastMessageDirection?: "INBOUND" | "OUTBOUND";
};

export interface DiscordClient {
  listThreads(args: {
    window?: ReadWindow;
  }): Promise<AppResult<{ items: DiscordThread[]; nextCursor?: string }>>;
  healthCheck(): Promise<AppResult<string>>;
}

export type DiscordSynthesize = (input: {
  text: string;
}) => string | Promise<string>;

export type DiscordConnectorDeps = {
  client?: DiscordClient;
  synthesize?: DiscordSynthesize;
  scopes?: readonly string[];
};

const defaultSynthesize: DiscordSynthesize = () =>
  "Discord chat thread (derived summary pending; synthesizer not wired).";

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "DISCORD_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class DiscordConnector implements Connector {
  constructor(private readonly deps: DiscordConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: DISCORD_CONNECTOR_ID,
      provider: DISCORD_PROVIDER,
      reads: ["chat.thread"],
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...DISCORD_CONNECTOR_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "chat.thread") {
      return err({
        code: "DISCORD_READ_KIND_UNSUPPORTED",
        message: `DiscordConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Discord read");

    const listed = await this.deps.client.listThreads({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];
    for (const thread of listed.data.items) {
      const participantsHash = hashParticipants(thread.participantHandles);
      // GOVERNED-RAW: thread.rawText (the channel/thread message content) feeds the synthesizer AND the
      // durable rawChunks substrate below. It stays out of every NON-rawChunks field; the derived line is
      // synthesized.
      const derived = await synthesize({ text: thread.rawText });
      // Token-window the raw onto rawChunks (database rules section 2, allowed durable: chunked raw
      // provider content) via the shared windowRawText. Omitted when the thread carries no message text.
      const rawChunks = windowRawText(thread.rawText);
      records.push({
        connectorId: DISCORD_CONNECTOR_ID,
        kind: "chat.thread",
        derived,
        breadcrumb: {
          provider: DISCORD_PROVIDER,
          externalId: thread.externalId,
          ...(thread.permalink ? { permalink: thread.permalink } : {}),
        },
        occurredAt: thread.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
        ...(thread.lastMessageDirection
          ? { lastMessageDirection: thread.lastMessageDirection }
          : {}),
        ...(typeof thread.messageCount === "number"
          ? { messageCount: thread.messageCount }
          : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "DISCORD_ACT_UNSUPPORTED",
      message: `DiscordConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Discord health check");
    const probe = await this.deps.client.healthCheck();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    if (
      code === "DISCORD_UNAUTHORIZED" ||
      code === "DISCORD_FORBIDDEN" ||
      code === "DISCORD_MISSING_PERMISSIONS" ||
      code === "DISCORD_MESSAGES_READ_NOT_APPROVED"
    ) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Discord auth check failed (${code}); re-authorize the user or update Discord OAuth approval.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Discord auth check error (${code}).`,
    });
  }
}

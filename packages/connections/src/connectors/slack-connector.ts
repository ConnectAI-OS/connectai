// SlackConnector: the connector-platform Slack source, the second connector built through the
// connector factory (after Granola). Read-only in MVP (a chat source), API mechanism over Slack's
// Web API, authenticated by an OAuth v2 bot/user token (xoxb / xoxp). Same DI shape as the shipped
// GmailConnector and GranolaConnector, so it stays unit-testable without network: the live transport
// is injected as `client`.
//
// PRIVACY (database rules section 2, GOVERNED-RAW): read() fetches each thread (or channel
// time-bucket), synthesizes derived text from the message bodies, and (as of S5) ALSO emits the raw
// thread text (the joined message bodies) on the dedicated `rawChunks` field (the durable retrieval
// substrate, database rules section 2, allowed durable: chunked raw provider content), token-windowed
// via the shared windowRawText with NO email stripping. Raw is allowed THERE and nowhere else: the
// returned LakeRecord's `derived` stays synthesized, the breadcrumb is { provider: 'SLACK', externalId:
// channelId + ':' + threadTs, permalink }, and participantsHash is a single opaque digest over the
// thread's Slack user ids. Raw message bodies, per-message ids and ts, member display names and email
// addresses never appear in any NON-rawChunks field (SLACK_CONNECTOR.md section 6).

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

const SLACK_CONNECTOR_ID = "slack";
const SLACK_PROVIDER = "SLACK";
// The MVP read scopes (SLACK_CONNECTOR.md section 3). The live factory overrides these with the
// actually-granted scopes recorded on the connection session; this is the required-read default.
const SLACK_DEFAULT_SCOPES = [
  "channels:read",
  "channels:history",
  "users:read",
];

// A Slack thread (or channel time-bucket) reduced to what the connector needs. `rawText` (the joined
// message bodies of the chain) is the transient material the synthesizer consumes; it is NEVER placed
// on a LakeRecord. `participantHandles` are the thread's distinct Slack user ids, hashed-and-discarded.
export interface SlackThread {
  // The episode-unit id: channelId + ":" + threadTs (the thread root ts), or channelId + ":" +
  // windowStartTs for a non-threaded channel time-bucket (SLACK_CONNECTOR.md section 5).
  externalId: string;
  // The thread root ts (or bucket window-start ts) as a Date.
  occurredAt: Date | null;
  // The joined message bodies of the chain: feeds the synthesizer AND the durable rawChunks substrate
  // (GOVERNED-RAW, database rules section 2). Carried verbatim ONLY on rawChunks, never elsewhere.
  rawText: string;
  // The thread's distinct Slack user ids (cleartext, transient). Consumed by hashParticipants() then
  // dropped; never returned on a LakeRecord.
  participantHandles: string[];
  // The chat.getPermalink archive link for the thread root. Best-effort: may be empty when the
  // permalink fetch failed (the breadcrumb degrades honestly, database rules section 6).
  permalink: string;
}

// The provider client the live factory injects (the Web API transport). It honors the M3 window
// (Slack maps window.sinceCursor -> the per-channel ts watermark map, window.after -> the cold-start
// oldest bound) and returns the advanced per-channel ts watermark serialized as nextCursor.
export interface SlackClient {
  listThreads(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: SlackThread[]; nextCursor?: string }>
  >;
  // A cheap liveness + token-validity probe (auth.test). A failure (invalid_auth / token_revoked /
  // account_inactive on a revoked install) is the re-auth signal.
  authTest(): Promise<AppResult<string>>;
}

// raw -> derived. The ONLY code that sees raw message text; its output is the only thing that reaches
// a LakeRecord. The default never echoes raw text, so even before a real synthesizer is wired the
// boundary stays body-free. The live ingest path injects the local-model synthesizer.
export type SlackSynthesize = (input: { text: string }) => string | Promise<string>;
const defaultSynthesize: SlackSynthesize = () =>
  "Slack chat thread (derived summary pending; synthesizer not wired).";

// Optional resolver from a Slack user id to a stable handle for hashing. When omitted the connector
// hashes the raw Slack user ids directly (still opaque after hashParticipants()). When provided (the
// live path can wire a users.info lookup), it maps each id to a stable handle. Either way the input is
// consumed transiently and only the sha256 digest survives (SLACK_CONNECTOR.md section 6).
export type SlackParticipantsResolver = (userIds: string[]) => string[];

export type SlackConnectorDeps = {
  client?: SlackClient;
  synthesize?: SlackSynthesize;
  resolveParticipants?: SlackParticipantsResolver;
  // The granted OAuth scopes recorded on the connection session, surfaced via capabilities().scopes.
  // Defaults to the MVP required-read set when omitted.
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "SLACK_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class SlackConnector implements Connector {
  constructor(private readonly deps: SlackConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: SLACK_CONNECTOR_ID,
      provider: SLACK_PROVIDER,
      reads: ["chat.thread"],
      // Read-only in MVP. The post-MVP chat.post action is specced (SLACK_CONNECTOR.md section 12)
      // but not enabled, so actions stays empty.
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...SLACK_DEFAULT_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "chat.thread") {
      return err({
        code: "SLACK_READ_KIND_UNSUPPORTED",
        message: `SlackConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Slack read");

    // Honor the M3 window (Slack maps window.sinceCursor -> the per-channel ts watermark map,
    // window.after -> the cold-start oldest bound). The transport drains each channel's pages
    // internally within the window.
    const listed = await this.deps.client.listThreads({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const resolveParticipants = this.deps.resolveParticipants;
    const records: LakeRecord[] = [];

    for (const thread of listed.data.items) {
      // GOVERNED-RAW: rawText (the joined message bodies) feeds the synthesizer AND the durable rawChunks
      // substrate below. It stays out of every NON-rawChunks field; the derived line is synthesized.
      const derived = await synthesize({ text: thread.rawText });
      // The thread rawText is token-windowed onto rawChunks (database rules section 2, allowed durable:
      // chunked raw provider content) via the shared windowRawText, NO email stripping (raw is the
      // recall substrate). Omitted when the thread carries no body text.
      const rawChunks = windowRawText(thread.rawText);
      // The Slack user ids feed the one-way hash here, then are dropped. When a resolver is wired it
      // maps ids to stable handles first; either way only the single sha256 digest survives.
      const handles = resolveParticipants
        ? resolveParticipants(thread.participantHandles)
        : thread.participantHandles;
      const participantsHash = hashParticipants(handles);

      records.push({
        connectorId: SLACK_CONNECTOR_ID,
        kind: "chat.thread",
        derived,
        breadcrumb: {
          provider: SLACK_PROVIDER,
          externalId: thread.externalId,
          // Omit a best-effort-failed permalink rather than emit an empty string (degrade honestly).
          ...(thread.permalink ? { permalink: thread.permalink } : {}),
        },
        occurredAt: thread.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
      });
    }

    // The advanced per-channel ts watermark (serialized) the orchestrator persists as
    // Connection.syncCursor and passes back as the next window.sinceCursor.
    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    // Slack is read-only in MVP: it has no act capabilities. Reject every action kind. The post-MVP
    // chat.post action (SLACK_CONNECTOR.md section 12) is not enabled here.
    return err({
      code: "SLACK_ACT_UNSUPPORTED",
      message: `SlackConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Slack health check");
    // auth.test is the canonical liveness probe. A failure (invalid_auth / token_revoked /
    // account_inactive / missing_scope) is the re-auth signal mapped to ACTION_REQUIRED, never a
    // thrown error. A transient upstream/network fault is mapped to ERROR (SLACK_CONNECTOR.md
    // sections 9, 11).
    const probe = await this.deps.client.authTest();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    const isReauth =
      code === "invalid_auth" ||
      code === "token_revoked" ||
      code === "account_inactive" ||
      code.startsWith("missing_scope");
    if (isReauth) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Slack auth check failed (${code}); re-authorize the connection.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Slack auth check error (${code}).`,
    });
  }
}

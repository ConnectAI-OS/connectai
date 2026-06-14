// PaperclipConnector: the connector-platform Paperclip source (CON-78, CON-75 Phase 1). Read-only,
// API mechanism over Paperclip's REST control plane, authenticated by an operator-pasted durable read
// token (BYO-token, CON-76). The operator also supplies the base URL (host OR IP, TLS-aware: the
// Tailscale MagicDNS host NXDOMAINs intermittently, so an IP base URL must work) and the companyId
// whose issues this connection ingests. Same DI shape as the shipped Slack / Jira connectors, so it
// stays unit-testable without network: the live transport is injected as `client`.
//
// EPISODE MAPPING (MVP): one Paperclip issue/task (title + description) plus its comments folds into
// ONE LakeRecord of kind "issue.item" (EpisodeKind.ISSUE_TRACKER_ITEM at persistence). Comments are
// folded into the same episode unit's raw, NOT separate episodes (the spike finding: an issue + its
// comment thread is one coherent unit). agent / user identities become opaque participant handles.
//
// PRIVACY (database rules section 2, GOVERNED-RAW): read() folds each issue's title + description +
// comment bodies into one raw string, synthesizes derived text from it, and emits the raw on the
// dedicated `rawChunks` field (the durable retrieval substrate) token-windowed via the shared
// windowRawText. Raw is allowed THERE and nowhere else: the returned LakeRecord's `derived` stays
// synthesized, the breadcrumb is { provider: 'PAPERCLIP', externalId: companyId + ':' + issueId,
// permalink }, and participantsHash is a single opaque digest over the issue's actor ids. Raw bodies,
// comment text, author agent / user ids, and per-comment ids never appear in any NON-rawChunks field.
// Paperclip stays the system of record: there is no DB mirror and no write-back (actions is empty).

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

const PAPERCLIP_CONNECTOR_ID = "paperclip";
const PAPERCLIP_PROVIDER = "PAPERCLIP";
// Read-only by construction: the durable token is a board-minted read key (CON-76) and the connector
// only ever issues GETs. The "scope" set is descriptive (Paperclip has no OAuth scope model); it
// records what the connection is allowed to read for capabilities().scopes.
const PAPERCLIP_DEFAULT_SCOPES = ["issues:read", "comments:read"];

// One Paperclip issue (task) plus its comment thread, reduced to what the connector needs. `rawText`
// (the issue title + description + joined comment bodies) is the transient material the synthesizer
// consumes AND the durable rawChunks substrate; it is NEVER placed on a NON-rawChunks field.
// `participantHandles` are the issue's distinct actor ids (assignee / reporter / comment authors),
// hashed-and-discarded.
export interface PaperclipTask {
  // The episode-unit id: companyId + ":" + issue.id (stable, collision-free across companies). Never a
  // per-comment id.
  externalId: string;
  // The issue's last-activity time (updatedAt, falling back to createdAt) as a Date. Drives both
  // occurredAt and the incremental watermark.
  occurredAt: Date | null;
  // The issue title + description + joined comment bodies: feeds the synthesizer AND the durable
  // rawChunks substrate (GOVERNED-RAW). Carried verbatim ONLY on rawChunks, never elsewhere.
  rawText: string;
  // The issue's distinct actor ids (assignee / reporter / comment author agent or user ids; cleartext,
  // transient). Consumed by hashParticipants() then dropped; never returned on a LakeRecord.
  participantHandles: string[];
  // An absolute permalink to the live issue (best-effort navigation aid). Empty when it could not be
  // built; the breadcrumb then degrades honestly (omits the field) rather than emitting an empty string.
  permalink: string;
  // The issue identifier (e.g. "CON-78") and status, derived non-PII facts surfaced to the synthesizer
  // so the derived line carries the ticket id + state without copying the raw body. NOT raw content.
  identifier: string;
  status: string;
}

// The provider client the live factory injects (the REST transport). It honors the M3 window
// (Paperclip maps window.sinceCursor -> the serialized updatedAt watermark, window.after -> the
// cold-start lower bound, window.limit -> a fetch cap) and returns the advanced watermark serialized
// as nextCursor.
export interface PaperclipClient {
  listTasks(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: PaperclipTask[]; nextCursor?: string }>
  >;
  // A cheap liveness + token-validity probe (a GET of one issue). A 401/403 is the re-auth signal.
  ping(): Promise<AppResult<string>>;
}

// raw -> derived. The ONLY code that sees raw issue + comment text; its output is the only thing that
// reaches a LakeRecord. The default never echoes raw text, so even before a real synthesizer is wired
// the boundary stays body-free. The live ingest path injects the local-model synthesizer.
export type PaperclipSynthesize = (input: { text: string }) => string | Promise<string>;
const defaultSynthesize: PaperclipSynthesize = () =>
  "Paperclip issue (derived summary pending; synthesizer not wired).";

// Optional resolver from a Paperclip actor id to a stable handle for hashing. When omitted the
// connector hashes the raw actor ids directly (still opaque after hashParticipants()). Either way the
// input is consumed transiently and only the sha256 digest survives.
export type PaperclipParticipantsResolver = (actorIds: string[]) => string[];

export type PaperclipConnectorDeps = {
  client?: PaperclipClient;
  synthesize?: PaperclipSynthesize;
  resolveParticipants?: PaperclipParticipantsResolver;
  // The descriptive read scopes recorded on the connection, surfaced via capabilities().scopes.
  // Defaults to the read-only set when omitted.
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "PAPERCLIP_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class PaperclipConnector implements Connector {
  constructor(private readonly deps: PaperclipConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: PAPERCLIP_CONNECTOR_ID,
      provider: PAPERCLIP_PROVIDER,
      reads: ["issue.item"],
      // Read-only: Paperclip stays the system of record (no write-back, CON-78 scope). actions stays empty.
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...PAPERCLIP_DEFAULT_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "issue.item") {
      return err({
        code: "PAPERCLIP_READ_KIND_UNSUPPORTED",
        message: `PaperclipConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Paperclip read");

    // Honor the M3 window (Paperclip maps window.sinceCursor -> the serialized updatedAt watermark,
    // window.after -> the cold-start lower bound, window.limit -> a fetch cap). The transport drains
    // the issue list pages internally within the window and folds each issue's comments.
    const listed = await this.deps.client.listTasks({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const resolveParticipants = this.deps.resolveParticipants;
    const records: LakeRecord[] = [];

    for (const task of listed.data.items) {
      // GOVERNED-RAW: rawText (title + description + comment bodies) feeds the synthesizer AND the
      // durable rawChunks substrate below. It stays out of every NON-rawChunks field; the derived line
      // is synthesized from the raw plus the non-PII ticket facts.
      const derived = await synthesize({
        text: `Issue ${task.identifier} (status: ${task.status})\n${task.rawText}`,
      });
      // The task rawText is token-windowed onto rawChunks (database rules section 2, allowed durable:
      // chunked raw provider content) via the shared windowRawText. An empty array when the issue has
      // no body / comments.
      const rawChunks = windowRawText(task.rawText);
      // The actor ids feed the one-way hash here, then are dropped. When a resolver is wired it maps
      // ids to stable handles first; either way only the single sha256 digest survives.
      const handles = resolveParticipants
        ? resolveParticipants(task.participantHandles)
        : task.participantHandles;
      const participantsHash = hashParticipants(handles);

      records.push({
        connectorId: PAPERCLIP_CONNECTOR_ID,
        kind: "issue.item",
        derived,
        breadcrumb: {
          provider: PAPERCLIP_PROVIDER,
          externalId: task.externalId,
          // Omit a best-effort-failed permalink rather than emit an empty string (degrade honestly).
          ...(task.permalink ? { permalink: task.permalink } : {}),
        },
        occurredAt: task.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        rawChunks,
      });
    }

    // The advanced updatedAt watermark (serialized) the orchestrator persists as Connection.syncCursor
    // and passes back as the next window.sinceCursor.
    return ok({ records, ...(listed.data.nextCursor ? { nextCursor: listed.data.nextCursor } : {}) });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    // Paperclip is read-only: Paperclip stays the system of record, so the connector never writes back.
    return err({
      code: "PAPERCLIP_ACT_UNSUPPORTED",
      message: `PaperclipConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Paperclip health check");
    // A cheap GET is the canonical liveness probe. A 401/403 (revoked / wrong token) is the re-auth
    // signal mapped to ACTION_REQUIRED, never a thrown error. A transient upstream / network fault is
    // mapped to ERROR.
    const probe = await this.deps.client.ping();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    const isReauth = code === "PAPERCLIP_UNAUTHORIZED" || code === "PAPERCLIP_FORBIDDEN";
    if (isReauth) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Paperclip auth check failed (${code}); re-paste the read token.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Paperclip health probe error (${code}); transient (network/TLS/timeout/5xx), will retry.`,
    });
  }
}

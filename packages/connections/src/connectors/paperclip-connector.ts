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
  ParticipantRef,
  ParticipantRole,
} from "@connectai/connectors-core";
import { hashParticipants, hashParticipant } from "./privacy.js";
import { windowRawText } from "./raw-window.js";

const PAPERCLIP_CONNECTOR_ID = "paperclip";
const PAPERCLIP_PROVIDER = "PAPERCLIP";
// Read-only by construction: the durable token is a board-minted read key (CON-76) and the connector
// only ever issues GETs. The "scope" set is descriptive (Paperclip has no OAuth scope model); it
// records what the connection is allowed to read for capabilities().scopes.
const PAPERCLIP_DEFAULT_SCOPES = [
  "issues:read",
  "comments:read",
  // Phase 2 agent-history (CON-82): the run/execution activity feed, approvals, and document revisions.
  "activity:read",
  "approvals:read",
  "documents:read",
];

// A single actor on an episode unit (the activity-graph edge input), in cleartext, transient. The
// connector hashes `id` to an opaque per-person handle and keeps `role` + the optional display `label`
// (the carve-out: a name only). `id` and any other raw value are dropped after the edge is built.
export interface PaperclipActor {
  // The control-plane actor id (agent or user). Hashed to an opaque handle; never returned cleartext.
  id: string;
  // The normalized participation role. The acting agent / approver / author is ORIGINATOR; everyone
  // else on the unit is PARTICIPANT.
  role: ParticipantRole;
  // Optional display name (the display-label carve-out, database rules section 2). Resolved for agents
  // (their company-visible name); omitted for users whose name the read surface does not expose, so the
  // edge degrades honestly to an opaque handle. A NAME only, never a raw body / subject.
  label?: string;
  // True when this actor is the workspace owner's own connected identity. Paperclip ingests the
  // company's own operating history, so there is no single "owner" actor; defaults to false.
  isOwnerSide?: boolean;
}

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
  // The activity-graph edges for this issue (assignee / reporter / comment + document authors), with
  // roles and the agent display-label carve-out. Optional: when omitted the connector still emits the
  // set-level participantsHash from participantHandles (back-compatible). Phase 2 (CON-82).
  actors?: PaperclipActor[];
}

// One agent / automation RUN over a work item (CON-82): the activity events sharing one run id, folded
// into a single episode. `rawText` (the ordered action log + any human-readable detail) is the governed
// raw; `summaryFacts` is the non-PII line (identifier + run id + action labels) the synthesizer is given.
export interface PaperclipRun {
  // The episode-unit id: companyId + ":run:" + runId (stable, collision-free). Never a per-event id.
  externalId: string;
  // The run's last-activity time (max event createdAt). Drives occurredAt and the run watermark.
  occurredAt: Date | null;
  // The ordered action log + human-readable details for the run. Governed raw: rawChunks ONLY.
  rawText: string;
  // Non-PII facts (issue identifier, run id, action labels) handed to the synthesizer alongside the raw.
  summaryFacts: string;
  // A permalink to the live run (/<prefix>/agents/<agentId>/runs/<runId>); empty when unbuildable.
  permalink: string;
  // The activity-graph edges: the acting agent (ORIGINATOR) plus any other actors in the run.
  actors: PaperclipActor[];
}

// One approval / governance DECISION on a work item (CON-82). `rawText` (title + summary + risks +
// decision note) is the governed raw; `summaryFacts` is the non-PII line (type + outcome) given to the
// synthesizer.
export interface PaperclipDecision {
  // The episode-unit id: companyId + ":approval:" + approvalId (stable). Never a payload field.
  externalId: string;
  // The decision time (decidedAt, falling back to updatedAt then createdAt). Drives occurredAt + watermark.
  occurredAt: Date | null;
  // The approval title + summary + risks + decision note. Governed raw: rawChunks ONLY.
  rawText: string;
  // Non-PII facts (approval type + outcome/status) handed to the synthesizer alongside the raw.
  summaryFacts: string;
  // A permalink to the live approval (/<prefix>/approvals/<id>); empty when unbuildable.
  permalink: string;
  // The activity-graph edges: the approver / decider (ORIGINATOR) plus the requester (PARTICIPANT).
  actors: PaperclipActor[];
}

// The provider client the live factory injects (the REST transport). It honors the M3 window
// (Paperclip maps window.sinceCursor -> the serialized updatedAt watermark, window.after -> the
// cold-start lower bound, window.limit -> a fetch cap) and returns the advanced watermark serialized
// as nextCursor.
export interface PaperclipClient {
  listTasks(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: PaperclipTask[]; nextCursor?: string }>
  >;
  // Phase 2 (CON-82): agent runs over the activity feed, grouped by run id. Honors window.sinceCursor
  // (the serialized activity-createdAt watermark) and returns the advanced watermark as nextCursor.
  listRuns(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: PaperclipRun[]; nextCursor?: string }>
  >;
  // Phase 2 (CON-82): company approvals as governance decisions. Honors window.sinceCursor (the
  // serialized approval-updatedAt watermark) and returns the advanced watermark as nextCursor.
  listDecisions(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: PaperclipDecision[]; nextCursor?: string }>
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
      // Phase 2 (CON-82): issues + the agent history (runs, decisions). The loop-svc multi-kind read
      // driver fans these out off this list, each with its own per-kind sub-cursor (composite cursor),
      // so steady-state sync stays cheap. All three persist as ISSUE_TRACKER_ITEM (no new EpisodeKind).
      reads: ["issue.item", "agent.run", "agent.decision"],
      // Read-only: Paperclip stays the system of record (no write-back, CON-78 scope). actions stays empty.
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...PAPERCLIP_DEFAULT_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (!this.deps.client) return notIntegrated("Paperclip read");
    switch (query.kind) {
      case "issue.item":
        return this.readIssues(query.window);
      case "agent.run":
        return this.readRuns(query.window);
      case "agent.decision":
        return this.readDecisions(query.window);
      default:
        return err({
          code: "PAPERCLIP_READ_KIND_UNSUPPORTED",
          message: `PaperclipConnector cannot read kind '${query.kind}'`,
          statusHint: 400,
        });
    }
  }

  // Build the activity-graph edges for an episode unit from its cleartext actors. Each actor id is
  // hashed to an opaque per-person handle (dropped after); the role + the display-label carve-out (a
  // NAME only) survive. Actors are deduped by handle, keeping the strongest role (ORIGINATOR wins) and
  // the first non-empty label. Returns undefined when there are no resolvable actors.
  private buildParticipants(actors: readonly PaperclipActor[]): ParticipantRef[] | undefined {
    const byHandle = new Map<string, ParticipantRef>();
    for (const actor of actors) {
      const handle = hashParticipant(actor.id);
      if (!handle) continue;
      const existing = byHandle.get(handle);
      if (!existing) {
        byHandle.set(handle, {
          handle,
          role: actor.role,
          isOwnerSide: actor.isOwnerSide ?? false,
          ...(actor.label ? { label: actor.label } : {}),
        });
        continue;
      }
      // Promote to ORIGINATOR if any edge for this person is ORIGINATOR; backfill a missing label.
      if (actor.role === "ORIGINATOR") existing.role = "ORIGINATOR";
      if (!existing.label && actor.label) existing.label = actor.label;
      if (actor.isOwnerSide) existing.isOwnerSide = true;
    }
    return byHandle.size > 0 ? [...byHandle.values()] : undefined;
  }

  // Shared record assembler (GOVERNED-RAW). `rawText` feeds the synthesizer (its output is the only
  // text on a non-rawChunks field) AND is token-windowed onto rawChunks (the ONLY raw carrier).
  // `summaryFacts` are non-PII (identifier / outcome / action labels) prepended for the synthesizer.
  // The activity-graph `participants` plus the set-level `participantsHash` are derived from `actors`.
  private async assembleRecord(args: {
    kind: "issue.item" | "agent.run" | "agent.decision";
    externalId: string;
    occurredAt: Date | null;
    rawText: string;
    summaryFacts: string;
    permalink: string;
    actors: readonly PaperclipActor[];
  }): Promise<LakeRecord> {
    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const derived = await synthesize({ text: `${args.summaryFacts}\n${args.rawText}` });
    const rawChunks = windowRawText(args.rawText);
    // The set-level hash stays a cheap dedupe key. When a resolver is wired it maps ids to stable
    // handles first; either way only the sha256 digest survives.
    const actorIds = args.actors.map((a) => a.id);
    const handles = this.deps.resolveParticipants
      ? this.deps.resolveParticipants(actorIds)
      : actorIds;
    const participantsHash = hashParticipants(handles);
    const participants = this.buildParticipants(args.actors);
    return {
      connectorId: PAPERCLIP_CONNECTOR_ID,
      kind: args.kind,
      derived,
      breadcrumb: {
        provider: PAPERCLIP_PROVIDER,
        externalId: args.externalId,
        // Omit a best-effort-failed permalink rather than emit an empty string (degrade honestly).
        ...(args.permalink ? { permalink: args.permalink } : {}),
      },
      occurredAt: args.occurredAt,
      ...(participantsHash ? { participantsHash } : {}),
      ...(participants ? { participants } : {}),
      rawChunks,
    };
  }

  private async readIssues(window?: ReadWindow): Promise<AppResult<ReadResult>> {
    // Honor the M3 window (Paperclip maps window.sinceCursor -> the serialized updatedAt watermark,
    // window.after -> the cold-start lower bound, window.limit -> a fetch cap). The transport drains
    // the issue list pages internally within the window, folds each issue's comments + document
    // revisions, and surfaces the activity-graph actors.
    const listed = await this.deps.client!.listTasks({ window });
    if (!listed.ok) return listed;
    const records: LakeRecord[] = [];
    for (const task of listed.data.items) {
      records.push(
        await this.assembleRecord({
          kind: "issue.item",
          externalId: task.externalId,
          occurredAt: task.occurredAt,
          rawText: task.rawText,
          summaryFacts: `Issue ${task.identifier} (status: ${task.status})`,
          permalink: task.permalink,
          // Prefer the rich actor edges; fall back to handle-only edges from participantHandles so an
          // older transport (or the existing fixtures) still emits a set-level participantsHash.
          actors:
            task.actors ??
            task.participantHandles.map((id) => ({ id, role: "PARTICIPANT" as ParticipantRole })),
        }),
      );
    }
    return ok({ records, ...(listed.data.nextCursor ? { nextCursor: listed.data.nextCursor } : {}) });
  }

  private async readRuns(window?: ReadWindow): Promise<AppResult<ReadResult>> {
    const listed = await this.deps.client!.listRuns({ window });
    if (!listed.ok) return listed;
    const records: LakeRecord[] = [];
    for (const run of listed.data.items) {
      records.push(
        await this.assembleRecord({
          kind: "agent.run",
          externalId: run.externalId,
          occurredAt: run.occurredAt,
          rawText: run.rawText,
          summaryFacts: run.summaryFacts,
          permalink: run.permalink,
          actors: run.actors,
        }),
      );
    }
    return ok({ records, ...(listed.data.nextCursor ? { nextCursor: listed.data.nextCursor } : {}) });
  }

  private async readDecisions(window?: ReadWindow): Promise<AppResult<ReadResult>> {
    const listed = await this.deps.client!.listDecisions({ window });
    if (!listed.ok) return listed;
    const records: LakeRecord[] = [];
    for (const decision of listed.data.items) {
      records.push(
        await this.assembleRecord({
          kind: "agent.decision",
          externalId: decision.externalId,
          occurredAt: decision.occurredAt,
          rawText: decision.rawText,
          summaryFacts: decision.summaryFacts,
          permalink: decision.permalink,
          actors: decision.actors,
        }),
      );
    }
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

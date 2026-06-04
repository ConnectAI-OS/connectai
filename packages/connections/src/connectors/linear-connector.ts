// LinearConnector: the connector-platform Linear source, an ISSUE_TRACKER_ITEM-kind connector. Read-only
// in MVP, API mechanism over Linear's sanctioned GraphQL API, authenticated by OAuth 2.0 (preferred)
// or a personal API key for internal smoke. Same DI shape as Gmail / Granola / Slack / Notion so it
// stays unit-testable without network: the live transport is injected as `client`.
//
// PRIVACY (database rules section 2): read() fetches issues with comments and project/cycle/team
// context, synthesizes derived text from that raw material, and DISCARDS the raw. The returned
// LakeRecord carries ONLY the synthesized text + a { provider: 'LINEAR', externalId: issueId,
// permalink } breadcrumb + a single opaque participantsHash over Linear user ids. Raw issue titles,
// descriptions, comments, labels, team/project/cycle names, user display names / emails, and per-comment
// ids never appear on a LakeRecord.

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

const LINEAR_CONNECTOR_ID = "linear";
const LINEAR_PROVIDER = "LINEAR";
// OAuth `read` is sufficient for issues, comments, projects, cycles, teams, states, and users visible
// to the authorizing account. API-key smoke uses the same capability model.
const LINEAR_DEFAULT_SCOPES = ["read"];

export interface LinearIssueContext {
  priority?: number | null;
  priorityLabel?: string | null;
  estimate?: number | null;
  stateType?: string | null;
  stateId?: string | null;
  projectId?: string | null;
  projectState?: string | null;
  cycleId?: string | null;
  cycleNumber?: number | null;
  teamId?: string | null;
  labelNames?: string[];
}

// A Linear issue reduced to what the connector needs. Raw fields are transient synthesizer input only
// and MUST NOT be returned durably. `participantHandles` are Linear user ids, hashed-and-discarded.
export interface LinearIssue {
  // The episode-unit id: Linear Issue.id. Identifier (for example ENG-123) is transient context only.
  externalId: string;
  identifier?: string | null;
  // createdAt or other issue anchor. read() uses updatedAt when present because the sync cursor is an
  // updated-at watermark.
  occurredAt: Date | null;
  updatedAt?: Date | null;
  rawTitle: string;
  rawDescription?: string | null;
  rawComments: string[];
  rawContext: LinearIssueContext;
  participantHandles: string[];
  permalink: string;
}

// The provider client the live factory injects (the GraphQL transport). It honors the window
// (window.sinceCursor / window.after -> the updatedAt lower bound) and returns the max updatedAt
// observed serialized as nextCursor.
export interface LinearClient {
  listIssues(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: LinearIssue[]; nextCursor?: string }>
  >;
  // A cheap liveness + token-validity probe (viewer { id }). A 401 / invalid token is ACTION_REQUIRED;
  // a transient 5xx / network fault is ERROR.
  viewer(): Promise<AppResult<string>>;
}

// raw -> derived. The ONLY code that sees raw issue/comment/context text; its output is the only thing
// that reaches a LakeRecord. The default never echoes raw text, so even before the real synthesizer is
// wired the boundary stays body-free. The live ingest path injects the local-model synthesizer.
export type LinearSynthesize = (input: {
  title: string;
  description?: string | null;
  comments: readonly string[];
  context: LinearIssueContext;
}) => string | Promise<string>;

const defaultSynthesize: LinearSynthesize = ({ comments, context }) => {
  const priority =
    typeof context.priority === "number" && context.priority > 0
      ? `priority ${context.priority}`
      : "unprioritized";
  const workflow = context.stateType ? `${context.stateType} workflow` : "workflow state unknown";
  return `Linear issue (${priority}, ${workflow}) with ${comments.length} comment(s).`;
};

// Optional resolver from a Linear user id to a stable handle for hashing. When omitted the connector
// hashes the raw Linear user ids directly (still opaque after hashParticipants()). Either way only the
// single sha256 digest survives.
export type LinearParticipantsResolver = (userIds: string[]) => string[];

export type LinearConnectorDeps = {
  client?: LinearClient;
  synthesize?: LinearSynthesize;
  resolveParticipants?: LinearParticipantsResolver;
  // The granted OAuth scopes recorded on the connection session, surfaced via capabilities().scopes.
  // Defaults to the MVP required-read set when omitted.
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "LINEAR_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class LinearConnector implements Connector {
  constructor(private readonly deps: LinearConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: LINEAR_CONNECTOR_ID,
      provider: LINEAR_PROVIDER,
      reads: ["issue.item"],
      // Read-only in MVP. Write scopes/actions such as comments:create are deferred.
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...LINEAR_DEFAULT_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "issue.item") {
      return err({
        code: "LINEAR_READ_KIND_UNSUPPORTED",
        message: `LinearConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Linear read");

    // Honor the window (window.sinceCursor / window.after -> the updatedAt lower bound). The transport
    // drains the GraphQL pages internally within the window.
    const listed = await this.deps.client.listIssues({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const resolveParticipants = this.deps.resolveParticipants;
    const records: LakeRecord[] = [];

    for (const issue of listed.data.items) {
      // SYNTHESIZE-AND-DISCARD: raw title / description / comments / labels live only inside this
      // iteration; they are passed to the synthesizer and go out of scope. They are NEVER placed on the
      // LakeRecord.
      const derived = await synthesize({
        title: issue.rawTitle,
        description: issue.rawDescription ?? null,
        comments: issue.rawComments,
        context: issue.rawContext,
      });
      const handles = resolveParticipants
        ? resolveParticipants(issue.participantHandles)
        : issue.participantHandles;
      const participantsHash = hashParticipants(handles);

      records.push({
        connectorId: LINEAR_CONNECTOR_ID,
        kind: "issue.item",
        derived,
        breadcrumb: {
          provider: LINEAR_PROVIDER,
          externalId: issue.externalId,
          // Omit a best-effort-failed permalink rather than emit an empty string.
          ...(issue.permalink ? { permalink: issue.permalink } : {}),
        },
        occurredAt: issue.updatedAt ?? issue.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    // Linear is read-only in MVP: it has no act capabilities. Reject every action kind.
    return err({
      code: "LINEAR_ACT_UNSUPPORTED",
      message: `LinearConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Linear health check");
    // viewer { id } is the canonical liveness probe. A 401 / revoked token / missing read scope is the
    // re-auth signal mapped to ACTION_REQUIRED; transient provider/network faults map to ERROR.
    const probe = await this.deps.client.viewer();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    const isReauth =
      code === "LINEAR_UNAUTHORIZED" ||
      code === "LINEAR_FORBIDDEN" ||
      code === "LINEAR_SCOPE_MISSING";
    if (isReauth) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Linear auth check failed (${code}); re-authorize the connection.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Linear auth check error (${code}).`,
    });
  }
}

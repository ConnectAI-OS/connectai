// GitHubConnector: the connector-platform GitHub source. Read-only in MVP, API
// mechanism over GitHub REST, authenticated by GitHub App installation tokens.
// Same DI shape as Slack and Notion: the live transport is injected as `client`.
//
// PRIVACY (GOVERNED-RAW, database rules section 2): read() fetches GitHub issues
// and pull requests. The human-readable text (issue/PR title + body, plus any
// comment/review bodies the transport carries) feeds the synthesizer AND the
// durable rawChunks substrate (allowed durable: chunked raw provider content),
// token-windowed via the shared windowRawText. Raw lives ONLY on rawChunks.
// Every NON-rawChunks field stays derived/handle-only: derived is synthesized,
// the breadcrumb is { provider, externalId } (permalink omitted), and a single
// opaque participantsHash digests GitHub node ids. Raw titles, bodies, comments,
// review text, author logins, display names, emails, and per-item provider ids
// never appear on any NON-rawChunks field.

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

const GITHUB_CONNECTOR_ID = "github";
const GITHUB_PROVIDER = "GITHUB";
export const GITHUB_REQUIRED_PERMISSIONS = [
  "metadata:read",
  "issues:read",
  "pull_requests:read",
] as const;

export type GitHubIssueItemType = "issue" | "pull_request";

export interface GitHubIssueItemSignals {
  itemType: GitHubIssueItemType;
  state: "open" | "closed" | "merged" | "draft" | "unknown";
  prioritySignal: "none" | "low" | "medium" | "high" | "urgent";
  blockerSignal: "blocked" | "not_blocked" | "unknown";
  staleSignal: "stale" | "recent" | "unknown";
  commentCount: number;
  reviewCommentCount: number;
  requestedReviewerCount: number;
  labelCount: number;
  commitCount: number;
  changedFileCount: number;
  additionCount: number;
  deletionCount: number;
}

export interface GitHubIssueItem {
  // The provider episode-unit id. Prefer GitHub's node_id, which is opaque and
  // stable across REST and GraphQL.
  externalId: string;
  occurredAt: Date | null;
  updatedAt: Date | null;
  // The human-readable text the connector holds for this item: issue/PR title +
  // body (and any comment/review bodies the transport carries). Under governed-raw
  // this is token-windowed onto the LakeRecord rawChunks substrate (database rules
  // section 2). It is carried verbatim ONLY on rawChunks, never on a NON-rawChunks
  // field. Pure ids/sha/status-only fields are excluded from this text.
  rawText: string;
  // GitHub node ids or numeric ids only. These feed hashParticipants() and are
  // discarded before returning.
  participantHandles: string[];
  permalink: string;
  signals: GitHubIssueItemSignals;
}

export interface GitHubClient {
  listItems(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: GitHubIssueItem[]; nextCursor?: string }>
  >;
  probe(): Promise<AppResult<string>>;
}

export type GitHubSynthesize = (input: {
  signals: GitHubIssueItemSignals;
}) => string | Promise<string>;

const defaultSynthesize: GitHubSynthesize = ({ signals }) => {
  const typeLabel = signals.itemType === "pull_request" ? "pull request" : "issue";
  const reviewLoad =
    signals.reviewCommentCount + signals.requestedReviewerCount;
  const changeSize =
    signals.itemType === "pull_request"
      ? `, ${signals.commitCount} commit(s), ${signals.changedFileCount} changed file(s), ${signals.additionCount} addition(s), ${signals.deletionCount} deletion(s)`
      : "";
  return `GitHub ${typeLabel} is ${signals.state} with priority ${signals.prioritySignal}, blocker signal ${signals.blockerSignal}, freshness ${signals.staleSignal}, ${signals.labelCount} label signal(s), ${signals.commentCount} discussion comment(s), ${reviewLoad} review signal(s)${changeSize}.`;
};

export type GitHubConnectorDeps = {
  client?: GitHubClient;
  synthesize?: GitHubSynthesize;
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "GITHUB_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class GitHubConnector implements Connector {
  constructor(private readonly deps: GitHubConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: GITHUB_CONNECTOR_ID,
      provider: GITHUB_PROVIDER,
      reads: ["issue.item"],
      actions: [],
      scopes: this.deps.scopes
        ? [...this.deps.scopes]
        : [...GITHUB_REQUIRED_PERMISSIONS],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "issue.item") {
      return err({
        code: "GITHUB_READ_KIND_UNSUPPORTED",
        message: `GitHubConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("GitHub read");

    const listed = await this.deps.client.listItems({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const item of listed.data.items) {
      // The derived line is synthesized from reduced signals only, never the raw
      // text. The raw issue/PR title + body (+ comment/review bodies the transport
      // carries) is token-windowed onto rawChunks below (GOVERNED-RAW, database
      // rules section 2, allowed durable: chunked raw provider content) and stays
      // OFF every NON-rawChunks field. Omitted when the item has no raw text.
      const derived = await synthesize({
        signals: item.signals,
      });
      const rawChunks = windowRawText(item.rawText);
      const participantsHash = hashParticipants(item.participantHandles);

      records.push({
        connectorId: GITHUB_CONNECTOR_ID,
        kind: "issue.item",
        derived,
        breadcrumb: {
          provider: GITHUB_PROVIDER,
          externalId: item.externalId,
        },
        occurredAt: item.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        messageCount: Math.max(1, item.signals.commentCount),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "GITHUB_ACT_UNSUPPORTED",
      message: `GitHubConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("GitHub health check");
    const probe = await this.deps.client.probe();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    const isReauth =
      code === "GITHUB_UNAUTHORIZED" ||
      code === "GITHUB_FORBIDDEN" ||
      code === "GITHUB_INSTALLATION_NOT_FOUND";
    if (isReauth) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `GitHub installation check failed (${code}); reconnect the installation.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `GitHub health check error (${code}).`,
    });
  }
}

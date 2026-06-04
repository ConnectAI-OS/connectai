// JiraConnector: read-only issue tracker source. API mechanism over Atlassian Jira Cloud REST APIs,
// authenticated by OAuth 2.0 3LO. Same DI shape as the shipped Slack and Notion connectors so it
// stays unit-testable without network.
//
// PRIVACY: read() fetches each issue with comment and epic context, synthesizes derived work item
// facts, and discards the raw. Returned LakeRecords carry only derived text, a JIRA breadcrumb, an
// external issue id/key, timestamps, and one opaque participantsHash over Atlassian account ids.
// Jira summaries, descriptions, ADF text, comment bodies, user display names, usernames, emails, and
// snippets never appear on a LakeRecord.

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

const JIRA_CONNECTOR_ID = "jira";
const JIRA_PROVIDER = "JIRA";

export const JIRA_DEFAULT_SCOPES = [
  "offline_access",
  "read:issue-details:jira",
  "read:comment:jira",
  "read:comment.property:jira",
  "read:project:jira",
  "read:project-role:jira",
  "read:group:jira",
  "read:field.default-value:jira",
  "read:field.option:jira",
  "read:field:jira",
  "read:board-scope:jira-software",
  "read:sprint:jira-software",
  "read:epic:jira-software",
  "read:jql:jira",
] as const;

export type JiraStatusCategory = "TODO" | "IN_PROGRESS" | "DONE" | "UNKNOWN";
export type JiraPriorityBand = "BLOCKER" | "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";
export type JiraSprintState = "ACTIVE" | "FUTURE" | "CLOSED" | "UNKNOWN";

export interface JiraIssueFacts {
  statusCategory: JiraStatusCategory;
  priorityBand: JiraPriorityBand;
  blocker: boolean;
  sprintState?: JiraSprintState;
  epicExternalId?: string;
  commentCount: number;
  issueType?: "EPIC" | "STORY" | "TASK" | "BUG" | "SUBTASK" | "OTHER";
}

export interface JiraIssue {
  externalId: string;
  issueKey: string;
  occurredAt: Date | null;
  rawText: string;
  participantHandles: string[];
  permalink: string;
  facts: JiraIssueFacts;
}

export interface JiraClient {
  listIssues(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: JiraIssue[]; nextCursor?: string }>
  >;
  getMyself(): Promise<AppResult<string>>;
}

export type JiraSynthesize = (input: {
  issueKey: string;
  rawText: string;
  facts: JiraIssueFacts;
}) => string | Promise<string>;

const defaultSynthesize: JiraSynthesize = ({ issueKey, facts }) => {
  const parts = [
    `Jira issue ${issueKey} has status category ${facts.statusCategory}.`,
    `Priority band ${facts.priorityBand}.`,
    facts.blocker ? "Blocker signal present." : "No blocker signal present.",
    `Comment count ${facts.commentCount}.`,
  ];
  if (facts.sprintState) parts.push(`Sprint state ${facts.sprintState}.`);
  if (facts.epicExternalId) parts.push(`Epic context ${facts.epicExternalId}.`);
  if (facts.issueType) parts.push(`Issue type ${facts.issueType}.`);
  return parts.join(" ");
};

export type JiraParticipantsResolver = (accountIds: string[]) => string[];

export type JiraConnectorDeps = {
  client?: JiraClient;
  synthesize?: JiraSynthesize;
  resolveParticipants?: JiraParticipantsResolver;
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "JIRA_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class JiraConnector implements Connector {
  constructor(private readonly deps: JiraConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: JIRA_CONNECTOR_ID,
      provider: JIRA_PROVIDER,
      reads: ["issue.item"],
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...JIRA_DEFAULT_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "issue.item") {
      return err({
        code: "JIRA_READ_KIND_UNSUPPORTED",
        message: `JiraConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Jira read");

    const listed = await this.deps.client.listIssues({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const resolveParticipants = this.deps.resolveParticipants;
    const records: LakeRecord[] = [];

    for (const issue of listed.data.items) {
      const derived = await synthesize({
        issueKey: issue.issueKey,
        rawText: issue.rawText,
        facts: issue.facts,
      });
      const handles = resolveParticipants
        ? resolveParticipants(issue.participantHandles)
        : issue.participantHandles;
      const participantsHash = hashParticipants(handles);

      records.push({
        connectorId: JIRA_CONNECTOR_ID,
        kind: "issue.item",
        derived,
        breadcrumb: {
          provider: JIRA_PROVIDER,
          externalId: issue.externalId,
          ...(issue.permalink ? { permalink: issue.permalink } : {}),
        },
        occurredAt: issue.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "JIRA_ACT_UNSUPPORTED",
      message: `JiraConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Jira health check");
    const probe = await this.deps.client.getMyself();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    const isReauth =
      code === "JIRA_UNAUTHORIZED" ||
      code === "JIRA_FORBIDDEN" ||
      code === "JIRA_MISSING_SCOPE";
    if (isReauth) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Jira auth check failed (${code}); re-authorize the connection.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Jira auth check error (${code}).`,
    });
  }
}

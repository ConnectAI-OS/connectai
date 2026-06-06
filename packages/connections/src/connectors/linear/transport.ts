// The live LinearClient over Linear's GraphQL API (https://api.linear.app/graphql). The OAuth access
// token is injected by the live factory (read/refreshed from the vault); this transport never reads the
// vault and never logs the token. It honors the window (window.sinceCursor / window.after -> the
// updatedAt lower bound, window.limit -> a per-call record cap) and returns the max updatedAt observed
// serialized as nextCursor.
//
// Enumerate issues -> fetch comments if needed: query issues(orderBy: updatedAt) with updatedAt
// filters, then each issue carries raw title / description / comments / labels and opaque entity ids
// for the connector to synthesize-and-discard. Names and emails are intentionally not queried.
//
// RATE LIMITS (Linear docs): OAuth apps have request and complexity budgets, default pagination is 50,
// and Linear explicitly discourages heavy polling. The production activation plan prefers webhooks for
// recent updates; this polling transport is bounded by read windows and page limits.
//
// PRIVACY: the transport returns LinearIssue raw fields for the connector to synthesize-and-discard,
// plus Linear user ids for hashing. Nothing here writes a durable row; raw text never leaves the
// connector's read() iteration.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type { LinearClient, LinearIssue } from "../linear-connector.js";

const LINEAR_GRAPHQL_ENDPOINT = "https://api.linear.app/graphql";
const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_COMMENT_PAGE_SIZE = 50;
const DEFAULT_LABEL_PAGE_SIZE = 25;

const ISSUES_QUERY = `
  query ConnectAILinearIssues($first: Int!, $after: String, $filter: IssueFilter) {
    issues(first: $first, after: $after, filter: $filter, includeArchived: false, orderBy: updatedAt) {
      nodes {
        id
        identifier
        title
        description
        createdAt
        updatedAt
        url
        priority
        priorityLabel
        estimate
        creator { id }
        assignee { id }
        team { id }
        state { id type }
        project { id status { type } }
        cycle { id number }
        labels(first: ${DEFAULT_LABEL_PAGE_SIZE}) { nodes { name } }
        comments(first: ${DEFAULT_COMMENT_PAGE_SIZE}) {
          nodes {
            body
            user { id }
            externalUser { id }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const ISSUE_COMMENTS_QUERY = `
  query ConnectAILinearIssueComments($id: String!, $first: Int!, $after: String) {
    issue(id: $id) {
      comments(first: $first, after: $after) {
        nodes {
          body
          user { id }
          externalUser { id }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

const VIEWER_QUERY = `
  query ConnectAILinearViewer {
    viewer { id }
  }
`;

type Fetcher = typeof fetch;

type GraphQLResponse<T> = {
  data?: T;
  errors?: Array<{ message?: string; extensions?: { code?: string } }>;
};

type LinearPageInfo = {
  hasNextPage?: boolean;
  endCursor?: string | null;
};

type LinearCommentNode = {
  body?: unknown;
  user?: { id?: unknown } | null;
  externalUser?: { id?: unknown } | null;
};

type LinearIssueNode = {
  id?: unknown;
  identifier?: unknown;
  title?: unknown;
  description?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  url?: unknown;
  priority?: unknown;
  priorityLabel?: unknown;
  estimate?: unknown;
  creator?: { id?: unknown } | null;
  assignee?: { id?: unknown } | null;
  team?: { id?: unknown } | null;
  state?: { id?: unknown; type?: unknown } | null;
  project?: { id?: unknown; status?: { type?: unknown } | null } | null;
  cycle?: { id?: unknown; number?: unknown } | null;
  labels?: { nodes?: Array<{ name?: unknown }> } | null;
  comments?: { nodes?: LinearCommentNode[]; pageInfo?: LinearPageInfo } | null;
};

type IssuesQueryData = {
  issues?: {
    nodes?: LinearIssueNode[];
    pageInfo?: LinearPageInfo;
  };
};

type IssueCommentsQueryData = {
  issue?: {
    comments?: {
      nodes?: LinearCommentNode[];
      pageInfo?: LinearPageInfo;
    };
  } | null;
};

type ViewerQueryData = {
  viewer?: { id?: unknown } | null;
};

export interface LinearTransportOptions {
  // Defaults to OAuth bearer auth. Personal API keys for internal smoke use the raw Authorization
  // header value documented by Linear.
  authMode?: "oauth" | "api_key";
  pageSize?: number;
  commentPageSize?: number;
  apiBase?: string;
}

function authHeaders(token: string, authMode: "oauth" | "api_key"): Record<string, string> {
  return {
    authorization: authMode === "oauth" ? `Bearer ${token}` : token,
    "content-type": "application/json",
    accept: "application/json",
  };
}

function stableError(
  code: string,
  message: string,
  statusHint = 502,
): AppResult<never> {
  return err({ code, message, statusHint });
}

function classifyError(status: number, graphCode: string | undefined, message = ""): string {
  const normalized = `${graphCode ?? ""} ${message}`.toLowerCase();
  if (status === 401 || normalized.includes("unauthorized") || normalized.includes("invalid token")) {
    return "LINEAR_UNAUTHORIZED";
  }
  if (status === 403 || normalized.includes("forbidden")) return "LINEAR_FORBIDDEN";
  if (normalized.includes("scope")) return "LINEAR_SCOPE_MISSING";
  if (status === 429 || graphCode === "RATELIMITED") return "LINEAR_RATELIMITED";
  return "LINEAR_PROVIDER_ERROR";
}

function statusHintForCode(code: string, fallback: number): number {
  if (code === "LINEAR_RATELIMITED") return 429;
  if (code === "LINEAR_UNAUTHORIZED") return 401;
  if (code === "LINEAR_FORBIDDEN" || code === "LINEAR_SCOPE_MISSING") return 403;
  return fallback;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function parseCursorDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

function addHandle(handles: Set<string>, value: unknown): void {
  if (typeof value === "string" && value.length > 0) handles.add(value);
}

function extractCommentBodies(nodes: LinearCommentNode[]): string[] {
  return nodes.map((node) => text(node.body)).filter((body) => body.length > 0);
}

function collectCommentHandles(handles: Set<string>, nodes: LinearCommentNode[]): void {
  for (const node of nodes) {
    addHandle(handles, node.user?.id);
    addHandle(handles, node.externalUser?.id);
  }
}

function buildIssueFilter(window: ReadWindow | undefined): Record<string, unknown> | undefined {
  const updatedAt: Record<string, string> = {};
  const since = parseCursorDate(window?.sinceCursor);
  if (since) {
    updatedAt["gt"] = since.toISOString();
  } else if (window?.after) {
    updatedAt["gte"] = window.after.toISOString();
  }
  if (window?.before) updatedAt["lte"] = window.before.toISOString();
  return Object.keys(updatedAt).length > 0 ? { updatedAt } : undefined;
}

function pageLimit(value: number | undefined, fallback: number): number {
  return value && value > 0 ? Math.min(value, fallback) : fallback;
}

function mapIssueNode(node: LinearIssueNode, comments: LinearCommentNode[]): LinearIssue | null {
  const externalId = text(node.id);
  if (!externalId) return null;
  const handles = new Set<string>();
  addHandle(handles, node.creator?.id);
  addHandle(handles, node.assignee?.id);
  collectCommentHandles(handles, comments);

  const labelNames = Array.isArray(node.labels?.nodes)
    ? node.labels.nodes.map((label) => text(label.name)).filter(Boolean)
    : [];

  return {
    externalId,
    identifier: nullableText(node.identifier),
    occurredAt: parseDate(node.createdAt),
    updatedAt: parseDate(node.updatedAt),
    rawTitle: text(node.title),
    rawDescription: nullableText(node.description),
    rawComments: extractCommentBodies(comments),
    rawContext: {
      priority: numberOrNull(node.priority),
      priorityLabel: nullableText(node.priorityLabel),
      estimate: numberOrNull(node.estimate),
      stateType: nullableText(node.state?.type),
      stateId: nullableText(node.state?.id),
      projectId: nullableText(node.project?.id),
      projectState: nullableText(node.project?.status?.type),
      cycleId: nullableText(node.cycle?.id),
      cycleNumber: numberOrNull(node.cycle?.number),
      teamId: nullableText(node.team?.id),
      labelNames,
    },
    participantHandles: Array.from(handles),
    permalink: text(node.url),
  };
}

export function createLinearTransport(args: {
  accessToken: string;
  fetcher?: Fetcher;
  options?: LinearTransportOptions;
}): LinearClient {
  const fetcher = args.fetcher ?? fetch;
  const apiBase = args.options?.apiBase ?? LINEAR_GRAPHQL_ENDPOINT;
  const authMode = args.options?.authMode ?? "oauth";
  const pageSize = pageLimit(args.options?.pageSize, DEFAULT_PAGE_SIZE);
  const commentPageSize = pageLimit(args.options?.commentPageSize, DEFAULT_COMMENT_PAGE_SIZE);

  async function callGraphQL<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<AppResult<T>> {
    let response: Response;
    try {
      response = await fetcher(apiBase, {
        method: "POST",
        headers: authHeaders(args.accessToken, authMode),
        body: JSON.stringify({ query, variables }),
      });
    } catch (cause) {
      return stableError(
        "LINEAR_PROVIDER_ERROR",
        cause instanceof Error ? cause.message : "Linear GraphQL fetch failed",
      );
    }

    let parsed: GraphQLResponse<T>;
    try {
      parsed = (await response.json()) as GraphQLResponse<T>;
    } catch (cause) {
      return stableError(
        "LINEAR_PROVIDER_ERROR",
        cause instanceof Error ? cause.message : "Linear GraphQL response was not JSON",
        response.status,
      );
    }

    const firstError = parsed.errors?.[0];
    if (!response.ok || firstError) {
      const code = classifyError(
        response.status,
        firstError?.extensions?.code,
        firstError?.message,
      );
      return stableError(
        code,
        `Linear GraphQL failed (${firstError?.extensions?.code ?? firstError?.message ?? `HTTP ${response.status}`})`,
        statusHintForCode(code, response.status),
      );
    }

    if (!parsed.data) {
      return stableError("LINEAR_PROVIDER_ERROR", "Linear GraphQL response was missing data");
    }
    return ok(parsed.data);
  }

  async function readRemainingComments(
    issueId: string,
    firstPage: { nodes?: LinearCommentNode[]; pageInfo?: LinearPageInfo } | null | undefined,
  ): Promise<AppResult<LinearCommentNode[]>> {
    const comments: LinearCommentNode[] = Array.isArray(firstPage?.nodes) ? [...firstPage.nodes] : [];
    let pageInfo = firstPage?.pageInfo;
    let cursor = typeof pageInfo?.endCursor === "string" ? pageInfo.endCursor : undefined;

    while (pageInfo?.hasNextPage === true && cursor) {
      const data = await callGraphQL<IssueCommentsQueryData>(ISSUE_COMMENTS_QUERY, {
        id: issueId,
        first: commentPageSize,
        after: cursor,
      });
      if (!data.ok) return data;
      const next = data.data.issue?.comments;
      if (Array.isArray(next?.nodes)) comments.push(...next.nodes);
      pageInfo = next?.pageInfo;
      cursor = typeof pageInfo?.endCursor === "string" ? pageInfo.endCursor : undefined;
    }

    return ok(comments);
  }

  return {
    async viewer(): Promise<AppResult<string>> {
      const data = await callGraphQL<ViewerQueryData>(VIEWER_QUERY, {});
      if (!data.ok) return data;
      const viewerId = text(data.data.viewer?.id);
      return ok(viewerId || "linear-viewer");
    },

    async listIssues({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: LinearIssue[]; nextCursor?: string }>> {
      const filter = buildIssueFilter(window);
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;
      const cursorDate = parseCursorDate(window?.sinceCursor);
      const afterDate = window?.after;
      let watermark: Date | undefined = cursorDate ?? afterDate;
      let cursor: string | undefined;
      const items: LinearIssue[] = [];

      for (;;) {
        const remaining = cap ? Math.max(0, cap - items.length) : undefined;
        if (remaining === 0) break;
        const first = remaining ? Math.min(pageSize, remaining) : pageSize;
        const data = await callGraphQL<IssuesQueryData>(ISSUES_QUERY, {
          first,
          after: cursor ?? null,
          filter: filter ?? null,
        });
        if (!data.ok) return data;

        const nodes = Array.isArray(data.data.issues?.nodes) ? data.data.issues.nodes : [];
        for (const node of nodes) {
          const issueId = text(node.id);
          if (!issueId) continue;
          const comments = await readRemainingComments(issueId, node.comments);
          if (!comments.ok) return comments;
          const issue = mapIssueNode(node, comments.data);
          if (!issue) continue;
          items.push(issue);
          if (issue.updatedAt && (!watermark || issue.updatedAt.getTime() > watermark.getTime())) {
            watermark = issue.updatedAt;
          }
          if (cap && items.length >= cap) break;
        }

        const pageInfo = data.data.issues?.pageInfo;
        const nextCursor = typeof pageInfo?.endCursor === "string" ? pageInfo.endCursor : undefined;
        if (pageInfo?.hasNextPage !== true || !nextCursor || (cap && items.length >= cap)) break;
        cursor = nextCursor;
      }

      const nextCursor = watermark ? watermark.toISOString() : undefined;
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}

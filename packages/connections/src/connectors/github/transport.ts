// Live GitHubClient over GitHub REST. The client receives a token provider that
// mints a short-lived GitHub App installation token from the platform App
// secret. The transport itself never reads the vault and never logs tokens.
//
// Enumerate -> issues -> pulls: GitHub App credentials use GET
// /installation/repositories, while OAuth App user tokens use GET /user/repos.
// GET /repos/{owner}/{repo}/issues reads issues, and GET
// /repos/{owner}/{repo}/pulls reads pull requests. PR diffs, review bodies,
// code snippets, and commit messages are not fetched. The transport assembles
// each item's human-readable raw text (issue/PR title + body) into the
// GitHubIssueItem.rawText field; under GOVERNED-RAW (database rules section 2,
// allowed durable: chunked raw provider content) the connector token-windows
// that text onto the LakeRecord rawChunks substrate. rawText carries raw ONLY
// for that rawChunks path; the derived signal line stays metadata-only.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type {
  GitHubClient,
  GitHubIssueItem,
  GitHubIssueItemSignals,
} from "../github-connector.js";
import {
  DEFAULT_GITHUB_API_VERSION,
  GITHUB_API_BASE,
} from "./app-auth.js";

type Fetcher = typeof fetch;

interface GitHubTransportOptions {
  apiBase?: string;
  apiVersion?: string;
  pageLimit?: number;
  maxRepositories?: number;
  repositorySource?: "installation" | "user";
}

interface GitHubRepo {
  id?: number;
  node_id?: string;
  full_name?: string;
  archived?: boolean;
  disabled?: boolean;
}

interface GitHubActor {
  id?: number;
  node_id?: string;
  login?: string;
}

interface GitHubIssueResponse {
  id?: number;
  node_id?: string;
  number?: number;
  state?: string;
  title?: string | null;
  body?: string | null;
  html_url?: string;
  created_at?: string | null;
  updated_at?: string | null;
  closed_at?: string | null;
  comments?: number;
  labels?: unknown[];
  user?: GitHubActor | null;
  assignees?: GitHubActor[];
  pull_request?: unknown;
}

interface GitHubPullResponse {
  id?: number;
  node_id?: string;
  number?: number;
  state?: string;
  title?: string | null;
  body?: string | null;
  html_url?: string;
  created_at?: string | null;
  updated_at?: string | null;
  closed_at?: string | null;
  merged_at?: string | null;
  draft?: boolean;
  comments?: number;
  review_comments?: number;
  commits?: number;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  user?: GitHubActor | null;
  assignees?: GitHubActor[];
  requested_reviewers?: GitHubActor[];
  labels?: unknown[];
}

function authHeaders(token: string, apiVersion: string): Record<string, string> {
  return {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": apiVersion,
  };
}

function classify(status: number, headers?: Headers, body?: unknown): string {
  if (status === 401) return "GITHUB_UNAUTHORIZED";
  const message =
    body && typeof body === "object"
      ? String((body as Record<string, unknown>)["message"] ?? "")
      : typeof body === "string"
        ? body
        : "";
  const rateLimited =
    status === 429 ||
    headers?.get("retry-after") !== null ||
    headers?.get("x-ratelimit-remaining") === "0" ||
    /rate limit|secondary rate|retry later/i.test(message);
  if (rateLimited) {
    return "GITHUB_RATE_LIMITED";
  }
  if (status === 403) return "GITHUB_FORBIDDEN";
  if (status === 404) return "GITHUB_INSTALLATION_NOT_FOUND";
  return "GITHUB_PROVIDER_ERROR";
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dateFromCursor(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

interface ParsedCursor {
  since: Date | undefined;
  highWatermark: Date | undefined;
  seenIds: Set<string>;
}

function parseCursor(window: ReadWindow | undefined): ParsedCursor {
  const raw = window?.sinceCursor;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as {
        v?: unknown;
        since?: unknown;
        highWatermark?: unknown;
        seenIds?: unknown;
      };
      if (parsed && parsed.v === 1) {
        const since =
          typeof parsed.since === "string"
            ? dateFromCursor(parsed.since)
            : undefined;
        const highWatermark =
          typeof parsed.highWatermark === "string"
            ? dateFromCursor(parsed.highWatermark)
            : undefined;
        const seenIds = Array.isArray(parsed.seenIds)
          ? new Set(parsed.seenIds.filter((id): id is string => typeof id === "string"))
          : new Set<string>();
        return { since, highWatermark, seenIds };
      }
    } catch {
      // Fall through to the legacy ISO cursor shape.
    }
    return {
      since: dateFromCursor(raw),
      highWatermark: dateFromCursor(raw),
      seenIds: new Set<string>(),
    };
  }
  return {
    since: window?.after,
    highWatermark: undefined,
    seenIds: new Set<string>(),
  };
}

function serializeCursor(args: {
  since: Date | undefined;
  highWatermark: Date | undefined;
  seenIds: Set<string>;
}): string {
  return JSON.stringify({
    v: 1,
    since: args.since ? args.since.toISOString() : null,
    highWatermark: args.highWatermark ? args.highWatermark.toISOString() : null,
    seenIds: [...args.seenIds].sort(),
  });
}

function isAfterLower(updatedAt: Date | null, lower: Date | undefined): boolean {
  if (!lower || !updatedAt) return true;
  return updatedAt.getTime() > lower.getTime();
}

function isBeforeUpper(updatedAt: Date | null, upper: Date | undefined): boolean {
  if (!upper || !updatedAt) return true;
  return updatedAt.getTime() <= upper.getTime();
}

function includeInWindow(
  item: GitHubIssueItem,
  cursor: ParsedCursor,
  upper: Date | undefined,
): boolean {
  if (!isAfterLower(item.updatedAt, cursor.since)) return false;
  if (!isBeforeUpper(item.updatedAt, upper)) return false;
  if (cursor.seenIds.has(item.externalId)) return false;
  return true;
}

function maxDate(...dates: Array<Date | null | undefined>): Date | undefined {
  let max: Date | undefined;
  for (const date of dates) {
    if (!date) continue;
    if (!max || date.getTime() > max.getTime()) max = date;
  }
  return max;
}

function hasNext(linkHeader: string | null): boolean {
  return Boolean(linkHeader && /rel="next"/.test(linkHeader));
}

function actorHandle(actor: GitHubActor | null | undefined): string | undefined {
  if (!actor) return undefined;
  if (typeof actor.node_id === "string" && actor.node_id) return actor.node_id;
  if (typeof actor.id === "number") return `github-user:${actor.id}`;
  if (typeof actor.login === "string" && actor.login) return `github-login:${actor.login}`;
  return undefined;
}

function collectHandles(
  ...groups: Array<GitHubActor | null | undefined | GitHubActor[] | undefined>
): string[] {
  const handles = new Set<string>();
  for (const group of groups) {
    const actors = Array.isArray(group) ? group : [group];
    for (const actor of actors) {
      const handle = actorHandle(actor);
      if (handle) handles.add(handle);
    }
  }
  return [...handles];
}

function repoPath(repo: GitHubRepo): string | undefined {
  return typeof repo.full_name === "string" && repo.full_name.includes("/")
    ? repo.full_name
    : undefined;
}

function repoApiPath(path: string): string {
  return path.split("/").map((part) => encodeURIComponent(part)).join("/");
}

function repoRef(repo: GitHubRepo): string {
  if (typeof repo.node_id === "string" && repo.node_id) return repo.node_id;
  if (typeof repo.id === "number") return `github-repo:${repo.id}`;
  return "github-repo:unknown";
}

function itemExternalId(repo: GitHubRepo, type: "issue" | "pull_request", item: {
  id?: number;
  node_id?: string;
  number?: number;
}): string {
  if (typeof item.node_id === "string" && item.node_id) return item.node_id;
  if (typeof item.id === "number") return `github-item:${item.id}`;
  return `${repoRef(repo)}:${type}:${item.number ?? "unknown"}`;
}

function rawText(title: string | null | undefined, body: string | null | undefined): string {
  return [title, body].filter((v): v is string => typeof v === "string" && v.length > 0).join("\n");
}

function issueToItem(repo: GitHubRepo, issue: GitHubIssueResponse): GitHubIssueItem {
  const updatedAt = parseDate(issue.updated_at);
  const occurredAt = updatedAt ?? parseDate(issue.closed_at) ?? parseDate(issue.created_at);
  const commentCount = typeof issue.comments === "number" ? issue.comments : 0;
  const signals: GitHubIssueItemSignals = {
    itemType: "issue",
    state: issue.state === "closed" ? "closed" : issue.state === "open" ? "open" : "unknown",
    prioritySignal: "none",
    blockerSignal: "unknown",
    staleSignal: "unknown",
    commentCount,
    reviewCommentCount: 0,
    requestedReviewerCount: 0,
    labelCount: Array.isArray(issue.labels) ? issue.labels.length : 0,
    commitCount: 0,
    changedFileCount: 0,
    additionCount: 0,
    deletionCount: 0,
  };
  return {
    externalId: itemExternalId(repo, "issue", issue),
    occurredAt,
    updatedAt,
    rawText: rawText(issue.title, issue.body),
    participantHandles: collectHandles(issue.user, issue.assignees),
    permalink: issue.html_url ?? "",
    signals,
  };
}

function pullToItem(repo: GitHubRepo, pull: GitHubPullResponse): GitHubIssueItem {
  const updatedAt = parseDate(pull.updated_at);
  const occurredAt =
    parseDate(pull.merged_at) ??
    parseDate(pull.closed_at) ??
    updatedAt ??
    parseDate(pull.created_at);
  const state =
    pull.draft === true
      ? "draft"
      : pull.merged_at
        ? "merged"
        : pull.state === "closed"
          ? "closed"
          : pull.state === "open"
            ? "open"
            : "unknown";
  const signals: GitHubIssueItemSignals = {
    itemType: "pull_request",
    state,
    prioritySignal: "none",
    blockerSignal: "unknown",
    staleSignal: "unknown",
    commentCount: typeof pull.comments === "number" ? pull.comments : 0,
    reviewCommentCount: typeof pull.review_comments === "number" ? pull.review_comments : 0,
    requestedReviewerCount: Array.isArray(pull.requested_reviewers)
      ? pull.requested_reviewers.length
      : 0,
    labelCount: Array.isArray(pull.labels) ? pull.labels.length : 0,
    commitCount: typeof pull.commits === "number" ? pull.commits : 0,
    changedFileCount: typeof pull.changed_files === "number" ? pull.changed_files : 0,
    additionCount: typeof pull.additions === "number" ? pull.additions : 0,
    deletionCount: typeof pull.deletions === "number" ? pull.deletions : 0,
  };
  return {
    externalId: itemExternalId(repo, "pull_request", pull),
    occurredAt,
    updatedAt,
    rawText: rawText(pull.title, pull.body),
    participantHandles: collectHandles(
      pull.user,
      pull.assignees,
      pull.requested_reviewers,
    ),
    permalink: pull.html_url ?? "",
    signals,
  };
}

export function createGitHubTransport(args: {
  getInstallationToken: () => Promise<AppResult<string>>;
  fetcher?: Fetcher;
  options?: GitHubTransportOptions;
}): GitHubClient {
  const fetcher = args.fetcher ?? fetch;
  const apiBase = args.options?.apiBase ?? process.env["GITHUB_API_URL"] ?? GITHUB_API_BASE;
  const apiVersion =
    args.options?.apiVersion ?? process.env["GITHUB_API_VERSION"] ?? DEFAULT_GITHUB_API_VERSION;
  const pageLimit =
    args.options?.pageLimit && args.options.pageLimit > 0
      ? Math.min(args.options.pageLimit, 100)
      : 100;
  const maxRepositories =
    args.options?.maxRepositories && args.options.maxRepositories > 0
      ? args.options.maxRepositories
      : 25;
  const repositorySource = args.options?.repositorySource ?? "installation";

  async function call(
    token: string,
    path: string,
    params?: Record<string, string>,
  ): Promise<AppResult<{ data: unknown; headers: Headers }>> {
    const url = new URL(`${apiBase}${path}`);
    for (const [key, value] of Object.entries(params ?? {})) {
      url.searchParams.set(key, value);
    }
    let response: Response;
    try {
      response = await fetcher(url.toString(), {
        headers: authHeaders(token, apiVersion),
      });
    } catch (cause) {
      return err({
        code: "GITHUB_PROVIDER_ERROR",
        message: cause instanceof Error ? cause.message : "GitHub request failed.",
        statusHint: 502,
      });
    }

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return err({
        code: classify(response.status, response.headers, data),
        message: `GitHub REST request failed (${response.status})`,
        statusHint: response.status,
      });
    }
    return ok({ data, headers: response.headers });
  }

  async function withToken<T>(
    fn: (token: string) => Promise<AppResult<T>>,
  ): Promise<AppResult<T>> {
    const token = await args.getInstallationToken();
    if (!token.ok) return token;
    return fn(token.data);
  }

  async function listRepositories(token: string): Promise<AppResult<GitHubRepo[]>> {
    const repos: GitHubRepo[] = [];
    let page = 1;
    for (;;) {
      const params: Record<string, string> = {
        per_page: String(pageLimit),
        page: String(page),
      };
      if (repositorySource === "user") {
        params["sort"] = "updated";
        params["direction"] = "desc";
        params["affiliation"] = "owner,collaborator,organization_member";
      }
      const res = await call(
        token,
        repositorySource === "user" ? "/user/repos" : "/installation/repositories",
        params,
      );
      if (!res.ok) return res;
      const data = res.data.data as { repositories?: GitHubRepo[] };
      const batch =
        repositorySource === "user" && Array.isArray(res.data.data)
          ? (res.data.data as GitHubRepo[])
          : Array.isArray(data.repositories)
            ? data.repositories
            : [];
      for (const repo of batch) {
        if (repo.archived === true || repo.disabled === true) continue;
        if (!repoPath(repo)) continue;
        repos.push(repo);
        if (repos.length >= maxRepositories) return ok(repos);
      }
      if (!hasNext(res.data.headers.get("link")) || batch.length === 0) break;
      page += 1;
    }
    return ok(repos);
  }

  async function listIssues(
    token: string,
    repo: GitHubRepo,
    window: ReadWindow | undefined,
    cursorState: ParsedCursor,
    remaining: number | undefined,
  ): Promise<AppResult<{ items: GitHubIssueItem[]; exhausted: boolean }>> {
    const path = repoPath(repo);
    if (!path) return ok({ items: [], exhausted: false });
    const upper = window?.before;
    const items: GitHubIssueItem[] = [];
    let page = 1;
    for (;;) {
      const params: Record<string, string> = {
        state: "all",
        sort: "updated",
        direction: "desc",
        per_page: String(pageLimit),
        page: String(page),
      };
      if (cursorState.since) params["since"] = cursorState.since.toISOString();
      const res = await call(token, `/repos/${repoApiPath(path)}/issues`, params);
      if (!res.ok) return res;
      const batch = Array.isArray(res.data.data) ? res.data.data as GitHubIssueResponse[] : [];
      for (const issue of batch) {
        if (issue.pull_request) continue;
        const item = issueToItem(repo, issue);
        if (!includeInWindow(item, cursorState, upper)) continue;
        items.push(item);
        if (remaining !== undefined && items.length >= remaining) {
          return ok({ items, exhausted: true });
        }
      }
      if (!hasNext(res.data.headers.get("link")) || batch.length === 0) break;
      page += 1;
    }
    return ok({ items, exhausted: false });
  }

  async function listPulls(
    token: string,
    repo: GitHubRepo,
    window: ReadWindow | undefined,
    cursorState: ParsedCursor,
    remaining: number | undefined,
  ): Promise<AppResult<{ items: GitHubIssueItem[]; exhausted: boolean }>> {
    const path = repoPath(repo);
    if (!path) return ok({ items: [], exhausted: false });
    const upper = window?.before;
    const items: GitHubIssueItem[] = [];
    let page = 1;
    for (;;) {
      const res = await call(token, `/repos/${repoApiPath(path)}/pulls`, {
        state: "all",
        sort: "updated",
        direction: "desc",
        per_page: String(pageLimit),
        page: String(page),
      });
      if (!res.ok) return res;
      const batch = Array.isArray(res.data.data) ? res.data.data as GitHubPullResponse[] : [];
      let sawOlderThanLower = false;
      for (const pull of batch) {
        const item = pullToItem(repo, pull);
        if (!isAfterLower(item.updatedAt, cursorState.since)) {
          sawOlderThanLower = true;
          continue;
        }
        if (!includeInWindow(item, cursorState, upper)) continue;
        items.push(item);
        if (remaining !== undefined && items.length >= remaining) {
          return ok({ items, exhausted: true });
        }
      }
      if (sawOlderThanLower || !hasNext(res.data.headers.get("link")) || batch.length === 0) break;
      page += 1;
    }
    return ok({ items, exhausted: false });
  }

  return {
    async probe(): Promise<AppResult<string>> {
      return withToken(async (token) => {
        const params: Record<string, string> = {
          per_page: "1",
          page: "1",
        };
        if (repositorySource === "user") {
          params["sort"] = "updated";
          params["direction"] = "desc";
          params["affiliation"] = "owner,collaborator,organization_member";
        }
        const repos = await call(
          token,
          repositorySource === "user" ? "/user/repos" : "/installation/repositories",
          params,
        );
        if (!repos.ok) return repos;
        return ok(repositorySource === "user" ? "github-user" : "github-installation");
      });
    },

    async listItems({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: GitHubIssueItem[]; nextCursor?: string }>> {
      return withToken(async (token) => {
        const repos = await listRepositories(token);
        if (!repos.ok) return repos;
        const cap = window?.limit && window.limit > 0 ? window.limit : undefined;
        const cursorState = parseCursor(window);
        // Each endpoint may produce newer items than the other. Fetch up to the
        // requested cap plus one from issues and from pull requests, then rank
        // globally. The extra item tells us whether a capped read was truncated
        // and needs a compound drain cursor.
        const endpointCap = cap === undefined ? undefined : cap + 1;
        const items: GitHubIssueItem[] = [];

        for (const repo of repos.data) {
          const issues = await listIssues(token, repo, window, cursorState, endpointCap);
          if (!issues.ok) return issues;
          items.push(...issues.data.items);

          const pulls = await listPulls(token, repo, window, cursorState, endpointCap);
          if (!pulls.ok) return pulls;
          items.push(...pulls.data.items);
        }

        const ordered = items.sort((a, b) => {
          const at = a.updatedAt?.getTime() ?? 0;
          const bt = b.updatedAt?.getTime() ?? 0;
          return bt - at;
        });
        const limited = cap !== undefined ? ordered.slice(0, cap) : ordered;
        const highWatermark = maxDate(
          cursorState.highWatermark,
          cursorState.since,
          ...ordered.map((item) => item.updatedAt),
        );
        const nextSeenIds = new Set(cursorState.seenIds);
        for (const item of limited) nextSeenIds.add(item.externalId);
        const truncated = cap !== undefined && ordered.length > limited.length;
        const nextCursor = truncated
          ? serializeCursor({
              since: cursorState.since,
              highWatermark,
              seenIds: nextSeenIds,
            })
          : highWatermark?.toISOString();

        return ok({
          items: limited,
          ...(nextCursor ? { nextCursor } : {}),
        });
      });
    },
  };
}

export type { GitHubTransportOptions };

// Live JiraClient over Atlassian Jira Cloud REST APIs through the OAuth 2.0 3LO gateway
// (https://api.atlassian.com/ex/jira/{cloudId}). The access token and cloudId are injected by the
// live factory after vault refresh. This transport never reads the vault and never logs tokens.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type {
  JiraClient,
  JiraIssue,
  JiraIssueFacts,
  JiraPriorityBand,
  JiraSprintState,
  JiraStatusCategory,
} from "../jira-connector.js";

const ATLASSIAN_API_BASE = "https://api.atlassian.com";
const PAGE_SIZE = 100;

type Fetcher = typeof fetch;
type JsonObject = Record<string, unknown>;

interface JiraCursor {
  lower?: Date;
  watermark?: Date;
  nextPageToken?: string;
}

export interface JiraTransportOptions {
  jql?: string;
  maxResults?: number;
}

// Two authentication shapes (CON-42). OAuth 3LO authenticates with a Bearer access token against the
// api.atlassian.com/ex/jira/{cloudId} gateway. A Jira API token authenticates with HTTP Basic
// (email:apiToken) against the workspace's own site base URL (e.g. https://acme.atlassian.net). The
// REST paths (/rest/api/3/...) are identical for both; only the base URL and the Authorization header
// differ, so the rest of the transport is shape-agnostic.
export type JiraAuth =
  | { mode: "oauth"; accessToken: string; cloudId: string; siteUrl?: string }
  | { mode: "api_token"; email: string; apiToken: string; siteUrl: string };

function bearerHeaders(accessToken: string): Record<string, string> {
  return {
    authorization: `Bearer ${accessToken}`,
    accept: "application/json",
    "content-type": "application/json",
  };
}

function basicHeaders(email: string, apiToken: string): Record<string, string> {
  const basic = Buffer.from(`${email}:${apiToken}`).toString("base64");
  return {
    authorization: `Basic ${basic}`,
    accept: "application/json",
    "content-type": "application/json",
  };
}

// A stable, collision-free externalId namespace for api-token mode (which has no cloudId): the site
// host (e.g. "acme.atlassian.net"). OAuth keeps using the opaque cloudId.
function jiraSiteNamespace(siteUrl: string): string {
  try {
    return new URL(siteUrl).host;
  } catch {
    return siteUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  }
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" ? (value as JsonObject) : {};
}

function getString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function classify(status: number, data: unknown): string {
  const object = asObject(data);
  const messages = [
    ...(Array.isArray(object["errorMessages"]) ? object["errorMessages"] : []),
    getString(object["message"]),
  ]
    .join(" ")
    .toLowerCase();
  if (status === 401) return "JIRA_UNAUTHORIZED";
  if (status === 403) {
    return messages.includes("scope") ? "JIRA_MISSING_SCOPE" : "JIRA_FORBIDDEN";
  }
  if (status === 429) return "JIRA_RATE_LIMITED";
  return "JIRA_PROVIDER_ERROR";
}

function parseJiraDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date : null;
}

function quoteJqlDate(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  return `"${yyyy}/${mm}/${dd} ${hh}:${min}"`;
}

function parseCursor(value: string | undefined): JiraCursor {
  if (!value) return {};
  try {
    const raw = JSON.parse(value) as unknown;
    const object = asObject(raw);
    if (object["v"] !== 1) return {};
    const lower = parseJiraDate(object["lower"]);
    const watermark = parseJiraDate(object["watermark"]);
    const nextPageToken = getString(object["nextPageToken"]) || undefined;
    return {
      ...(lower ? { lower } : {}),
      ...(watermark ? { watermark } : {}),
      ...(nextPageToken ? { nextPageToken } : {}),
    };
  } catch {
    const watermark = parseJiraDate(value);
    return watermark ? { lower: watermark, watermark } : {};
  }
}

function serializeCursor(args: {
  lower?: Date;
  watermark?: Date;
  nextPageToken?: string;
}): string | undefined {
  if (!args.watermark) return undefined;
  const lower = args.nextPageToken ? args.lower : args.watermark;
  return JSON.stringify({
    v: 1,
    lower: lower ? lower.toISOString() : null,
    watermark: args.watermark.toISOString(),
    ...(args.nextPageToken ? { nextPageToken: args.nextPageToken } : {}),
  });
}

function lowerBound(window: ReadWindow | undefined, cursor: JiraCursor): Date | null {
  return cursor.lower ?? cursor.watermark ?? window?.after ?? null;
}

function buildJql(
  window: ReadWindow | undefined,
  cursor: JiraCursor,
  extra: string | undefined,
): string {
  const clauses: string[] = [];
  const lower = lowerBound(window, cursor);
  if (lower) clauses.push(`updated > ${quoteJqlDate(lower)}`);
  if (window?.before) clauses.push(`updated <= ${quoteJqlDate(window.before)}`);
  if (extra && extra.trim().length > 0) clauses.push(`(${extra.trim()})`);
  const prefix = clauses.length > 0 ? `${clauses.join(" AND ")} ` : "";
  return `${prefix}ORDER BY updated ASC`;
}

function appendTextFromAdf(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return;
  const n = node as Record<string, unknown>;
  if (n["type"] === "text" && typeof n["text"] === "string") out.push(n["text"]);
  const content = n["content"];
  if (Array.isArray(content)) {
    for (const child of content) appendTextFromAdf(child, out);
  }
}

function adfToText(value: unknown): string {
  if (typeof value === "string") return value;
  const out: string[] = [];
  appendTextFromAdf(value, out);
  return out.join(" ").replace(/\s+/g, " ").trim();
}

function collectAccountId(value: unknown, ids: Set<string>): void {
  if (!value || typeof value !== "object") return;
  const accountId = (value as Record<string, unknown>)["accountId"];
  if (typeof accountId === "string" && accountId.length > 0) ids.add(accountId);
}

function normalizeStatusCategory(status: unknown): JiraStatusCategory {
  const statusCategory = asObject(asObject(status)["statusCategory"]);
  const key = getString(statusCategory["key"]).toLowerCase();
  if (key === "done") return "DONE";
  if (key === "indeterminate") return "IN_PROGRESS";
  if (key === "new") return "TODO";
  return "UNKNOWN";
}

function normalizePriority(priority: unknown, labels: unknown): JiraPriorityBand {
  const name = getString(asObject(priority)["name"]).toLowerCase();
  const joinedLabels = Array.isArray(labels)
    ? labels.map((l) => String(l).toLowerCase()).join(" ")
    : "";
  const signal = `${name} ${joinedLabels}`;
  if (/blocker|critical|highest|p0|sev0|sev1/.test(signal)) return "BLOCKER";
  if (/high|major|p1|p2/.test(signal)) return "HIGH";
  if (/medium|normal|p3/.test(signal)) return "MEDIUM";
  if (/low|minor|trivial|p4|p5/.test(signal)) return "LOW";
  return "UNKNOWN";
}

function normalizeIssueType(issueType: unknown): JiraIssueFacts["issueType"] {
  const name = getString(asObject(issueType)["name"]).toLowerCase();
  if (name === "epic") return "EPIC";
  if (name === "story") return "STORY";
  if (name === "task") return "TASK";
  if (name === "bug") return "BUG";
  if (name.includes("sub")) return "SUBTASK";
  if (name) return "OTHER";
  return undefined;
}

function normalizeSprintState(value: unknown): JiraSprintState | undefined {
  const mapState = (state: string): JiraSprintState | undefined => {
    const normalized = state.toLowerCase();
    if (normalized === "active") return "ACTIVE";
    if (normalized === "future") return "FUTURE";
    if (normalized === "closed") return "CLOSED";
    return normalized ? "UNKNOWN" : undefined;
  };

  const readOne = (item: unknown): JiraSprintState | undefined => {
    if (typeof item === "string") {
      const state = item.match(/\bstate=([A-Za-z]+)/)?.[1];
      return state ? mapState(state) : undefined;
    }
    if (!item || typeof item !== "object") return undefined;
    const state = String((item as Record<string, unknown>)["state"] ?? "").toLowerCase();
    return mapState(state);
  };
  if (Array.isArray(value)) {
    for (const item of value) {
      const state = readOne(item);
      if (state === "ACTIVE") return state;
      if (state) return state;
    }
    return undefined;
  }
  return readOne(value);
}

function findSprintState(fields: Record<string, unknown>): JiraSprintState | undefined {
  const directSprintState = normalizeSprintState(fields["sprint"] ?? fields["customfield_10020"]);
  if (directSprintState) return directSprintState;

  for (const key of Object.keys(fields)) {
    if (key === "sprint" || key.toLowerCase().includes("sprint")) {
      const state = normalizeSprintState(fields[key]);
      if (state) return state;
    }
  }
  return undefined;
}

function findEpicExternalId(issue: unknown, fields: Record<string, unknown>): string | undefined {
  const legacyEpicLink = fields["customfield_10014"];
  if (typeof legacyEpicLink === "string" && legacyEpicLink.length > 0) return legacyEpicLink;

  const parent = fields["parent"];
  if (parent && typeof parent === "object") {
    const parentKey = (parent as Record<string, unknown>)["key"];
    if (typeof parentKey === "string" && parentKey.length > 0) return parentKey;
  }
  const epic = fields["epic"];
  if (epic && typeof epic === "object") {
    const key = (epic as Record<string, unknown>)["key"];
    if (typeof key === "string" && key.length > 0) return key;
    const id = (epic as Record<string, unknown>)["id"];
    if (typeof id === "string" && id.length > 0) return id;
  }
  const key = getString(asObject(issue)["key"]) || undefined;
  return key && normalizeIssueType(fields["issuetype"]) === "EPIC" ? key : undefined;
}

function buildPermalink(siteUrl: string | undefined, issueKey: string): string {
  if (!siteUrl) return "";
  const base = siteUrl.replace(/\/$/, "");
  return `${base}/browse/${encodeURIComponent(issueKey)}`;
}

function issueOccurredAt(issue: unknown): Date | null {
  const fields = asObject(asObject(issue)["fields"]);
  return parseJiraDate(fields["updated"]) ?? parseJiraDate(fields["created"]);
}

export function createJiraTransport(args: {
  auth: JiraAuth;
  fetcher?: Fetcher;
  options?: JiraTransportOptions;
}): JiraClient {
  const { auth } = args;
  // OAuth 3LO calls the api.atlassian.com/ex/jira/{cloudId} gateway with a Bearer token. An API token
  // calls the workspace's own site base URL with HTTP Basic (email:apiToken). The REST paths below are
  // identical for both; only the base URL, the Authorization header, and the externalId namespace differ.
  const root = process.env["ATLASSIAN_API_URL"] ?? ATLASSIAN_API_BASE;
  const apiBase =
    auth.mode === "oauth"
      ? `${root.replace(/\/$/, "")}/ex/jira/${encodeURIComponent(auth.cloudId)}`
      : auth.siteUrl.replace(/\/$/, "");
  const headers =
    auth.mode === "oauth"
      ? bearerHeaders(auth.accessToken)
      : basicHeaders(auth.email, auth.apiToken);
  // The externalId namespace must be stable and collision-free across workspaces. OAuth uses the opaque
  // cloudId; api-token mode (no cloudId) uses the site host. The permalink site comes from whichever
  // shape carries it (OAuth siteUrl is optional metadata; api-token siteUrl is the base URL itself).
  const namespace = auth.mode === "oauth" ? auth.cloudId : jiraSiteNamespace(auth.siteUrl);
  const siteUrl = auth.siteUrl;
  const fetcher = args.fetcher ?? fetch;
  const maxResults =
    args.options?.maxResults && args.options.maxResults > 0
      ? Math.min(args.options.maxResults, PAGE_SIZE)
      : PAGE_SIZE;

  async function call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<{ ok: boolean; status: number; data: unknown }> {
    const response = await fetcher(`${apiBase}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data: unknown = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  }

  async function fetchComments(issueKey: string): Promise<AppResult<JsonObject[]>> {
    const comments: JsonObject[] = [];
    let startAt = 0;
    for (;;) {
      const params = new URLSearchParams({
        startAt: String(startAt),
        maxResults: String(PAGE_SIZE),
        orderBy: "updated",
      });
      const page = await call(
        "GET",
        `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?${params.toString()}`,
      );
      if (!page.ok) {
        return err({
          code: classify(page.status, page.data),
          message: `Jira comments failed for issue (${page.status})`,
          statusHint: page.status,
        });
      }
      const pageData = asObject(page.data);
      const values = Array.isArray(pageData["comments"]) ? pageData["comments"].map(asObject) : [];
      comments.push(...values);
      const total = typeof pageData["total"] === "number" ? pageData["total"] : comments.length;
      startAt += values.length;
      if (values.length === 0 || startAt >= total) break;
    }
    return ok(comments);
  }

  function materializeIssue(issue: unknown, comments: JsonObject[]): JiraIssue | null {
    const issueObject = asObject(issue);
    const id = getString(issueObject["id"]);
    const key = getString(issueObject["key"]);
    if (!id || !key) return null;
    const fields: Record<string, unknown> =
      issueObject["fields"] && typeof issueObject["fields"] === "object"
        ? (issueObject["fields"] as Record<string, unknown>)
        : {};
    const updated = parseJiraDate(fields["updated"]);
    const created = parseJiraDate(fields["created"]);
    const rawParts: string[] = [];
    const summary = fields["summary"];
    if (typeof summary === "string") rawParts.push(summary);
    const description = adfToText(fields["description"]);
    if (description) rawParts.push(description);

    const participantIds = new Set<string>();
    collectAccountId(fields["assignee"], participantIds);
    collectAccountId(fields["reporter"], participantIds);
    collectAccountId(fields["creator"], participantIds);

    for (const comment of comments) {
      const text = adfToText(comment["body"]);
      if (text) rawParts.push(text);
      collectAccountId(comment["author"], participantIds);
      collectAccountId(comment["updateAuthor"], participantIds);
    }

    const labels = fields["labels"];
    const priorityBand = normalizePriority(fields["priority"], labels);
    const facts: JiraIssueFacts = {
      statusCategory: normalizeStatusCategory(fields["status"]),
      priorityBand,
      blocker: priorityBand === "BLOCKER",
      commentCount: comments.length,
    };
    const sprintState = findSprintState(fields);
    if (sprintState) facts.sprintState = sprintState;
    const epicExternalId = findEpicExternalId(issue, fields);
    if (epicExternalId) facts.epicExternalId = epicExternalId;
    const issueType = normalizeIssueType(fields["issuetype"]);
    if (issueType) facts.issueType = issueType;

    return {
      externalId: `${namespace}:${id}`,
      issueKey: key,
      occurredAt: updated ?? created,
      rawText: rawParts.join("\n"),
      participantHandles: Array.from(participantIds),
      permalink: buildPermalink(siteUrl, key),
      facts,
    };
  }

  return {
    async getMyself(): Promise<AppResult<string>> {
      const res = await call("GET", "/rest/api/3/myself");
      if (!res.ok) {
        return err({
          code: classify(res.status, res.data),
          message: `Jira /myself failed (${res.status})`,
          statusHint: res.status,
        });
      }
      const accountId = getString(asObject(res.data)["accountId"]) || "jira-account";
      return ok(accountId);
    },

    async listIssues({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: JiraIssue[]; nextCursor?: string }>> {
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;
      const items: JiraIssue[] = [];
      const cursor = parseCursor(window?.sinceCursor);
      const queryLower = lowerBound(window, cursor) ?? undefined;
      const skipThrough = cursor.nextPageToken ? undefined : cursor.watermark;
      let nextPageToken = cursor.nextPageToken;
      let watermark: Date | undefined = cursor.watermark ?? window?.after;

      for (;;) {
        const remaining = cap ? cap - items.length : undefined;
        const pageSize = remaining ? Math.min(maxResults, remaining) : maxResults;
        const body: Record<string, unknown> = {
          jql: buildJql(window, cursor, args.options?.jql),
          maxResults: pageSize,
          fields: [
            "summary",
            "description",
            "issuetype",
            "status",
            "priority",
            "updated",
            "created",
            "assignee",
            "reporter",
            "creator",
            "labels",
            "parent",
            "sprint",
            "customfield_10014",
            "customfield_10020",
          ],
          fieldsByKeys: true,
        };
        if (nextPageToken) body["nextPageToken"] = nextPageToken;

        const page = await call("POST", "/rest/api/3/search/jql", body);
        if (!page.ok) {
          return err({
            code: classify(page.status, page.data),
            message: `Jira issue search failed (${page.status})`,
            statusHint: page.status,
          });
        }
        const pageData = asObject(page.data);
        const issues = Array.isArray(pageData["issues"]) ? pageData["issues"] : [];
        for (const issue of issues) {
          const occurredAt = issueOccurredAt(issue);
          if (
            skipThrough &&
            occurredAt &&
            occurredAt.getTime() <= skipThrough.getTime()
          ) {
            continue;
          }
          const key = getString(asObject(issue)["key"]);
          if (!key) continue;
          const comments = await fetchComments(key);
          if (!comments.ok) return comments;
          const materialized = materializeIssue(issue, comments.data);
          if (!materialized) continue;
          items.push(materialized);
          if (
            materialized.occurredAt &&
            (!watermark || materialized.occurredAt.getTime() > watermark.getTime())
          ) {
            watermark = materialized.occurredAt;
          }
        }
        const next =
          typeof pageData["nextPageToken"] === "string" ? pageData["nextPageToken"] : undefined;
        if (cap && items.length >= cap) {
          nextPageToken = next;
          break;
        }
        if (!next || pageData["isLast"] === true || issues.length === 0) break;
        nextPageToken = next;
      }

      const nextCursor = serializeCursor({
        ...(queryLower ? { lower: queryLower } : {}),
        ...(watermark ? { watermark } : {}),
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}

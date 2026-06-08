// Pure Gmail conversation-search mechanics. Lifted-adapted from the predecessor
// communication/providers/gmail/search.ts. The dependency-injected transport + repository ports are
// kept (that is what makes these functions pure and unit-testable). Adaptations:
//   - The `../types` import is localized to ./types.js.
//   - The repository port is reshaped to ConnectAI's (workspaceId, providerAccountId) access: a
//     single ProviderAccount carries both its access token (via the vault-backed credential) and
//     its own mailbox address, so the predecessor `getEmailAddressForChannel(communicationChannelId)`
//     split is collapsed into `getAccountEmailAddress(workspaceId, providerAccountId)`.

import { err, ok, type AppResult } from "@connectai/result";
import type { LiveConversationSummary } from "./types.js";

export type GmailSearchTransport = {
  searchThreads(input: {
    accessToken: string;
    query: string;
  }): Promise<{ ok: boolean; status: number; data: unknown }>;
  fetchThread(input: {
    accessToken: string;
    threadId: string;
  }): Promise<{ ok: boolean; status: number; data: unknown }>;
  // Incremental delta over users.history.list (M3). Returns the raw Gmail history page; a 404
  // signals the startHistoryId is too old (history pruned), which the caller maps to a full re-sync.
  // Optional so a transport that does not implement it (e.g. a calendar-only mock) still type-checks;
  // the incremental path checks for it before use.
  listHistory?(input: {
    accessToken: string;
    startHistoryId: string;
    pageToken?: string;
  }): Promise<{ ok: boolean; status: number; data: unknown }>;
  // The mailbox's current historyId watermark, from users.getProfile (M3). After a cold-start /
  // reconcile (date-window) read the orchestrator persists this as the cursor so the NEXT tick can
  // take the incremental delta path. Optional: a transport without it forces a date-window-only
  // re-sync (no incremental), which is correct but more expensive.
  getProfileHistoryId?(input: {
    accessToken: string;
  }): Promise<{ ok: boolean; status: number; data: unknown }>;
};

// A read window scoped to non-sensitive date / cursor bounds (mirrors connectors-core ReadWindow,
// kept local so this pure module does not depend on the connectors-core package). Never carries a
// raw body / subject / address; never persisted.
export interface GmailSearchWindow {
  after?: Date;
  before?: Date;
}

export type GmailSearchRepository = {
  getAccountAccessToken(args: {
    workspaceId: string;
    providerAccountId: string;
  }): Promise<AppResult<string>>;
  getAccountEmailAddress(args: {
    workspaceId: string;
    providerAccountId: string;
  }): Promise<AppResult<string>>;
};

// Gmail search uses whole-day `after:`/`before:` filters keyed on UNIX epoch SECONDS (Gmail accepts
// `after:<epoch-seconds>`), so a date window narrows the search server-side to the requested range
// rather than returning most-recent-N. `before:` in Gmail is exclusive of the given instant; we pass
// the raw epoch so the bound is the caller's instant, and the per-thread lastMessageAt is the final
// arbiter (the orchestrator and the connector both re-filter on the parsed date as a belt).
export function buildGmailConversationSearchQuery(
  emailAddress: string,
  window?: GmailSearchWindow,
): string {
  const normalized = emailAddress.trim().toLowerCase();
  const mailbox = `{from:${normalized} to:${normalized} cc:${normalized} bcc:${normalized}}`;
  const clauses: string[] = [mailbox];
  if (window?.after) {
    clauses.push(`after:${Math.floor(window.after.getTime() / 1000)}`);
  }
  if (window?.before) {
    clauses.push(`before:${Math.floor(window.before.getTime() / 1000)}`);
  }
  return clauses.join(" ");
}

// The result of an incremental history-delta listing (M3; Gmail users.history.list mechanics, lifted
// from the predecessor historyId discipline, WITHOUT the Pub/Sub watch/webhook path: connectai polls,
// ADR-5). `expired` is true when Gmail 404s the startHistoryId (history pruned), which the
// orchestrator treats as "fall back to a bounded date-window reconcile and reset the cursor".
export interface GmailHistoryDelta {
  changedThreadIds: string[];
  newHistoryId: string | null;
  expired: boolean;
}

// List the changed thread ids since `startHistoryId` over users.history.list, following pageTokens.
// Returns the union of threadIds touched by messagesAdded / labels changes and the latest historyId
// watermark. A 404 (or 410) on the first page means the startHistoryId is too old: we return
// expired=true and an empty delta so the caller falls back to a full date-window reconcile.
//
// PRIVACY: this returns ONLY thread ids + the opaque historyId watermark. It never reads or returns
// a body / subject / address; those are fetched + synthesized-and-discarded downstream by the
// thread-fetch path, exactly as the non-incremental search does.
export async function listGmailHistoryDelta(args: {
  accessToken: string;
  startHistoryId: string;
  transport: GmailSearchTransport;
}): Promise<AppResult<GmailHistoryDelta>> {
  if (!args.transport.listHistory) {
    return err({
      code: "GMAIL_HISTORY_UNSUPPORTED",
      message: "This Gmail transport does not implement users.history.list",
      statusHint: 501,
    });
  }

  const changed = new Set<string>();
  let newHistoryId: string | null = null;
  let pageToken: string | undefined;
  let firstPage = true;

  // Bound the page walk so a pathological history never loops unbounded.
  for (let page = 0; page < 50; page++) {
    const response = await args.transport.listHistory({
      accessToken: args.accessToken,
      startHistoryId: args.startHistoryId,
      ...(pageToken ? { pageToken } : {}),
    });
    // 404/410: the startHistoryId is too old (history pruned). Signal expired so the caller does a
    // bounded date-window reconcile + cursor reset, never silently missing changes.
    if (firstPage && (response.status === 404 || response.status === 410)) {
      return ok({ changedThreadIds: [], newHistoryId: null, expired: true });
    }
    if (!response.ok) {
      return err({
        code: "GMAIL_HISTORY_FAILED",
        message: `Gmail history list returned ${response.status}`,
        statusHint: response.status === 401 ? 412 : 502,
      });
    }
    firstPage = false;
    const data =
      response.data && typeof response.data === "object"
        ? (response.data as Record<string, unknown>)
        : {};
    if (typeof data["historyId"] === "string") newHistoryId = data["historyId"];

    const history = Array.isArray(data["history"]) ? data["history"] : [];
    for (const entry of history) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      // messagesAdded / messagesDeleted / labelsAdded / labelsRemoved each carry { message: { threadId } }.
      for (const key of ["messagesAdded", "messagesDeleted", "labelsAdded", "labelsRemoved"]) {
        const items = Array.isArray(rec[key]) ? (rec[key] as unknown[]) : [];
        for (const item of items) {
          const message =
            item && typeof item === "object"
              ? (item as Record<string, unknown>)["message"]
              : undefined;
          const threadId =
            message && typeof message === "object"
              ? (message as Record<string, unknown>)["threadId"]
              : undefined;
          if (typeof threadId === "string" && threadId) changed.add(threadId);
        }
      }
    }

    const next = data["nextPageToken"];
    if (typeof next === "string" && next) {
      pageToken = next;
    } else {
      break;
    }
  }

  return ok({ changedThreadIds: [...changed], newHistoryId, expired: false });
}

// The mailbox's current historyId watermark (users.getProfile). Used to seed Connection.syncCursor
// after a cold-start / reconcile date-window read so the next tick can go incremental. Returns null
// when the transport does not expose it or the profile carried no historyId (then the orchestrator
// falls back to a date-window re-sync, which is correct, just more work). Never returns body/PII.
export async function getGmailProfileHistoryId(args: {
  accessToken: string;
  transport: GmailSearchTransport;
}): Promise<string | null> {
  if (!args.transport.getProfileHistoryId) return null;
  const response = await args.transport.getProfileHistoryId({ accessToken: args.accessToken });
  if (!response.ok || !response.data || typeof response.data !== "object") return null;
  const id = (response.data as Record<string, unknown>)["historyId"];
  return typeof id === "string" && id ? id : null;
}

function headerValue(payload: unknown, name: string): string | null {
  if (!payload || typeof payload !== "object") return null;
  const headers = (payload as { headers?: unknown }).headers;
  if (!Array.isArray(headers)) return null;
  const header = headers.find(
    (item): item is { name: string; value: string } =>
      Boolean(
        item &&
          typeof item === "object" &&
          typeof (item as { name?: unknown }).name === "string" &&
          typeof (item as { value?: unknown }).value === "string" &&
          (item as { name: string }).name.toLowerCase() === name.toLowerCase(),
      ),
  );
  return header?.value?.trim() || null;
}

function emailAddressesFromHeader(value: string | null): string[] {
  if (!value) return [];
  return Array.from(
    value.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi),
  ).map((match) => match[0].toLowerCase());
}

function participantLabelsFromMessage(message: Record<string, unknown>): string[] {
  return ["From", "To"]
    .flatMap((name) => {
      const value = headerValue(message["payload"], name);
      return value ? [value] : [];
    })
    .filter((value, index, values) => values.indexOf(value) === index);
}

function messageMentionsEmail(
  message: Record<string, unknown>,
  emailAddress: string,
): boolean {
  const target = emailAddress.trim().toLowerCase();
  return ["From", "To", "Cc", "Bcc"].some((name) =>
    emailAddressesFromHeader(headerValue(message["payload"], name)).includes(
      target,
    ),
  );
}

function messageDate(message: Record<string, unknown>): Date | null {
  return typeof message["internalDate"] === "string" &&
    Number.isFinite(Number(message["internalDate"]))
    ? new Date(Number(message["internalDate"]))
    : null;
}

function newestDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

export function parseGmailConversationSummary(input: {
  providerAccountId: string;
  externalConversationId: string;
  emailAddress: string;
  data: unknown;
}): LiveConversationSummary | null {
  if (!input.data || typeof input.data !== "object") return null;
  const record = input.data as Record<string, unknown>;
  const messages = Array.isArray(record["messages"])
    ? record["messages"].filter(
        (message): message is Record<string, unknown> =>
          Boolean(message && typeof message === "object"),
      )
    : [];
  if (!messages.some((message) => messageMentionsEmail(message, input.emailAddress)))
    return null;

  const title =
    messages
      .map((message) => headerValue(message["payload"], "Subject"))
      .find((subject) => subject != null) ?? undefined;
  const participantLabels = messages
    .flatMap(participantLabelsFromMessage)
    .filter((value, index, values) => values.indexOf(value) === index);
  const lastMessageAt = messages.reduce<Date | null>(
    (latest, message) => newestDate(latest, messageDate(message)),
    null,
  );
  const unread = messages.some((message) => {
    const labelIds = Array.isArray(message["labelIds"]) ? message["labelIds"] : [];
    return labelIds.includes("UNREAD");
  });

  return {
    externalConversationId: input.externalConversationId,
    channel: "EMAIL",
    providerAccountId: input.providerAccountId,
    lastMessageAt,
    unread,
    transientTitle: title,
    transientParticipantLabels: participantLabels.length
      ? participantLabels
      : undefined,
  };
}

export async function searchGmailConversationsForAccount(args: {
  workspaceId: string;
  providerAccountId: string;
  repository: GmailSearchRepository;
  transport: GmailSearchTransport;
  // The M3 date window. When present, the search query appends after:/before: so the provider
  // returns only in-range threads (not most-recent-N). Omit for an unbounded mailbox search.
  window?: GmailSearchWindow;
  // The M3 incremental path: when present, restrict the summaries to exactly these thread ids
  // (the changed-only delta from listGmailHistoryDelta) instead of running the mailbox search.
  threadIds?: readonly string[];
}): Promise<AppResult<LiveConversationSummary[]>> {
  const [accessToken, emailAddress] = await Promise.all([
    args.repository.getAccountAccessToken({
      workspaceId: args.workspaceId,
      providerAccountId: args.providerAccountId,
    }),
    args.repository.getAccountEmailAddress({
      workspaceId: args.workspaceId,
      providerAccountId: args.providerAccountId,
    }),
  ]);
  if (!accessToken.ok) return accessToken;
  if (!emailAddress.ok) return emailAddress;

  // Incremental delta path: the caller already resolved the changed thread ids (history delta), so
  // skip the mailbox search and resolve summaries for exactly those ids.
  if (args.threadIds) {
    return resolveSummariesForThreadIds({
      threadIds: args.threadIds,
      providerAccountId: args.providerAccountId,
      emailAddress: emailAddress.data,
      accessToken: accessToken.data,
      transport: args.transport,
      window: args.window,
    });
  }

  const response = await args.transport.searchThreads({
    accessToken: accessToken.data,
    query: buildGmailConversationSearchQuery(emailAddress.data, args.window),
  });
  if (!response.ok) {
    return err({
      code: "GMAIL_SEARCH_FAILED",
      message: `Gmail thread search returned ${response.status}`,
      statusHint: response.status === 401 ? 412 : 502,
    });
  }

  if (!response.data || typeof response.data !== "object") {
    return err({
      code: "GMAIL_SEARCH_RESPONSE_MALFORMED",
      message: "Gmail thread search returned malformed data",
      statusHint: 502,
    });
  }

  const threads = Array.isArray((response.data as { threads?: unknown }).threads)
    ? (response.data as { threads: Array<Record<string, unknown>> }).threads
    : [];

  const summaries: LiveConversationSummary[] = [];
  for (const externalConversationId of threads
    .map((thread) => (typeof thread["id"] === "string" ? thread["id"] : null))
    .filter((id): id is string => id != null)) {
    const threadResponse = await args.transport.fetchThread({
      accessToken: accessToken.data,
      threadId: externalConversationId,
    });
    if (!threadResponse.ok) {
      return err({
        code: "GMAIL_THREAD_METADATA_FAILED",
        message: `Gmail thread metadata fetch returned ${threadResponse.status}`,
        statusHint: threadResponse.status === 401 ? 412 : 502,
      });
    }
    const summary = parseGmailConversationSummary({
      providerAccountId: args.providerAccountId,
      externalConversationId,
      emailAddress: emailAddress.data,
      data: threadResponse.data,
    });
    // Belt over the server-side after:/before: clauses: re-check the parsed lastMessageAt against
    // the window so a thread whose newest message falls outside the range is dropped even if the
    // coarse day-granularity Gmail filter let it through.
    if (summary && summaryInWindow(summary, args.window)) summaries.push(summary);
  }

  return ok(summaries);
}

// True when the summary's newest message falls inside the date window (or there is no window). A
// summary with no resolvable lastMessageAt is kept (it cannot be proven outside the range).
function summaryInWindow(
  summary: LiveConversationSummary,
  window?: GmailSearchWindow,
): boolean {
  if (!window) return true;
  const at = summary.lastMessageAt;
  if (!at) return true;
  if (window.after && at.getTime() < window.after.getTime()) return false;
  if (window.before && at.getTime() > window.before.getTime()) return false;
  return true;
}

// Resolve summaries for an explicit set of thread ids (the incremental delta). Each id is fetched +
// parsed exactly like the search path; the same window belt applies. A thread that 404s (deleted
// since the delta was computed) is skipped, not fatal.
async function resolveSummariesForThreadIds(args: {
  threadIds: readonly string[];
  providerAccountId: string;
  emailAddress: string;
  accessToken: string;
  transport: GmailSearchTransport;
  window?: GmailSearchWindow;
}): Promise<AppResult<LiveConversationSummary[]>> {
  const summaries: LiveConversationSummary[] = [];
  for (const externalConversationId of args.threadIds) {
    const threadResponse = await args.transport.fetchThread({
      accessToken: args.accessToken,
      threadId: externalConversationId,
    });
    if (threadResponse.status === 404) continue;
    if (!threadResponse.ok) {
      return err({
        code: "GMAIL_THREAD_METADATA_FAILED",
        message: `Gmail thread metadata fetch returned ${threadResponse.status}`,
        statusHint: threadResponse.status === 401 ? 412 : 502,
      });
    }
    const summary = parseGmailConversationSummary({
      providerAccountId: args.providerAccountId,
      externalConversationId,
      emailAddress: args.emailAddress,
      data: threadResponse.data,
    });
    if (summary && summaryInWindow(summary, args.window)) summaries.push(summary);
  }
  return ok(summaries);
}

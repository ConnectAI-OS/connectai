// Live Microsoft365Client over Microsoft Graph (https://graph.microsoft.com/v1.0). The access token is
// supplied by the live factory through a token provider backed by a vault-held refresh token (the
// transport never reads the vault and never logs tokens). It serves all four Graph surfaces: Outlook
// mail (grouped by conversation), Outlook calendar, OneDrive/SharePoint documents, and Teams chat. Each
// returns Microsoft365Record.rawText for the connector to BOTH synthesize a derived line AND token-window
// onto the durable rawChunks substrate (GOVERNED-RAW, database rules section 2).
//
// PRIVACY (CRITICAL): for documents the file's `@microsoft.graph.downloadUrl` is a pre-authenticated SAS
// URL carrying an access token in its query string. It is used in-transport ONLY to fetch the text body
// and MUST NEVER appear in rawText, the permalink, participantHandles, or any other returned field. The
// permalink is always the token-free `webUrl`. The OAuth access token is likewise in-transport only.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type {
  Microsoft365Client,
  Microsoft365Record,
} from "../microsoft-365-connector.js";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const PAGE_SIZE = 50;
// Cap on the number of paginated requests per surface, so a runaway @odata.nextLink chain cannot loop
// unbounded on a single read pass. The window/limit normally bounds the result well before this.
const MAX_PAGES = 50;
// Document text is fetched transiently to a bounded size: very large office/text files would blow the
// token-window budget and the request memory. Bodies are truncated to this many characters.
const MAX_DOC_TEXT_CHARS = 50_000;

type Fetcher = typeof fetch;

export type Microsoft365AccessTokenProvider = () => Promise<AppResult<string>>;

// Graph bodies arrive as untyped JSON; these guards narrow `unknown` without an `any`. Each reader
// returns the value only when it has the expected primitive type, so a missing or malformed field is
// treated as absent (the caller's defensive branches handle that).
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}
function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isValidDate(value: string): boolean {
  return value.length > 0 && !Number.isNaN(new Date(value).getTime());
}

// HTML/markup stripper for Graph `body.content` when contentType is `html`. Removes tags and collapses
// whitespace. A single negated-class match per construct (no overlapping quantifiers) keeps this linear.
function stripHtml(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Render a Graph `{ contentType, content }` body to plaintext.
function bodyToText(body: unknown): string {
  const rec = asRecord(body);
  const content = asString(rec.content);
  if (!content) return "";
  return asString(rec.contentType).toLowerCase() === "html"
    ? stripHtml(content)
    : content.trim();
}

// Collect address-identifier handles from a Graph `emailAddress` recipient shape, preferring the
// address, falling back to the display name. Opaque to the rest of the pipeline; never a per-message id.
function recipientHandle(recipient: unknown): string {
  const email = asRecord(asRecord(recipient).emailAddress);
  return asString(email.address) || asString(email.name);
}

export function createMicrosoft365Transport(args: {
  getAccessToken: Microsoft365AccessTokenProvider;
  // Optional impersonation target. Delegated OAuth tokens are bound to one user, so the Graph paths use
  // `/me`. App-only (sovereign Option E, CON-32) tokens are tenant-wide, so the user being read must be
  // named explicitly: `userId` (an id or userPrincipalName) switches every surface to `/users/{id}`.
  userId?: string;
  fetcher?: Fetcher;
}): Microsoft365Client {
  const apiBase = process.env["MICROSOFT_GRAPH_URL"] ?? GRAPH_BASE;
  const fetcher = args.fetcher ?? fetch;
  // The per-user Graph base: `/me` for delegated tokens, `/users/{id}` for app-only tenant tokens.
  const userBase = args.userId
    ? `/users/${encodeURIComponent(args.userId)}`
    : "/me";

  async function authHeaders(): Promise<AppResult<Record<string, string>>> {
    const token = await args.getAccessToken();
    if (!token.ok) return token;
    return ok({ authorization: `Bearer ${token.data}`, accept: "application/json" });
  }

  function classify(status: number): string {
    if (status === 401) return "MICROSOFT_365_UNAUTHORIZED";
    if (status === 403) return "MICROSOFT_365_FORBIDDEN";
    if (status === 429) return "MICROSOFT_365_RATE_LIMITED";
    return "MICROSOFT_365_PROVIDER_ERROR";
  }

  // GET a Graph URL (absolute @odata.nextLink, or a path appended to apiBase). The ok payload is the
  // parsed provider JSON itself (untyped at the boundary; the narrowing guards handle it).
  async function getJson(url: string): Promise<AppResult<unknown>> {
    const headers = await authHeaders();
    if (!headers.ok) return headers;
    const target = url.startsWith("http") ? url : `${apiBase}${url}`;
    let response: Response;
    try {
      response = await fetcher(target, { headers: headers.data });
    } catch (cause) {
      return err({
        code: "MICROSOFT_365_PROVIDER_UNREACHABLE",
        message: cause instanceof Error ? cause.message : "Microsoft Graph fetch failed",
        statusHint: 502,
      });
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return err({
        code: classify(response.status),
        message: `Microsoft Graph failed (HTTP ${response.status})`,
        statusHint: response.status,
      });
    }
    return ok(data);
  }

  // Fetch the plaintext body of a drive item via its transient SAS download URL. The SAS URL is used
  // here ONLY; it is never returned. Failures are non-fatal (the doc still ingests by name + path).
  async function downloadDocumentText(downloadUrl: string): Promise<string> {
    if (!downloadUrl.startsWith("https://")) return "";
    let response: Response;
    try {
      // No auth header: the download URL is itself pre-authenticated (carries its own SAS token).
      response = await fetcher(downloadUrl, { redirect: "follow" });
    } catch {
      return "";
    }
    if (!response.ok) return "";
    const text = await response.text().catch(() => "");
    return text.slice(0, MAX_DOC_TEXT_CHARS);
  }

  // Shared window resolution. window.sinceCursor (a persisted ISO watermark) takes precedence over
  // window.after as the lower bound; window.before is the upper bound.
  function resolveBounds(window: ReadWindow | undefined): {
    lowerBound?: Date;
    upperBound?: Date;
    cap?: number;
  } {
    const lower =
      window?.sinceCursor && isValidDate(window.sinceCursor)
        ? new Date(window.sinceCursor)
        : window?.after;
    const result: { lowerBound?: Date; upperBound?: Date; cap?: number } = {};
    if (lower) result.lowerBound = lower;
    if (window?.before) result.upperBound = window.before;
    if (window?.limit && window.limit > 0) result.cap = window.limit;
    return result;
  }

  // Advance a watermark to the max occurredAt seen.
  function advance(current: string | undefined, occurredAt: Date | null): string | undefined {
    if (!occurredAt) return current;
    const stamp = occurredAt.toISOString();
    return !current || stamp > current ? stamp : current;
  }

  return {
    async healthCheck(): Promise<AppResult<string>> {
      const res = await getJson(userBase);
      if (!res.ok) return res;
      const id = asString(asRecord(res.data).id) || "microsoft-graph-user";
      return ok(id);
    },

    async listMailThreads({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>> {
      const { lowerBound, upperBound, cap } = resolveBounds(window);

      // Group messages by conversationId into one thread record. Threads keyed by conversation id.
      type ThreadAcc = {
        externalId: string;
        latest: Date | null;
        webLink: string;
        parts: string[];
        handles: Set<string>;
        messageCount: number;
        lastDirection?: "INBOUND" | "OUTBOUND";
      };
      const threads = new Map<string, ThreadAcc>();
      let watermark = lowerBound?.toISOString();

      // Request text bodies where possible via the Prefer header; select the fields we map.
      const select =
        "id,conversationId,subject,receivedDateTime,from,toRecipients,ccRecipients,webLink,body,bodyPreview";
      let next: string | undefined =
        `${userBase}/messages?$top=${PAGE_SIZE}&$orderby=receivedDateTime desc&$select=${encodeURIComponent(
          select,
        )}`;

      for (let page = 0; page < MAX_PAGES && next; page++) {
        const res = await getJson(next);
        if (!res.ok) return res;
        const body = asRecord(res.data);
        const messages = asArray(body["value"]);
        let belowLower = false;

        for (const raw of messages) {
          const msg = asRecord(raw);
          const receivedStr = asString(msg.receivedDateTime);
          const received = isValidDate(receivedStr) ? new Date(receivedStr) : null;
          if (received && lowerBound && received.getTime() <= lowerBound.getTime()) {
            // receivedDateTime desc: everything past here is older than the lower bound.
            belowLower = true;
            break;
          }
          if (received && upperBound && received.getTime() > upperBound.getTime()) {
            continue;
          }

          const conversationId = asString(msg.conversationId) || asString(msg.id);
          if (!conversationId) continue;

          const subject = asString(msg.subject);
          const text = bodyToText(msg.body) || asString(msg.bodyPreview);
          const fromHandle = recipientHandle(msg.from);
          const toHandles = asArray(msg.toRecipients).map(recipientHandle);
          const ccHandles = asArray(msg.ccRecipients).map(recipientHandle);
          // INBOUND when the message arrived from someone else; OUTBOUND when sent by the owner is not
          // distinguishable from /me/messages alone, so treat the presence of a `from` as INBOUND for
          // received items (the mailbox owner's sent items live in a different folder).
          const direction: "INBOUND" | "OUTBOUND" = "INBOUND";

          const acc = threads.get(conversationId) ?? {
            externalId: conversationId,
            latest: null,
            webLink: "",
            parts: [],
            handles: new Set<string>(),
            messageCount: 0,
            lastDirection: undefined,
          };
          const piece = `${subject}\n${text}`.trim();
          if (piece) acc.parts.push(piece);
          for (const h of [fromHandle, ...toHandles, ...ccHandles]) {
            if (h) acc.handles.add(h);
          }
          acc.messageCount += 1;
          if (!acc.latest || (received && received > acc.latest)) {
            acc.latest = received;
            acc.webLink = safeWebLink(asString(msg.webLink));
            acc.lastDirection = direction;
          }
          threads.set(conversationId, acc);
        }

        next = belowLower ? undefined : asString(body["@odata.nextLink"]) || undefined;
        if (cap && threads.size >= cap && next) {
          // Enough conversations gathered; stop paging.
          next = undefined;
        }
      }

      // `threads` is a Map in conversation-arrival order, NOT newest-first, so slicing it raw would
      // keep arbitrary threads while the watermark (advanced over the full set) ran past threads the
      // slice dropped. Sort by `latest` descending FIRST, then slice to `cap`, then advance the
      // watermark over ONLY the returned (capped) set. This makes the watermark cover exactly the
      // returned threads and never a gathered-but-dropped one, matching the safe pattern of the other
      // three surfaces (which advance only over kept items and stop paging at the cap). Because the
      // kept set is the newest `cap`, every dropped thread is strictly older than the watermark; the
      // next incremental read (resolveBounds uses the cursor as the lower bound) resumes from the
      // newest-returned watermark and so never skips a thread that this pass actually returned.
      const sorted = Array.from(threads.values()).sort(
        (a, b) => (b.latest?.getTime() ?? 0) - (a.latest?.getTime() ?? 0),
      );
      const capped = cap ? sorted.slice(0, cap) : sorted;
      const items: Microsoft365Record[] = [];
      for (const acc of capped) {
        const occurredAt = acc.latest;
        watermark = advance(watermark, occurredAt);
        const handles = Array.from(acc.handles);
        items.push({
          externalId: acc.externalId,
          occurredAt,
          rawText: acc.parts.join("\n\n"),
          participantHandles: handles,
          ...(acc.webLink ? { permalink: acc.webLink } : {}),
          messageCount: acc.messageCount,
          ...(acc.lastDirection ? { lastMessageDirection: acc.lastDirection } : {}),
        });
      }
      return ok({ items, ...(watermark ? { nextCursor: watermark } : {}) });
    },

    async listCalendarEvents({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>> {
      const { lowerBound, upperBound, cap } = resolveBounds(window);
      const select =
        "id,subject,bodyPreview,body,start,end,location,organizer,attendees,webLink,lastModifiedDateTime";
      let next: string | undefined =
        `${userBase}/events?$top=${PAGE_SIZE}&$orderby=lastModifiedDateTime desc&$select=${encodeURIComponent(
          select,
        )}`;

      const items: Microsoft365Record[] = [];
      let watermark = lowerBound?.toISOString();

      for (let page = 0; page < MAX_PAGES && next; page++) {
        const res = await getJson(next);
        if (!res.ok) return res;
        const body = asRecord(res.data);
        const events = asArray(body["value"]);
        let belowLower = false;

        for (const raw of events) {
          const ev = asRecord(raw);
          const modifiedStr = asString(ev.lastModifiedDateTime);
          const modified = isValidDate(modifiedStr) ? new Date(modifiedStr) : null;
          if (modified && lowerBound && modified.getTime() <= lowerBound.getTime()) {
            belowLower = true;
            break;
          }
          if (modified && upperBound && modified.getTime() > upperBound.getTime()) {
            continue;
          }

          const externalId = asString(ev.id);
          if (!externalId) continue;
          const subject = asString(ev.subject);
          const text = bodyToText(ev.body) || asString(ev.bodyPreview);
          const location = asString(asRecord(ev.location).displayName);
          const organizer = recipientHandle(ev.organizer);
          const attendeeHandles = asArray(ev.attendees).map(recipientHandle);
          const handles = Array.from(
            new Set([organizer, ...attendeeHandles].filter((h) => h.length > 0)),
          );
          // occurredAt: the event start time, falling back to lastModified.
          const startStr = asString(asRecord(ev.start).dateTime);
          const occurredAt = isValidDate(startStr)
            ? new Date(startStr)
            : modified;
          watermark = advance(watermark, modified ?? occurredAt);

          items.push({
            externalId,
            occurredAt,
            rawText: [subject, text, location].filter(Boolean).join("\n").trim(),
            participantHandles: handles,
            ...(safeWebLink(asString(ev.webLink))
              ? { permalink: safeWebLink(asString(ev.webLink)) }
              : {}),
          });
          if (cap && items.length >= cap) break;
        }

        if (cap && items.length >= cap) break;
        next = belowLower ? undefined : asString(body["@odata.nextLink"]) || undefined;
      }

      return ok({
        items: cap ? items.slice(0, cap) : items,
        ...(watermark ? { nextCursor: watermark } : {}),
      });
    },

    async listDocuments({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>> {
      const { lowerBound, upperBound, cap } = resolveBounds(window);
      // /me/drive/root/delta enumerates the user's drive hierarchy on the first call and returns a
      // deltaLink for later incremental reads. /me/drive/recent only returns recently used items and
      // misses older accessible files, so it is not sufficient for "read this user's documents."
      let next: string | undefined =
        window?.sinceCursor && window.sinceCursor.startsWith("http")
          ? window.sinceCursor
          : `${userBase}/drive/root/delta?$top=${PAGE_SIZE}`;

      const items: Microsoft365Record[] = [];
      let watermark = lowerBound?.toISOString();

      for (let page = 0; page < MAX_PAGES && next; page++) {
        const res = await getJson(next);
        if (!res.ok) return res;
        const body = asRecord(res.data);
        const drives = asArray(body["value"]);

        for (const raw of drives) {
          const item = asRecord(raw);
          const externalId = asString(item.id);
          if (!externalId) continue;
          // Delta emits tombstones; they are useful for a sync engine but not ingestible documents.
          if ("deleted" in item) continue;
          // Skip folders (no `file` facet).
          if (!("file" in item)) continue;

          const modifiedStr = asString(item.lastModifiedDateTime);
          const modified = isValidDate(modifiedStr) ? new Date(modifiedStr) : null;
          if (modified && lowerBound && modified.getTime() <= lowerBound.getTime()) continue;
          if (modified && upperBound && modified.getTime() > upperBound.getTime()) continue;

          const name = asString(item.name);
          const parentPath = asString(asRecord(item.parentReference).path);
          // CRITICAL: downloadUrl is a SAS URL with a token. Read it into a LOCAL, use it transiently,
          // and never let it escape into rawText / permalink / handles.
          const downloadUrl = asString(item["@microsoft.graph.downloadUrl"]);
          const mime = asString(asRecord(item.file).mimeType).toLowerCase();
          const docText = isExtractableMime(mime, name)
            ? await downloadDocumentText(downloadUrl)
            : "";

          const rawText = [name, parentPath, docText]
            .filter(Boolean)
            .join("\n")
            .trim();
          // permalink: the token-free webUrl, never the SAS download URL.
          const webUrl = safeWebLink(asString(item.webUrl));
          const occurredAt = modified;
          watermark = advance(watermark, occurredAt);

          items.push({
            externalId,
            occurredAt,
            rawText,
            participantHandles: [],
            ...(webUrl ? { permalink: webUrl } : {}),
          });
          if (cap && items.length >= cap) break;
        }

        if (cap && items.length >= cap) break;
        next = asString(body["@odata.nextLink"]) || undefined;
        const deltaLink = asString(body["@odata.deltaLink"]);
        if (!next && deltaLink) watermark = deltaLink;
      }

      return ok({
        items: cap ? items.slice(0, cap) : items,
        ...(watermark ? { nextCursor: watermark } : {}),
      });
    },

    async listTeamsThreads({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: Microsoft365Record[]; nextCursor?: string }>> {
      const { lowerBound, upperBound, cap } = resolveBounds(window);

      // First list the user's chats, then read each chat's messages and roll them into one thread record.
      const chatsRes = await getJson(`${userBase}/chats?$top=${PAGE_SIZE}`);
      if (!chatsRes.ok) return chatsRes;
      const chatIds: string[] = [];
      {
        let next: string | undefined = undefined;
        let body = asRecord(chatsRes.data);
        for (let page = 0; page < MAX_PAGES; page++) {
          for (const raw of asArray(body["value"])) {
            const id = asString(asRecord(raw).id);
            if (id) chatIds.push(id);
          }
          next = asString(body["@odata.nextLink"]) || undefined;
          if (!next) break;
          const more = await getJson(next);
          if (!more.ok) return more;
          body = asRecord(more.data);
        }
      }

      const items: Microsoft365Record[] = [];
      let watermark = lowerBound?.toISOString();

      for (const chatId of chatIds) {
        const msgsRes = await getJson(
          `/chats/${encodeURIComponent(chatId)}/messages?$top=${PAGE_SIZE}`,
        );
        if (!msgsRes.ok) return msgsRes;
        const msgBody = asRecord(msgsRes.data);
        const messages = asArray(msgBody["value"]);

        const parts: string[] = [];
        const handles = new Set<string>();
        let latest: Date | null = null;
        let messageCount = 0;

        for (const raw of messages) {
          const msg = asRecord(raw);
          const createdStr = asString(msg.createdDateTime);
          const created = isValidDate(createdStr) ? new Date(createdStr) : null;
          if (created && lowerBound && created.getTime() <= lowerBound.getTime()) continue;
          if (created && upperBound && created.getTime() > upperBound.getTime()) continue;

          const text = bodyToText(msg.body);
          if (text) parts.push(text);
          const sender = asRecord(asRecord(msg.from).user);
          const senderHandle =
            asString(sender.id) || asString(sender.displayName);
          if (senderHandle) handles.add(senderHandle);
          messageCount += 1;
          if (created && (!latest || created > latest)) latest = created;
        }

        if (parts.length === 0) continue;
        watermark = advance(watermark, latest);
        items.push({
          externalId: chatId,
          occurredAt: latest,
          rawText: parts.join("\n"),
          participantHandles: Array.from(handles),
          permalink: teamsChatPermalink(chatId),
          messageCount,
          lastMessageDirection: "INBOUND",
        });
        if (cap && items.length >= cap) break;
      }

      return ok({
        items: cap ? items.slice(0, cap) : items,
        ...(watermark ? { nextCursor: watermark } : {}),
      });
    },
  };

  // Only attempt body extraction for text-ish / office MIME types or extensions; binary media (images,
  // video) are skipped, so name + path remain the raw substrate for them.
  function isExtractableMime(mime: string, name: string): boolean {
    if (
      mime.startsWith("text/") ||
      mime.includes("json") ||
      mime.includes("xml") ||
      mime.includes("markdown") ||
      mime.includes("word") ||
      mime.includes("officedocument") ||
      mime.includes("opendocument") ||
      mime.includes("pdf")
    ) {
      return true;
    }
    const lower = name.toLowerCase();
    return [".txt", ".md", ".csv", ".json", ".docx", ".doc", ".pptx", ".xlsx"].some(
      (ext) => lower.endsWith(ext),
    );
  }
}

// Sanitize a Graph web link: keep only https URLs and strip any query / fragment so a SAS-style token
// (or any sharing parameter) can never become durable on a permalink. Returns "" on any rejection.
function safeWebLink(url: string): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

// A stable, token-free deep link for a Teams chat thread. The chat id is an opaque Graph id, not a
// secret; no SAS token is involved.
function teamsChatPermalink(chatId: string): string {
  return `https://teams.microsoft.com/l/chat/${encodeURIComponent(chatId)}`;
}

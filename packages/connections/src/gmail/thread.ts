// Pure Gmail thread fetch + mark-read mechanics. Lifted-adapted from the predecessor
// communication/providers/gmail/thread.ts. The `../types` import is localized to ./types.js; the
// dependency-injected transport + repository ports are kept.

import { err, ok, type AppResult } from "@connectai/result";
import type {
  LiveConversationMessage,
  LiveConversationThread,
} from "./types.js";

export type GmailThreadTransport = {
  fetchThread(input: {
    accessToken: string;
    threadId: string;
  }): Promise<{ ok: boolean; status: number; data: unknown }>;
  markThreadRead(input: {
    accessToken: string;
    threadId: string;
  }): Promise<{ ok: boolean; status: number; data: unknown }>;
};

export type GmailThreadRepository = {
  getAccountAccessToken(args: {
    workspaceId: string;
    providerAccountId: string;
  }): Promise<AppResult<string>>;
};

function decodeBase64Url(value: string): string {
  return Buffer.from(value, "base64url").toString("utf8");
}

// Read this payload node's own decoded body.data (the leaf body), or "" when it carries none.
function ownBodyData(record: Record<string, unknown>): string {
  const body = record["body"];
  if (
    body &&
    typeof body === "object" &&
    typeof (body as { data?: unknown }).data === "string"
  ) {
    return decodeBase64Url((body as { data: string }).data);
  }
  return "";
}

// Walk the MIME tree and return the decoded data of the first part whose mimeType matches `want`
// (case-insensitive), recursing into multipart containers. Returns "" when no such part exists.
function findPartByMime(payload: unknown, want: string): string {
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  const mime = typeof record["mimeType"] === "string" ? (record["mimeType"] as string) : "";
  if (mime.toLowerCase() === want) {
    const data = ownBodyData(record);
    if (data) return data;
  }
  const parts = Array.isArray(record["parts"]) ? record["parts"] : [];
  for (const part of parts) {
    const found = findPartByMime(part, want);
    if (found) return found;
  }
  return "";
}

// S6: PREFER the text/plain MIME part (a clean source), so the HTML-strip in cleanRawText is rarely
// needed downstream. Recurse the payload, pick the first text/plain part's decoded data when present,
// fall back to the first text/html part, then fall back to the top-level body.data. cleanRawText (run
// inside windowRawText) still cleans whatever this returns as defense in depth, but text/plain gives
// the prose the owner actually reads without markup. The returned body remains transient input only
// (it feeds the synthesizer and the rawChunks windower); it is never durable outside rawChunks.
function extractBodyFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const plain = findPartByMime(payload, "text/plain");
  if (plain) return plain;
  const html = findPartByMime(payload, "text/html");
  if (html) return html;
  // Fallback: the top-level body.data (a single-part message with no per-part mimeType match).
  const record = payload as Record<string, unknown>;
  const top = ownBodyData(record);
  if (top) return top;
  // Last resort: depth-first first leaf body anywhere in the tree (keeps prior behavior for odd shapes).
  const parts = Array.isArray(record["parts"]) ? record["parts"] : [];
  for (const part of parts) {
    const text = extractBodyFromPayload(part);
    if (text) return text;
  }
  return "";
}

export { extractBodyFromPayload };

// Case-insensitive header lookup over a Gmail payload's `headers` array ([{ name, value }]). Returns
// the first matching value, or null when the payload carries no such header.
function findHeader(payload: unknown, name: string): string | null {
  if (!payload || typeof payload !== "object") return null;
  const headers = (payload as Record<string, unknown>)["headers"];
  if (!Array.isArray(headers)) return null;
  const target = name.toLowerCase();
  for (const header of headers) {
    if (!header || typeof header !== "object") continue;
    const h = header as { name?: unknown; value?: unknown };
    if (typeof h.name === "string" && h.name.toLowerCase() === target) {
      return typeof h.value === "string" ? h.value : null;
    }
  }
  return null;
}

// Split an RFC-5322 address-list header value into individual address strings, splitting only on
// commas that are OUTSIDE angle brackets AND outside double-quoted display names (so neither
// "Name, Inc <a@b>, Other <c@d>" nor a quoted "Doe, Jane" <jane@a.com> is torn apart on the inner
// comma). Trims each entry and drops empties. These values are transient PII consumed only by the
// per-person hash; they are never durable (database rules section 2).
export function splitAddressList(value: string | null): string[] {
  if (!value) return [];
  const parts: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let current = "";
  for (const ch of value) {
    // A double quote toggles quoted-display-name state (RFC-5322 quoted-string). While inside
    // quotes, commas are part of the display name and must not split.
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === "<") depth += 1;
    else if (!inQuotes && ch === ">") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0 && !inQuotes) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function parseGmailMessage(
  message: Record<string, unknown>,
): LiveConversationMessage {
  const internalDate =
    typeof message["internalDate"] === "string" &&
    Number.isFinite(Number(message["internalDate"]))
      ? new Date(Number(message["internalDate"]))
      : null;
  const labelIds = Array.isArray(message["labelIds"]) ? message["labelIds"] : [];
  const payload = message["payload"];
  // Transient PII: extracted here, consumed by the per-person hash in read(), never durable.
  return {
    direction: labelIds.includes("SENT") ? "OUTBOUND" : "INBOUND",
    sentAt: internalDate,
    transientBody: extractBodyFromPayload(payload),
    transientFrom: findHeader(payload, "from"),
    transientTo: splitAddressList(findHeader(payload, "to")),
    transientCc: splitAddressList(findHeader(payload, "cc")),
  };
}

export function parseGmailThread(input: {
  providerAccountId: string;
  externalConversationId: string;
  data: unknown;
}): AppResult<LiveConversationThread> {
  if (!input.data || typeof input.data !== "object") {
    return err({
      code: "GMAIL_THREAD_MALFORMED",
      message: "Gmail thread returned no data",
      statusHint: 502,
    });
  }
  const record = input.data as Record<string, unknown>;
  const messages = Array.isArray(record["messages"])
    ? record["messages"].filter(
        (message): message is Record<string, unknown> =>
          Boolean(message && typeof message === "object"),
      )
    : [];

  return ok({
    externalConversationId: input.externalConversationId,
    providerAccountId: input.providerAccountId,
    channel: "EMAIL",
    messages: messages.map(parseGmailMessage),
  });
}

export async function fetchGmailConversation(args: {
  workspaceId: string;
  providerAccountId: string;
  externalConversationId: string;
  repository: GmailThreadRepository;
  transport: GmailThreadTransport;
}): Promise<AppResult<LiveConversationThread>> {
  const accessToken = await args.repository.getAccountAccessToken({
    workspaceId: args.workspaceId,
    providerAccountId: args.providerAccountId,
  });
  if (!accessToken.ok) return accessToken;

  const response = await args.transport.fetchThread({
    accessToken: accessToken.data,
    threadId: args.externalConversationId,
  });
  if (!response.ok) {
    return err({
      code: "GMAIL_THREAD_FETCH_FAILED",
      message: `Gmail thread fetch returned ${response.status}`,
      statusHint: response.status === 401 ? 412 : 502,
    });
  }

  return parseGmailThread({
    providerAccountId: args.providerAccountId,
    externalConversationId: args.externalConversationId,
    data: response.data,
  });
}

export async function markGmailThreadRead(args: {
  workspaceId: string;
  providerAccountId: string;
  externalConversationId: string;
  repository: GmailThreadRepository;
  transport: GmailThreadTransport;
}): Promise<AppResult<void>> {
  const accessToken = await args.repository.getAccountAccessToken({
    workspaceId: args.workspaceId,
    providerAccountId: args.providerAccountId,
  });
  if (!accessToken.ok) return accessToken;

  const response = await args.transport.markThreadRead({
    accessToken: accessToken.data,
    threadId: args.externalConversationId,
  });
  if (!response.ok) {
    return err({
      code: "GMAIL_MARK_READ_FAILED",
      message: `Gmail mark-read returned ${response.status}`,
      statusHint: response.status === 401 ? 412 : 502,
    });
  }
  return ok(undefined);
}

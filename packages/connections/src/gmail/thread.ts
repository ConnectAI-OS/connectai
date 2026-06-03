// Pure Gmail thread fetch + mark-read mechanics. Lifted-adapted from the Stafr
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

function extractBodyFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  const body = record["body"];
  if (
    body &&
    typeof body === "object" &&
    typeof (body as { data?: unknown }).data === "string"
  ) {
    return decodeBase64Url((body as { data: string }).data);
  }
  const parts = Array.isArray(record["parts"]) ? record["parts"] : [];
  for (const part of parts) {
    const text = extractBodyFromPayload(part);
    if (text) return text;
  }
  return "";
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
  return {
    direction: labelIds.includes("SENT") ? "OUTBOUND" : "INBOUND",
    sentAt: internalDate,
    transientBody: extractBodyFromPayload(message["payload"]),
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

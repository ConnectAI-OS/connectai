// Pure Gmail conversation-search mechanics. Lifted-adapted from the Stafr
// communication/providers/gmail/search.ts. The dependency-injected transport + repository ports are
// kept (that is what makes these functions pure and unit-testable). Adaptations:
//   - The `../types` import is localized to ./types.js.
//   - The repository port is reshaped to CoBrain's (workspaceId, providerAccountId) access: a
//     single ProviderAccount carries both its access token (via the vault-backed credential) and
//     its own mailbox address, so the Stafr `getEmailAddressForChannel(communicationChannelId)`
//     split is collapsed into `getAccountEmailAddress(workspaceId, providerAccountId)`.

import { err, ok, type AppResult } from "@cobrain/result";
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
};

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

export function buildGmailConversationSearchQuery(emailAddress: string): string {
  const normalized = emailAddress.trim().toLowerCase();
  return `{from:${normalized} to:${normalized} cc:${normalized} bcc:${normalized}}`;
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

  const response = await args.transport.searchThreads({
    accessToken: accessToken.data,
    query: buildGmailConversationSearchQuery(emailAddress.data),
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
    if (summary) summaries.push(summary);
  }

  return ok(summaries);
}

// Reply / new-conversation orchestration over an injected send fn. Lifted-adapted from the predecessor
// communication/providers/gmail/send.ts. The DI shape is kept: the injected `send` is the
// vault-backed sender composed in the route/service layer (resolve refreshToken from
// readSecret(cred_<id>), then call sendGmailMessage). Adaptations: the predecessor `leadId` /
// `communicationChannelId` / `deleteDraftAndRecordSent` couplings are dropped; access is keyed on
// (workspaceId, providerAccountId, externalConversationId). All sends funnel through this one
// orchestration so a future action ledger has a single call site.

import { err, ok, type AppResult } from "@connectai/result";

type GmailSendResult = {
  messageId: string;
  threadId: string;
};

type SendGmailMessageFn = (input: {
  workspaceId: string;
  credentialId: string;
  refreshToken: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
}) => Promise<AppResult<GmailSendResult>>;

export type GmailReplyRepository = {
  getReplyContext(args: {
    workspaceId: string;
    providerAccountId: string;
    externalConversationId: string;
  }): Promise<
    AppResult<{
      refreshToken: string;
      credentialId: string;
      from: string;
      to: string;
      subject: string | null;
      inReplyTo: string | null;
      references: string | null;
    }>
  >;
};

export type GmailNewConversationRepository = {
  getNewConversationContext(args: {
    workspaceId: string;
    providerAccountId: string;
    to: string;
  }): Promise<
    AppResult<{
      refreshToken: string;
      credentialId: string;
      from: string;
      to: string;
    }>
  >;
};

export async function sendGmailConversationReply(args: {
  workspaceId: string;
  providerAccountId: string;
  externalConversationId: string;
  body: string;
  subject?: string;
  repository: GmailReplyRepository;
  send?: SendGmailMessageFn;
}): Promise<AppResult<GmailSendResult>> {
  const bodyCheck = assertGmailReplyBody(args.body);
  if (!bodyCheck.ok) return bodyCheck;

  const context = await args.repository.getReplyContext({
    workspaceId: args.workspaceId,
    providerAccountId: args.providerAccountId,
    externalConversationId: args.externalConversationId,
  });
  if (!context.ok) return context;

  if (!args.send) {
    return err({
      code: "GMAIL_SEND_NOT_INTEGRATED",
      message: "Gmail send requires an injected metadata-only send transport",
      statusHint: 501,
    });
  }
  return args.send({
    workspaceId: args.workspaceId,
    credentialId: context.data.credentialId,
    refreshToken: context.data.refreshToken,
    from: context.data.from,
    to: context.data.to,
    subject: context.data.subject ?? args.subject ?? "",
    body: args.body,
    threadId: args.externalConversationId,
    inReplyTo: context.data.inReplyTo ?? undefined,
    references: context.data.references ?? undefined,
  });
}

export async function sendGmailNewConversation(args: {
  workspaceId: string;
  providerAccountId: string;
  to: string;
  body: string;
  subject: string;
  repository: GmailNewConversationRepository;
  send?: SendGmailMessageFn;
}): Promise<AppResult<GmailSendResult>> {
  const context = await args.repository.getNewConversationContext({
    workspaceId: args.workspaceId,
    providerAccountId: args.providerAccountId,
    to: args.to,
  });
  if (!context.ok) return context;

  if (!args.send) {
    return err({
      code: "GMAIL_SEND_NOT_INTEGRATED",
      message: "Gmail send requires an injected metadata-only send transport",
      statusHint: 501,
    });
  }

  return args.send({
    workspaceId: args.workspaceId,
    credentialId: context.data.credentialId,
    refreshToken: context.data.refreshToken,
    from: context.data.from,
    to: context.data.to,
    subject: args.subject,
    body: args.body,
  });
}

export function assertGmailReplyBody(body: string): AppResult<void> {
  if (!body.trim()) {
    return err({
      code: "GMAIL_REPLY_EMPTY",
      message: "Gmail reply body is required",
      statusHint: 400,
    });
  }
  return ok(undefined);
}

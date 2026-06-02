// GmailConnector: the F5 reshape of the Stafr Gmail communication adapter into the generic
// Connector contract (connectors-core). Same DI shape as the Stafr adapter ({ repository,
// searchTransport, threadTransport, send }) so it stays unit-testable without network. The
// messaging surface (conversations / replies / markRead / ensureWatch / webhooks) is collapsed to
// the four Connector methods; markRead / ensureWatch / webhook coupling and the Stafr
// lead/contact/Instagram couplings are dropped.
//
// PRIVACY (database rules section 2, the load-bearing change): read() runs search + thread-fetch,
// extracts each message body via the lifted extractBodyFromPayload mechanics, synthesizes derived
// text from those bodies, and then DISCARDS the raw bodies. The returned LakeRecord carries ONLY
// the synthesized text + a { provider: 'GMAIL', externalId: threadId } breadcrumb + an opaque
// participantsHash. Raw bodies, subjects, snippets, sender/attendee display names and email
// addresses, and per-message provider ids never appear in the returned record. Stafr's transient*
// fields are dropped entirely.

import { err, ok, type AppResult } from "@cobrain/result";
import type {
  Connector,
  CapabilityDescriptor,
  LakeRecord,
  ActionOutcome,
  ConnectionStatus,
  ReadQuery,
  ConnectorAction,
} from "@cobrain/connectors-core";
import {
  GMAIL_OMNICHANNEL_SCOPES,
  hasRequiredGmailOmnichannelScopes,
} from "../gmail/scopes.js";
import {
  searchGmailConversationsForAccount,
  type GmailSearchRepository,
  type GmailSearchTransport,
} from "../gmail/search.js";
import {
  fetchGmailConversation,
  type GmailThreadRepository,
  type GmailThreadTransport,
} from "../gmail/thread.js";
import {
  assertGmailReplyBody,
  sendGmailConversationReply,
  sendGmailNewConversation,
  type GmailNewConversationRepository,
  type GmailReplyRepository,
} from "../gmail/send.js";
import { hashParticipants } from "./privacy.js";

const GMAIL_CONNECTOR_ID = "gmail";
const GMAIL_PROVIDER = "GMAIL";

// A pluggable synthesizer (raw -> derived). The default is a thin redacting fallback so the
// contract is body-free at the boundary even before the real F6 synthesizer lands; either way a raw
// body never crosses the durable boundary. The synthesizer is the ONLY code that sees the raw body,
// and its output is the only thing that reaches a LakeRecord.
export type GmailSynthesize = (input: {
  messages: ReadonlyArray<{
    direction: "INBOUND" | "OUTBOUND";
    sentAt: Date | null;
    body: string;
  }>;
}) => string;

// Default synthesizer for F5: emit a non-verbatim derived summary (message count + direction
// breakdown). Deliberately does NOT echo any body text, so even the fallback path cannot leak a raw
// body. The real summarizer is wired when F6 lands.
const defaultSynthesize: GmailSynthesize = ({ messages }) => {
  const inbound = messages.filter((m) => m.direction === "INBOUND").length;
  const outbound = messages.filter((m) => m.direction === "OUTBOUND").length;
  return `Email thread with ${messages.length} message(s) (${inbound} inbound, ${outbound} outbound).`;
};

// Provider participant inputs that feed the opaque participantsHash. Resolving them is the host's
// job (it has the live thread / repository); the connector hashes-and-discards them and never
// returns them.
export type GmailParticipantsResolver = (args: {
  workspaceId: string;
  providerAccountId: string;
  externalConversationId: string;
}) => Promise<string[]>;

export type GmailConnectorDeps = {
  repository?: GmailSearchRepository &
    GmailThreadRepository &
    GmailReplyRepository &
    GmailNewConversationRepository;
  searchTransport?: GmailSearchTransport;
  threadTransport?: GmailThreadTransport;
  // Vault-backed send fn composed in the live factory.
  send?: GmailSendFn;
  // Token-refresh probe for healthCheck; resolves a fresh access token or fails on revoke/expiry.
  refreshProbe?: () => Promise<AppResult<string>>;
  // The granted scopes for this connection; drives capabilities() and the healthCheck scope gate.
  grantedScopes?: string | readonly string[];
  synthesize?: GmailSynthesize;
  resolveParticipants?: GmailParticipantsResolver;
};

export type GmailSendFn = (input: {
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
}) => Promise<AppResult<{ messageId: string; threadId: string }>>;

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "GMAIL_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class GmailConnector implements Connector {
  constructor(private readonly deps: GmailConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: GMAIL_CONNECTOR_ID,
      provider: GMAIL_PROVIDER,
      reads: ["email.thread"],
      actions: ["email.send"],
      scopes: this.deps.grantedScopes
        ? [...(typeof this.deps.grantedScopes === "string"
            ? this.deps.grantedScopes.split(/\s+/).filter(Boolean)
            : this.deps.grantedScopes)]
        : [...GMAIL_OMNICHANNEL_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<LakeRecord[]>> {
    if (query.kind !== "email.thread") {
      return err({
        code: "GMAIL_READ_KIND_UNSUPPORTED",
        message: `GmailConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.repository || !this.deps.searchTransport || !this.deps.threadTransport) {
      return notIntegrated("Gmail read");
    }

    const summaries = await searchGmailConversationsForAccount({
      workspaceId: query.workspaceId,
      providerAccountId: query.providerAccountId,
      repository: this.deps.repository,
      transport: this.deps.searchTransport,
    });
    if (!summaries.ok) return summaries;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const summary of summaries.data) {
      const thread = await fetchGmailConversation({
        workspaceId: query.workspaceId,
        providerAccountId: query.providerAccountId,
        externalConversationId: summary.externalConversationId,
        repository: this.deps.repository,
        transport: this.deps.threadTransport,
      });
      if (!thread.ok) return thread;

      // SYNTHESIZE-AND-DISCARD: the raw bodies live only inside `synthesisInput`, are passed to the
      // synthesizer, and go out of scope at the end of this iteration. They are NEVER placed on the
      // LakeRecord.
      const synthesisInput = thread.data.messages.map((message) => ({
        direction: message.direction,
        sentAt: message.sentAt,
        body: message.transientBody,
      }));
      const derived = synthesize({ messages: synthesisInput });

      // The participants hash is built from raw labels the host resolves transiently, then dropped.
      // The Stafr transientParticipantLabels on the summary are deliberately NOT used as durable
      // output; they only feed the one-way hash here.
      const rawParticipants = this.deps.resolveParticipants
        ? await this.deps.resolveParticipants({
            workspaceId: query.workspaceId,
            providerAccountId: query.providerAccountId,
            externalConversationId: summary.externalConversationId,
          })
        : (summary.transientParticipantLabels ?? []);
      const participantsHash = hashParticipants(rawParticipants);

      records.push({
        connectorId: GMAIL_CONNECTOR_ID,
        kind: "email.thread",
        derived,
        breadcrumb: {
          provider: GMAIL_PROVIDER,
          externalId: summary.externalConversationId,
          permalink: `https://mail.google.com/mail/u/0/#all/${summary.externalConversationId}`,
        },
        occurredAt: summary.lastMessageAt,
        ...(participantsHash ? { participantsHash } : {}),
      });
    }

    return ok(records);
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    if (action.kind !== "email.send") {
      return err({
        code: "GMAIL_ACT_KIND_UNSUPPORTED",
        message: `GmailConnector cannot act on kind '${action.kind}'`,
        statusHint: 400,
      });
    }
    const bodyCheck = assertGmailReplyBody(action.body);
    if (!bodyCheck.ok) return bodyCheck;
    if (!this.deps.repository) return notIntegrated("Gmail send");

    // Reply into an existing thread, or open a new conversation when no thread id is supplied.
    if (action.externalConversationId) {
      const sent = await sendGmailConversationReply({
        workspaceId: action.workspaceId,
        providerAccountId: action.providerAccountId,
        externalConversationId: action.externalConversationId,
        body: action.body,
        subject: action.subject,
        repository: this.deps.repository,
        send: this.deps.send,
      });
      if (!sent.ok) return sent;
      return ok({ status: "SUBMITTED", externalId: sent.data.threadId });
    }

    if (!action.to) {
      return err({
        code: "GMAIL_SEND_RECIPIENT_MISSING",
        message: "A recipient is required to start a new Gmail conversation",
        statusHint: 400,
      });
    }
    const sent = await sendGmailNewConversation({
      workspaceId: action.workspaceId,
      providerAccountId: action.providerAccountId,
      to: action.to,
      body: action.body,
      subject: action.subject ?? "",
      repository: this.deps.repository,
      send: this.deps.send,
    });
    if (!sent.ok) return sent;
    return ok({ status: "SUBMITTED", externalId: sent.data.threadId });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    // Scope gate first: an insufficient-scope grant is an ACTION_REQUIRED re-consent, not an error.
    if (
      this.deps.grantedScopes !== undefined &&
      !hasRequiredGmailOmnichannelScopes(this.deps.grantedScopes)
    ) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: "Gmail connection is missing required scopes; re-authorize to grant them.",
      });
    }

    if (!this.deps.refreshProbe) return notIntegrated("Gmail health check");

    const refreshed = await this.deps.refreshProbe();
    if (refreshed.ok) return ok({ state: "HEALTHY" });

    // A refresh failure is the canonical re-auth signal (expired / revoked / invalid_grant). Map it
    // to ACTION_REQUIRED, not a thrown error and not ERROR: the owner must re-authorize.
    return ok({
      state: "ACTION_REQUIRED",
      reason: `Gmail token refresh failed (${refreshed.error.code}); re-authorize the connection.`,
    });
  }
}

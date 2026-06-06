// GmailConnector: the F5 reshape of the Stafr Gmail communication adapter into the generic
// Connector contract (connectors-core). Same DI shape as the Stafr adapter ({ repository,
// searchTransport, threadTransport, send }) so it stays unit-testable without network. The
// messaging surface (conversations / replies / markRead / ensureWatch / webhooks) is collapsed to
// the four Connector methods; markRead / ensureWatch / webhook coupling and the Stafr
// lead/contact/Instagram couplings are dropped.
//
// PRIVACY (database rules section 2, GOVERNED-RAW): read() runs search + thread-fetch, extracts each
// message body via the lifted extractBodyFromPayload mechanics, and synthesizes derived text from
// those bodies. Under governed-raw (founder decision 2026-06-05) it ALSO emits the raw thread text on
// the dedicated `rawChunks` field (the durable retrieval substrate, database rules section 2, allowed
// durable: chunked raw provider content), token-windowed with NO email stripping (raw belongs there).
// Everything else stays derived/handle-only: the returned LakeRecord's `derived` is synthesized text,
// the breadcrumb is { provider: 'GMAIL', externalId: threadId }, participantsHash is opaque, and
// participant labels follow the section-2 carve-out. Raw bodies, subjects, snippets, sender/attendee
// display names and email addresses, and per-message provider ids never appear in any NON-rawChunks
// field. Stafr's transient* fields are dropped entirely.
//
// S2 NOTE: only the Gmail seam emits rawChunks in S2; other connectors stay synthesize-and-discard
// until they adopt the same pattern (DEFERRED, S2-verification.md). Encryption-at-rest of the durable
// raw zone is a PROD-DEPLOY precondition for the first production durable-raw write (DEFERRED).

import { err, ok, type AppResult } from "@connectai/result";
import type {
  Connector,
  CapabilityDescriptor,
  LakeRecord,
  RawChunkRef,
  ReadResult,
  ActionOutcome,
  ConnectionStatus,
  ReadQuery,
  ConnectorAction,
} from "@connectai/connectors-core";
import {
  GMAIL_OMNICHANNEL_SCOPES,
  hasRequiredGmailOmnichannelScopes,
} from "../gmail/scopes.js";
import {
  searchGmailConversationsForAccount,
  listGmailHistoryDelta,
  getGmailProfileHistoryId,
  type GmailSearchRepository,
  type GmailSearchTransport,
  type GmailSearchWindow,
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
import {
  normalizeGrantedScopes,
  refreshProbeToStatus,
  buildParticipantRefs,
} from "./connector-helpers.js";

const GMAIL_CONNECTOR_ID = "gmail";
const GMAIL_PROVIDER = "GMAIL";

// A pluggable synthesizer (raw -> derived). The default is a thin redacting fallback so the
// contract is body-free at the boundary even before the real F6 synthesizer lands; either way a raw
// body never crosses the durable boundary. The synthesizer is the ONLY code that sees the raw body,
// and its output is the only thing that reaches a LakeRecord.
// All inputs here are RAW + TRANSIENT (subject, body): they are seen ONLY inside the synthesizer and
// MUST NOT be echoed into the returned derived string (database rules section 2). `subject` is the
// raw thread subject when the host can resolve it; it is optional because the thread-fetch path may
// not carry it. The synthesizer is the only code that sees these raw values, and its output is the
// only thing that reaches a LakeRecord. The synthesizer may be async (e.g. a local-model call).
export type GmailSynthesize = (input: {
  subject?: string | null;
  messages: ReadonlyArray<{
    direction: "INBOUND" | "OUTBOUND";
    sentAt: Date | null;
    subject?: string | null;
    body: string;
  }>;
}) => string | Promise<string>;

// Default synthesizer for F5: emit a non-verbatim derived summary (message count + direction
// breakdown). Deliberately does NOT echo any body text, so even the fallback path cannot leak a raw
// body. The real summarizer is wired when F6 lands.
const defaultSynthesize: GmailSynthesize = ({ messages }) => {
  const inbound = messages.filter((m) => m.direction === "INBOUND").length;
  const outbound = messages.filter((m) => m.direction === "OUTBOUND").length;
  return `Email thread with ${messages.length} message(s) (${inbound} inbound, ${outbound} outbound).`;
};

// GOVERNED-RAW raw windowing (database rules section 2, allowed durable: chunked raw provider
// content). Token-window the raw thread text into ~512-token chunks with a small overlap, with NO
// email stripping (raw is the durable substrate; stripping defeats lexical recall of exact addresses
// / invoice numbers). The token estimate is the same 4-chars/token heuristic the derived chunker
// uses, so ~512 tokens is ~2048 chars. Windowing on whitespace where possible keeps tokens intact.
// The connector does the windowing in-process from the raw it already holds (the same bodies it feeds
// the synthesizer), so raw is built and emitted on rawChunks without a separate fetch.
const RAW_CHUNK_CHARS = 2048; // ~512 tokens at 4 chars/token
const RAW_CHUNK_OVERLAP_CHARS = 200; // small overlap so a fact at a window boundary is not split out

export function windowRawText(
  raw: string,
  opts: { maxChars?: number; overlapChars?: number } = {},
): RawChunkRef[] {
  const maxChars = opts.maxChars ?? RAW_CHUNK_CHARS;
  const overlap = Math.min(opts.overlapChars ?? RAW_CHUNK_OVERLAP_CHARS, Math.floor(maxChars / 2));
  const text = raw; // NO stripEmails: this is the governed raw path.
  if (text.trim().length === 0) return [];
  if (text.length <= maxChars) {
    return [{ text, seq: 0, startOffset: 0, endOffset: text.length }];
  }
  const chunks: RawChunkRef[] = [];
  let start = 0;
  let seq = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    // Prefer to cut on whitespace within the window (avoid splitting a token) when not at the very end.
    if (end < text.length) {
      const ws = text.lastIndexOf(" ", end);
      if (ws > start) end = ws;
    }
    const slice = text.slice(start, end);
    chunks.push({ text: slice, seq: seq++, startOffset: start, endOffset: end });
    if (end >= text.length) break;
    // Advance with overlap, but always make forward progress.
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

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
  // Optional owner-identity resolver for the activity-graph per-person edges. When present, read()
  // marks the participant whose raw identifier matches as isOwnerSide. The returned identity is a raw
  // address consumed only by matchesIdentity inside read() (transient PII), never placed on a
  // LakeRecord (database rules section 2).
  resolveOwnerIdentity?: (args: {
    workspaceId: string;
    providerAccountId: string;
  }) => Promise<string | undefined>;
  // Optional DEFAULT page cap on how many in-window threads read() fetches + synthesizes, used only
  // when a ReadQuery supplies no window.limit. The M3 orchestrator passes the page size via
  // query.window.limit (a backfill page bound); this dep is the fallback for an unbounded call (e.g.
  // a smoke run). It is NOT a most-recent-N default: the window (after/before/sinceCursor) scopes
  // the result, and the cap only bounds the synthesis cost within that window. A non-positive value
  // is treated as "no cap". (M3 fixed the window bug: read() honors the date/cursor window; this cap
  // never overrides or substitutes for that window.)
  limit?: number;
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
      scopes: normalizeGrantedScopes(
        this.deps.grantedScopes,
        GMAIL_OMNICHANNEL_SCOPES,
      ),
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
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
    const searchTransport = this.deps.searchTransport;
    const repository = this.deps.repository;

    const window = query.window;
    // The date window (cold-start / reconcile) bounds the mailbox search; absent for incremental.
    const dateWindow: GmailSearchWindow | undefined =
      window && (window.after || window.before)
        ? { ...(window.after ? { after: window.after } : {}), ...(window.before ? { before: window.before } : {}) }
        : undefined;

    // The advanced cursor watermark this read returns (Gmail historyId). On the incremental path it
    // is the delta's newHistoryId; on the date-window / full path it is the mailbox's current
    // profile historyId (so the next tick can go incremental). cursorReset signals the orchestrator
    // to reseed a persisted cursor that the provider had expired.
    let nextCursor: string | undefined;
    let cursorReset = false;

    // --- Resolve the in-window summaries (incremental delta vs date-window / full search) ---
    let summaries: Awaited<ReturnType<typeof searchGmailConversationsForAccount>>;
    if (window?.sinceCursor) {
      // INCREMENTAL: list the changed thread ids since the cursor, then resolve summaries for only
      // those. An expired cursor (Gmail 404) flips to a bounded date-window re-read + cursorReset.
      const token = await repository.getAccountAccessToken({
        workspaceId: query.workspaceId,
        providerAccountId: query.providerAccountId,
      });
      if (!token.ok) return token;
      const delta = await listGmailHistoryDelta({
        accessToken: token.data,
        startHistoryId: window.sinceCursor,
        transport: searchTransport,
      });
      if (!delta.ok) return delta;

      if (delta.data.expired) {
        // History pruned: reconcile over the supplied date window (the orchestrator passes a bounded
        // reconcile window on a reset), or, lacking one, fall back to a full mailbox search.
        cursorReset = true;
        summaries = await searchGmailConversationsForAccount({
          workspaceId: query.workspaceId,
          providerAccountId: query.providerAccountId,
          repository,
          transport: searchTransport,
          ...(dateWindow ? { window: dateWindow } : {}),
        });
        const fresh = await getGmailProfileHistoryId({ accessToken: token.data, transport: searchTransport });
        if (fresh) nextCursor = fresh;
      } else {
        nextCursor = delta.data.newHistoryId ?? window.sinceCursor;
        summaries = await searchGmailConversationsForAccount({
          workspaceId: query.workspaceId,
          providerAccountId: query.providerAccountId,
          repository,
          transport: searchTransport,
          threadIds: delta.data.changedThreadIds,
        });
      }
    } else {
      // DATE-WINDOW (cold-start / reconcile) or unbounded: the mailbox search, scoped by the window.
      summaries = await searchGmailConversationsForAccount({
        workspaceId: query.workspaceId,
        providerAccountId: query.providerAccountId,
        repository,
        transport: searchTransport,
        ...(dateWindow ? { window: dateWindow } : {}),
      });
      // Seed the historyId watermark so the NEXT tick can go incremental.
      const token = await repository.getAccountAccessToken({
        workspaceId: query.workspaceId,
        providerAccountId: query.providerAccountId,
      });
      if (token.ok) {
        const fresh = await getGmailProfileHistoryId({ accessToken: token.data, transport: searchTransport });
        if (fresh) nextCursor = fresh;
      }
    }
    if (!summaries.ok) return summaries;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    // The page cap bounds synthesis cost WITHIN the window (a backfill page size or smoke cap). It
    // is NOT a most-recent-N substitute for the window: the window already scoped the result; this
    // only caps how many of those in-window threads we synthesize this call. query.window.limit
    // wins; the connector dep is the fallback for an unbounded call. Order newest-first so a capped
    // page is deterministic. A summary with no lastMessageAt sorts last.
    const pageCap =
      window?.limit !== undefined && window.limit > 0
        ? window.limit
        : this.deps.limit !== undefined && this.deps.limit > 0
          ? this.deps.limit
          : undefined;
    const ordered = [...summaries.data].sort((a, b) => {
      const at = a.lastMessageAt?.getTime() ?? 0;
      const bt = b.lastMessageAt?.getTime() ?? 0;
      return bt - at;
    });
    const limited = pageCap !== undefined ? ordered.slice(0, pageCap) : ordered;

    for (const summary of limited) {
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
        // The raw thread subject (when the search resolved one) is transient input only: it feeds the
        // synthesizer and is NEVER placed on the LakeRecord (database rules section 2).
        subject: summary.transientTitle ?? null,
        body: message.transientBody,
      }));
      const derived = await synthesize({
        subject: summary.transientTitle ?? null,
        messages: synthesisInput,
      });

      // GOVERNED-RAW: reconstruct the raw thread text from the SAME transient bodies that fed the
      // synthesizer and token-window it onto rawChunks (database rules section 2, allowed durable:
      // chunked raw provider content). No stripEmails on this path: raw is the durable retrieval
      // substrate, so exact addresses / invoice numbers / SKUs stay intact for lexical recall. The
      // raw bodies still go out of scope at the end of this iteration for every OTHER field; only
      // rawChunks carries them forward. The subject is intentionally NOT inlined here (it is not part
      // of the message body substrate; the body is the recall surface), keeping the raw payload the
      // message bodies the owner actually wrote/received.
      const rawThreadText = synthesisInput
        .map((m) => m.body.trim())
        .filter((b) => b.length > 0)
        .join("\n\n");
      const rawChunks = windowRawText(rawThreadText);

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

      // Per-person activity-graph edges (Task 3): role-tagged opaque handles derived from each
      // message's transient From / To / Cc headers. The raw headers feed hashParticipant /
      // matchesIdentity inside buildParticipantRefs and go out of scope here; only opaque handles +
      // role + isOwnerSide (+ optional cc tag) reach the LakeRecord (database rules section 2).
      const ownerIdentity = this.deps.resolveOwnerIdentity
        ? await this.deps.resolveOwnerIdentity({
            workspaceId: query.workspaceId,
            providerAccountId: query.providerAccountId,
          })
        : undefined;
      const participants = buildParticipantRefs(thread.data.messages, ownerIdentity);

      // DERIVED thread metadata (M4): the direction of the MOST-RECENT message + the message count.
      // Computed from the SAME transient per-message { direction, sentAt } that fed the synthesizer
      // (synthesisInput), then the raw goes out of scope. The result is a direction enum + an integer,
      // never a body / subject / name, so it is allowed durable (database rules section 2). The
      // last message is the one with the greatest sentAt (ties / null sentAt fall back to thread
      // order, last element). messageCount counts the messages the thread fetch returned.
      const messageCount = synthesisInput.length;
      let lastMessageDirection: "INBOUND" | "OUTBOUND" | undefined;
      if (messageCount > 0) {
        let latest = synthesisInput[0]!;
        for (const m of synthesisInput) {
          const mt = m.sentAt?.getTime() ?? Number.NEGATIVE_INFINITY;
          const lt = latest.sentAt?.getTime() ?? Number.NEGATIVE_INFINITY;
          // >= so a later equal-or-greater timestamp (and the natural thread order on ties) wins,
          // landing on the last message in provider order when timestamps are absent / equal.
          if (mt >= lt) latest = m;
        }
        lastMessageDirection = latest.direction;
      }

      records.push({
        connectorId: GMAIL_CONNECTOR_ID,
        kind: "email.thread",
        derived,
        breadcrumb: {
          provider: GMAIL_PROVIDER,
          externalId: summary.externalConversationId,
          // URL-encode the interpolated id, matching the transport's encoding discipline (the id is
          // provider-controlled text, so never interpolate it raw into a URL).
          permalink: `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(summary.externalConversationId)}`,
        },
        occurredAt: summary.lastMessageAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(participants.length > 0 ? { participants } : {}),
        ...(lastMessageDirection ? { lastMessageDirection } : {}),
        ...(messageCount > 0 ? { messageCount } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
      });
    }

    return ok({
      records,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
      ...(cursorReset ? { cursorReset: true } : {}),
    });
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

    // A refresh failure is the canonical re-auth signal (expired / revoked / invalid_grant), mapped
    // to ACTION_REQUIRED (not a thrown error, not ERROR): the owner must re-authorize.
    return refreshProbeToStatus(this.deps.refreshProbe, "Gmail");
  }
}

// The single Connector contract from pivot section 2.4. The loop never learns which mechanism backs
// a connection: it resolves a Connector by id from the registry and calls these four methods. An
// ApiConnector (Gmail, Calendar) and a future BrowserConnector both satisfy this shape.
//
// PRIVACY (the load-bearing connector-contract constraint, GOVERNED-RAW, database rules section 2):
// a LakeRecord returned by read() carries derived/synthesized text plus a { provider, externalId,
// permalink } breadcrumb (database rules section 2, breadcrumbs) plus an opaque participantsHash
// (section 2, participant handles) plus optional opaque per-person participant edges. Under
// governed-raw (founder decision 2026-06-05) raw provider content ALSO crosses the seam, but ONLY in
// the dedicated `rawChunks` field (the durable retrieval substrate, database rules section 2, allowed
// durable: chunked raw provider content). Everywhere ELSE on a LakeRecord stays derived/handle-only:
// raw provider bodies, subjects, snippets, sender/attendee display names and email addresses, and
// per-message provider ids must NEVER appear in `derived`, `breadcrumb`, `participantsHash`, or any
// other non-`rawChunks` field. This mirrors how #95 added `participants` as a new privacy-governed
// field: a new durable carrier is added, the existing constraints are not relaxed field-by-field.
//
// S2 NOTE: S2 lands `rawChunks` on the Gmail seam only. Other connectors (Calendar, browser-agent,
// Slack, Notion, Granola) keep synthesize-and-discard until they adopt the same pattern (DEFERRED,
// S2-verification.md). Encryption-at-rest of the durable raw zone is a PROD-DEPLOY precondition for
// the first production durable-raw write (DEFERRED to the encryption track, not the dev code path).

import type { AppResult } from "@connectai/result";

// A connector-level health verdict. ACTION_REQUIRED is the re-auth / scope / refresh-failure state
// the owner must resolve; ERROR is a transient / upstream fault; HEALTHY is a clean refresh probe.
export type ConnectionStatus =
  | { state: "HEALTHY" }
  | { state: "ACTION_REQUIRED"; reason: string }
  | { state: "ERROR"; reason: string };

// What a connector can read and act on, plus the granted/required OAuth scopes that drive it. Static
// per connector implementation; the loop reads this to know which `kind`s are legal before calling.
export interface CapabilityDescriptor {
  // Stable registry key, e.g. 'gmail', 'google-calendar'.
  connectorId: string;
  // Coarse provider label, e.g. 'GMAIL', 'GOOGLE_CALENDAR'.
  provider: string;
  // Read kinds this connector advertises, e.g. ['email.thread'] / ['calendar.event'].
  reads: string[];
  // Action kinds this connector advertises, e.g. ['email.send'] / ['calendar.event.create'].
  actions: string[];
  // Granted / required OAuth scopes.
  scopes: string[];
}

// Connector-agnostic activity-graph participation. A connector emits one ParticipantRef per
// person/actor on an episode unit, mapping its native concept onto a stable normalized role.
// PRIVACY: `handle` is a one-way per-person digest (database rules section 2, allowed durable:
// participant handles); never a name/address.
export type ParticipantRole = "ORIGINATOR" | "RECIPIENT" | "PARTICIPANT" | "MENTIONED" | "REACTOR";

export interface ParticipantRef {
  /** Opaque per-person handle (privacy.hashParticipant). Never a display name / address. */
  handle: string;
  role: ParticipantRole;
  /** True when this participant is the workspace owner's own connected identity. */
  isOwnerSide: boolean;
  /**
   * Optional per-person DISPLAY LABEL (the participant display-label carve-out, database rules
   * section 2, founder decision 2026-06-04). A derived display name or email address for this
   * person, extracted from the same raw participant header the connector already consumes, so
   * person-centric answers ("who emails me most") can render a name instead of an opaque handle.
   * Scope is strict: a display label only (a name and/or email), NEVER a raw body / subject /
   * snippet / per-message id (those stay forbidden, section 2). Omitted when the raw header is blank.
   */
  label?: string;
  /**
   * Optional per-person MERGE KEY (the person-merge of IDENTITY_LABELS_FOLLOWUP.md Phase 2). A
   * DENORMALIZED grouping key so the ranking can GROUP BY a single column on the edge (the compiler
   * cannot group by a join column). Derived from the same raw identifier + label the connector
   * already consumes (privacy.deriveMergeKey): address-anchored, bulk-excluded, conservative. Two
   * addresses sharing one clean display name share a personKey ("name:<normalized>"); otherwise the
   * key is the email-stable opaque handle ("handle:<handle>"). NEVER a raw body / subject.
   */
  personKey?: string;
  /**
   * Optional bulk/role/no-reply flag (set alongside personKey by deriveMergeKey). True for an
   * automated sender (noreply, notifications, support, mailing list); such senders NEVER merge and
   * are excluded from the human "who emails me most" ranking. Derived boolean, non-PII.
   */
  isBulk?: boolean;
  /** Optional opaque connector-native role label (e.g. "cc", "reviewer"). Derived, non-PII. */
  rawRoleTag?: string;
}

// A governed raw chunk carried across the connector seam (GOVERNED-RAW, database rules section 2,
// allowed durable: chunked raw provider content). The ONLY field on a LakeRecord that may carry raw
// provider content (bodies, subjects inline in the body text, transcript text). The connector emits
// these in-process from the same raw it feeds the synthesizer; ingest persists each as a
// Chunk.rawText row in the encrypted, key-separated zone and embeds + FTS-indexes over it. `text` is
// the raw chunk content; `seq` is the 0-based order within the episode unit; the optional char
// offsets locate the chunk in the reconstructed raw (for future highlight / citation spans). Raw is
// allowed HERE and nowhere else on the record.
export interface RawChunkRef {
  /** The raw chunk content (a token-window of the raw provider body). The durable retrieval substrate. */
  text: string;
  /** 0-based order of this chunk within the episode unit's reconstructed raw. */
  seq: number;
  /** Optional inclusive start char offset of this chunk in the reconstructed raw text. */
  startOffset?: number;
  /** Optional exclusive end char offset of this chunk in the reconstructed raw text. */
  endOffset?: number;
}

// The single durable shape read() returns. Derived text + breadcrumb + opaque participants handle
// (database rules section 2, allowed durable) PLUS, under governed-raw, an optional `rawChunks` raw
// payload (the ONLY field that may carry raw provider content). Every OTHER field is constructed from
// synthesized / opaque-handle material only, never a raw body.
export interface LakeRecord {
  connectorId: string;
  // 'email.thread' | 'calendar.event' | ...
  kind: string;
  // SYNTHESIZED text (database rules section 2, allowed durable: derived / synthesized text). Not a
  // raw provider body at this stage; durable raw is carried separately starting in S2.
  derived: string;
  // Re-fetch breadcrumb. externalId is the episode-unit id (threadId / eventId), never a per-message
  // provider id. permalink lets an agent open the live original.
  breadcrumb: {
    provider: string;
    externalId: string;
    permalink?: string;
  };
  occurredAt: Date | null;
  // Opaque, stable participant handle for entity resolution. Never display names / email addresses.
  participantsHash?: string;
  // Decomposed, durable-safe per-person participation edges (the activity graph). The set-level
  // participantsHash stays as a cheap dedupe key; this is the rankable per-person form. Opaque
  // handles (database rules section 2, allowed durable: participant handles), never names/addresses.
  participants?: ParticipantRef[];
  // DERIVED thread metadata (M4): the direction of the most-recent message in the episode unit
  // (INBOUND = the other party sent last, OUTBOUND = the owner sent last) and the message count
  // (so "previously active" = > 1). These are direction enums / counts, NOT bodies / subjects /
  // names, so they are allowed durable (database rules section 2). The connector derives them from
  // the same transient per-message direction/sentAt it feeds the synthesizer, then drops the raw.
  lastMessageDirection?: "INBOUND" | "OUTBOUND";
  messageCount?: number;
  // GOVERNED-RAW (database rules section 2, allowed durable: chunked raw provider content). The
  // token-windowed raw provider content for this episode unit, the ONLY LakeRecord field that may
  // carry raw bodies. Ingest persists each as Chunk.rawText (encrypted, key-separated zone) and embeds
  // + FTS-indexes over it (the recall substrate). REQUIRED (founder rule 2026-06-10: every connector
  // emits queryable raw; there are no derived-only connectors). A connector with genuinely no raw body
  // for an episode unit emits an empty array, never omits the field, so a derived-only regression is a
  // COMPILE error here rather than a silently-unqueryable source. (Was optional + additive pre-S1.)
  rawChunks: RawChunkRef[];
}

export interface ActionOutcome {
  status: "SUBMITTED" | "FAILED";
  // e.g. threadId / eventId of the affected episode unit.
  externalId?: string;
  detail?: string;
}

// A read window. The M3 ingestion-orchestration change (the read() window-bug fix): a read may now
// be bounded by a date range AND/OR an incremental cursor, so cold-start reads ONLY the recent
// window, incremental reads ONLY the delta since the persisted cursor, and the daily reconcile reads
// a bounded full window. Before M3 the connector ignored any window and pulled most-recent-N, which
// made true windowed cold-start and incremental impossible.
//
// PRIVACY: a window carries ONLY non-sensitive bounds (an opaque provider cursor, dates, an integer
// cap). It never carries a raw body / subject / address, and it never appears on a LakeRecord.
export interface ReadWindow {
  // An opaque, provider-specific incremental cursor (Gmail: a `historyId`). When present the
  // connector takes its incremental delta path and returns ONLY items changed since this cursor.
  sinceCursor?: string;
  // Lower bound (inclusive-ish) on item event time. The connector returns ONLY items at/after this.
  after?: Date;
  // Upper bound on item event time. The connector returns ONLY items at/before this.
  before?: Date;
  // Optional cap on how many items to fetch + synthesize (a backfill page size, a smoke cap). A
  // non-positive value is treated as "no cap". This is a bounded-page control, NOT the legacy
  // most-recent-N default: the window (after/before/sinceCursor) is what scopes the result.
  limit?: number;
}

// read() input. Discriminated by `kind` so a connector can validate the request against
// capabilities().reads. Carries the workspace + account scope plus per-kind params.
//
// Pagination is INTERNAL to connectors at v1: a connector fully drains the provider's pages within
// the requested window and returns the complete result for that window. The `window` is the M3
// caller-facing scope (date range and/or incremental cursor); a connector that ignores it would
// re-read most-recent-N (the fixed bug). `read()` returns a ReadResult carrying the advanced cursor
// watermark (nextCursor) so the orchestrator can persist it for the next incremental pass.
export type ReadQuery =
  | {
      kind: "email.thread";
      workspaceId: string;
      providerAccountId: string;
      // Optional free-form Gmail search filter; the connector defaults to the account mailbox when
      // omitted. Never persisted.
      filter?: string;
      // The M3 read window (date range and/or historyId cursor). Omit for an unbounded read.
      window?: ReadWindow;
    }
  | {
      kind: "calendar.event";
      workspaceId: string;
      providerAccountId: string;
      // ISO-8601 window bounds (Calendar timeMin / timeMax).
      timeMin?: string;
      timeMax?: string;
      // Calendar id; defaults to 'primary'.
      calendarId?: string;
      // The M3 read window (the source-agnostic phase/cursor model also covers Calendar's sync
      // token; Calendar's live two-source path is finalized in M6). Omit for an unbounded read.
      window?: ReadWindow;
    }
  | {
      // Granola meeting notes (read-only). One note (a meeting with a generated summary + transcript)
      // becomes one MEETING_TRANSCRIPT episode at persistence. Added by the connector-platform Granola
      // connector (the first connector of this kind).
      kind: "meeting.transcript";
      workspaceId: string;
      providerAccountId: string;
      // The M3 read window. Granola maps window.after -> the `created_after` filter and
      // window.sinceCursor -> the persisted created-at watermark. Omit for an unbounded read.
      window?: ReadWindow;
    }
  | {
      // Slack chat threads. One Slack thread (a thread_ts reply chain) or one time-bucket of a
      // busy channel is one episode unit. window.sinceCursor carries the serialized per-channel ts
      // watermark map; window.after is the cold-start lower bound. The connector returns the
      // advanced per-channel ts map as ReadResult.nextCursor (SLACK_CONNECTOR.md sections 5, 7).
      kind: "chat.thread";
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    }
  | {
      // A document source (Notion pages, including database rows which are themselves pages). Maps to
      // EpisodeKind.DOCUMENT at the persistence boundary. window.sinceCursor / window.after carry the
      // last_edited_time lower bound; the connector returns the max last_edited_time seen as nextCursor.
      kind: "document";
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    }
  | {
      // Issue trackers and code review systems. One issue, pull request, or equivalent work item
      // maps to EpisodeKind.ISSUE_TRACKER_ITEM at the persistence boundary.
      kind: "issue.item";
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    }
  | {
      // An agent / automation RUN or execution over a work item (the operating history of
      // who-did-what): one run, grouped by its native run id, summarizing the actions taken with the
      // acting agent as participant. Maps to EpisodeKind.ISSUE_TRACKER_ITEM at the persistence boundary
      // (a run on a task is issue-tracker activity, so it stays queryable through the existing source
      // gate with NO new EpisodeKind / migration). Added by the Paperclip agent-history connector (CON-82).
      kind: "agent.run";
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    }
  | {
      // An approval / governance DECISION on a work item: one decision (summary + outcome) with the
      // approver as participant. Maps to EpisodeKind.ISSUE_TRACKER_ITEM at the persistence boundary (a
      // decision on a task is issue-tracker activity), so it is queryable through the existing source
      // gate with NO new EpisodeKind / migration. Added by the Paperclip agent-history connector (CON-82).
      kind: "agent.decision";
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    }
  | {
      // CRM records such as deals, companies, contacts, or tenant-specific objects. Maps to
      // EpisodeKind.CRM_RECORD at the persistence boundary.
      kind: "crm.record";
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    }
  | {
      // Payment and accounting units such as charges, invoices, subscriptions, payouts, or ledger
      // entries. Maps to EpisodeKind.PAYMENT at the persistence boundary.
      kind: "payment";
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    }
  | {
      // Customer support tickets or conversations with ticket semantics. Maps to
      // EpisodeKind.SUPPORT_TICKET at the persistence boundary.
      kind: "support.ticket";
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    };

// The read() return shape. Carries the in-window records AND the advanced cursor watermark so the
// orchestrator can persist it as the next incremental cursor (Gmail: the new historyId). When the
// connector took the incremental delta path and the provider's cursor expired (Gmail 404s an old
// historyId), `cursorReset` is true so the orchestrator falls back to a bounded date-window
// reconcile and re-seeds the cursor rather than silently missing changes.
export interface ReadResult {
  records: LakeRecord[];
  // The advanced provider cursor (Gmail: the new historyId watermark). Persist as the next
  // Connection.syncCursor. Absent when the connector could not resolve a new watermark.
  nextCursor?: string;
  // True when an incremental read found its `sinceCursor` expired/invalid and fell back to a
  // bounded full-window read; the orchestrator must reset the persisted cursor to nextCursor.
  cursorReset?: boolean;
}

// act() input. Discriminated by `kind` so one act() switch handles both connectors' actions. The
// approval gate, idempotency key, and ledger are an F7 concern wrapping this seam; act() itself does
// not decide whether an action is approved.
export type ConnectorAction =
  | {
      kind: "email.send";
      workspaceId: string;
      providerAccountId: string;
      // Existing thread to reply into; omit for a new conversation.
      externalConversationId?: string;
      to?: string;
      subject?: string;
      body: string;
    }
  | {
      kind: "calendar.event.create";
      workspaceId: string;
      providerAccountId: string;
      calendarId?: string;
      summary: string;
      description?: string;
      // ISO-8601 start / end. Calendar v3 requires an IANA timeZone alongside a wall-clock dateTime
      // that has no UTC `Z` / numeric offset; supply `timeZone` in that case (the connector rejects
      // an offset-less dateTime without one).
      start: string;
      end: string;
      // Optional IANA time zone (e.g. 'America/New_York') applied to both start and end.
      timeZone?: string;
      attendees?: string[];
    };

// The unifying contract. Errors flow through AppResult; no thrown control flow.
export interface Connector {
  capabilities(): CapabilityDescriptor;
  // read() honors query.window (M3) and returns the in-window records plus the advanced cursor
  // watermark (ReadResult.nextCursor) so the orchestrator can persist it for the next incremental
  // pass. An unbounded read (no window) returns every matched record with nextCursor when the
  // provider exposes one.
  read(query: ReadQuery): Promise<AppResult<ReadResult>>;
  act(action: ConnectorAction): Promise<AppResult<ActionOutcome>>;
  healthCheck(): Promise<AppResult<ConnectionStatus>>;
}

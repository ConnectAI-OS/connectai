// The single Connector contract from pivot section 2.4. The loop never learns which mechanism backs
// a connection: it resolves a Connector by id from the registry and calls these four methods. An
// ApiConnector (Gmail, Calendar) and a future BrowserConnector both satisfy this shape.
//
// PRIVACY (database rules section 2, the load-bearing constraint): a LakeRecord returned by read()
// carries ONLY derived/synthesized text plus a { provider, externalId, permalink } breadcrumb plus
// an opaque participantsHash. Raw provider bodies, subjects, snippets, sender/attendee display names
// and email addresses, and per-message provider ids MUST NEVER appear in a LakeRecord. The raw body
// extracted during read() is synthesize-and-discard: used transiently, never returned or persisted.

import type { AppResult } from "@cobrain/result";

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

// The single durable shape read() returns. Derived text + breadcrumb + opaque participants handle
// only (database rules section 3). Construct this ONLY from synthesized text, never from a raw body.
export interface LakeRecord {
  connectorId: string;
  // 'email.thread' | 'calendar.event' | ...
  kind: string;
  // SYNTHESIZED text only. Never a raw provider body / subject / snippet (database rules section 2).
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
}

export interface ActionOutcome {
  status: "SUBMITTED" | "FAILED";
  // e.g. threadId / eventId of the affected episode unit.
  externalId?: string;
  detail?: string;
}

// read() input. Discriminated by `kind` so a connector can validate the request against
// capabilities().reads. Carries the workspace + account scope plus per-kind params.
//
// Pagination is INTERNAL to connectors at v1: a connector fully drains the provider's pages and
// returns the complete LakeRecord[] for the requested window. An optional caller-facing `limit` /
// `cursor` may be added here later if the loop needs to page results itself; it is intentionally
// absent in v1 so callers never have to drive provider pagination.
export type ReadQuery =
  | {
      kind: "email.thread";
      workspaceId: string;
      providerAccountId: string;
      // Optional free-form Gmail search filter; the connector defaults to the account mailbox when
      // omitted. Never persisted.
      filter?: string;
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
    };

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
  read(query: ReadQuery): Promise<AppResult<LakeRecord[]>>;
  act(action: ConnectorAction): Promise<AppResult<ActionOutcome>>;
  healthCheck(): Promise<AppResult<ConnectionStatus>>;
}

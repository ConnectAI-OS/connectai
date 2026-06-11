// CalendarConnector: net-new Google Calendar v3 connector satisfying the generic Connector
// contract. Same DI shape as GmailConnector ({ repository, transport, ... }) so it is unit-testable
// without network. read() = events.list over a time window; act() = events.insert; healthCheck() =
// token-refresh probe.
//
// PRIVACY (database rules section 2, GOVERNED-RAW): read() synthesizes a derived summary from the raw
// event title + description, and (as of S5) ALSO emits that raw title + description on the dedicated
// `rawChunks` field (the durable retrieval substrate, database rules section 2, allowed durable:
// chunked raw provider content), token-windowed via the shared windowRawText with NO email stripping.
// Raw is allowed THERE and nowhere else: the derived line stays non-verbatim, attendee display names +
// email addresses drop into the one-way participantsHash (with the display-label carve-out on the
// per-person edges), and the breadcrumb is { provider: 'GOOGLE_CALENDAR', externalId: eventId,
// permalink: htmlLink }. The raw title / description / attendee PII never appear in any NON-rawChunks
// field.

import { err, ok, type AppResult } from "@connectai/result";
import type {
  Connector,
  CapabilityDescriptor,
  LakeRecord,
  ReadResult,
  ActionOutcome,
  ConnectionStatus,
  ReadQuery,
  ReadWindow,
  ConnectorAction,
} from "@connectai/connectors-core";
import { hashParticipants } from "./privacy.js";
import { windowRawText } from "./raw-window.js";
import {
  normalizeGrantedScopes,
  refreshProbeToStatus,
  buildCalendarParticipantRefs,
  type CalendarParticipantSource,
} from "./connector-helpers.js";
import type { CalendarTransport } from "./calendar/transport.js";

const CALENDAR_CONNECTOR_ID = "google-calendar";
const CALENDAR_PROVIDER = "GOOGLE_CALENDAR";

// Defensive cap on the events.list pagination loop. Each page is up to maxResults=250 events, so 40
// pages is ~10k events for one window: far past any sane sync, but a hard stop against a provider
// returning an endless nextPageToken cycle.
const MAX_CALENDAR_LIST_PAGES = 40;

// S1b: how far INTO THE FUTURE to read calendar events when the caller gives no explicit upper bound.
// Calendar is the one source where "upcoming" is the common question, but the sync window-builder
// produces a backward-only window ({ after }), and pre-S1b the connector also ignored that window
// entirely (it read only the dev-script timeMin/timeMax). So a forward default here is what makes
// "what meetings are coming up?" answerable. Backward-only behavior is restored by setting 0.
// S1d (broad-now, D3: "1yr+ forward") widened the default 60 -> 365; the MAX_CALENDAR_LIST_PAGES cap
// (~10k events) still bounds a pathological calendar. Env-tunable via COBRAIN_CALENDAR_FORWARD_DAYS.
const CALENDAR_FORWARD_DAYS_DEFAULT = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

function calendarForwardDays(): number {
  const raw = process.env["COBRAIN_CALENDAR_FORWARD_DAYS"];
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : CALENDAR_FORWARD_DAYS_DEFAULT;
}

/**
 * The effective Calendar events.list time bounds (S1b). Precedence per bound:
 *   - explicit ISO `timeMin`/`timeMax` (the dev-ingest path) wins;
 *   - else the sync `window.after`/`window.before` (which the connector previously IGNORED);
 *   - the UPPER bound additionally defaults to `now + COBRAIN_CALENDAR_FORWARD_DAYS` when neither an
 *     explicit timeMax nor a window.before is given, so future events are ingested (the screenshot's
 *     "upcoming meetings" gap). The lower bound is left undefined when unspecified (the caller's
 *     window always supplies it in the real sync). Pure + `now`-injected so it is hermetically tested.
 */
export function effectiveCalendarTimeWindow(
  q: { timeMin?: string; timeMax?: string; window?: ReadWindow },
  now: Date,
): { timeMin?: string; timeMax?: string } {
  const timeMin = q.timeMin ?? q.window?.after?.toISOString();
  const timeMax =
    q.timeMax ??
    q.window?.before?.toISOString() ??
    new Date(now.getTime() + calendarForwardDays() * DAY_MS).toISOString();
  return { ...(timeMin ? { timeMin } : {}), ...(timeMax ? { timeMax } : {}) };
}

// True when an ISO-8601 dateTime carries an explicit UTC designator (`Z`) or a numeric offset
// (+hh:mm / -hh:mm). Calendar v3 requires an accompanying timeZone only for the offset-less,
// wall-clock form; this detects whether that requirement applies. The leading 'T' anchors the match
// to the time portion so a date-only "2026-06-15" is not mistaken for an offset.
function hasUtcOffset(dateTime: string): boolean {
  return /T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(
    dateTime,
  );
}

export const GOOGLE_CALENDAR_CONNECTOR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
] as const;

export type CalendarReadRepository = {
  getAccountAccessToken(args: {
    workspaceId: string;
    providerAccountId: string;
  }): Promise<AppResult<string>>;
};

// A pluggable synthesizer over the transient raw event fields (title + description).
//
// CONTRACT (database rules section 2, BINDING): the returned string MUST be non-verbatim. It must
// NOT echo the raw title/summary, the raw description/notes body, any attendee email address, or any
// attendee display name. The connector TRUSTS this output: it places the returned string straight
// into the durable LakeRecord.derived with no further redaction, so any leak here becomes a durable
// privacy violation. The default synthesizer below is deliberately body-free; F6's real summarizer
// is responsible for ENFORCING this non-verbatim guarantee at the durable boundary.
export type CalendarSynthesize = (input: {
  title: string;
  description: string;
  start: string | null;
  end: string | null;
  attendeeCount: number;
}) => string;

const defaultSynthesize: CalendarSynthesize = ({ start, attendeeCount }) => {
  const whenSuffix = start ? ` starting ${start}` : "";
  const whoSuffix =
    attendeeCount > 0 ? ` with ${attendeeCount} attendee(s)` : "";
  return `Calendar event${whenSuffix}${whoSuffix}.`;
};

export type CalendarConnectorDeps = {
  repository?: CalendarReadRepository;
  transport?: CalendarTransport;
  refreshProbe?: () => Promise<AppResult<string>>;
  grantedScopes?: string | readonly string[];
  synthesize?: CalendarSynthesize;
  // Optional owner-identity resolver for the activity-graph per-person edges (mirrors
  // GmailConnector). When present, read() marks the organizer/attendee whose raw identifier matches
  // as isOwnerSide. The returned identity is a raw address consumed only by matchesIdentity inside
  // read() (transient PII), never placed on a LakeRecord (database rules section 2).
  resolveOwnerIdentity?: (args: {
    workspaceId: string;
    providerAccountId: string;
  }) => Promise<string | undefined>;
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "CALENDAR_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

// Pull an ISO timestamp from a Calendar { dateTime } / { date } event endpoint. Returns null when
// absent. This is a time value (non-PII metadata), kept for occurredAt.
function eventTimestamp(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record["dateTime"] === "string") return record["dateTime"];
  if (typeof record["date"] === "string") return record["date"];
  return null;
}

// Fan-out extractor: flatten every attendee's email AND displayName into a single identifier list,
// transiently, so they feed the one-way participantsHash and are then discarded. This is the
// hash-set form (one attendee can contribute TWO identifiers); contrast attendeePersonSources,
// which yields exactly one identifier per attendee object for the per-person activity-graph edges.
// These values are NEVER returned on the LakeRecord (database rules section 2).
function attendeeHashIdentifiers(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((attendee) => {
    if (!attendee || typeof attendee !== "object") return [];
    const record = attendee as Record<string, unknown>;
    const ids: string[] = [];
    if (typeof record["email"] === "string") ids.push(record["email"]);
    if (typeof record["displayName"] === "string")
      ids.push(record["displayName"]);
    return ids;
  });
}

// Extract ONE person SOURCE per object, transiently. This is the per-PERSON form (unlike
// attendeeHashIdentifiers, which flattens email AND displayName into the hash set): it feeds the
// activity-graph edges where one attendee/organizer must become exactly one ParticipantRef. Unlike
// the old email-only collapse, it carries BOTH the email (the stable handle input) AND the
// displayName (the per-person display LABEL, the carve-out: database rules section 2), so the label
// is no longer dropped before buildCalendarParticipantRefs. When only a displayName is present it is
// both the identifier and the label. The raw values are consumed transiently inside the builder
// (hashParticipant / matchesIdentity / extractParticipantLabel) and only the opaque handle + derived
// label survive onto the LakeRecord (database rules section 2).
function personSource(value: unknown): CalendarParticipantSource {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const email = typeof record["email"] === "string" ? record["email"] : undefined;
  const displayName =
    typeof record["displayName"] === "string" ? record["displayName"] : undefined;
  if (email) return { identifier: email, label: displayName };
  if (displayName) return { identifier: displayName, label: displayName };
  return null;
}

// One person SOURCE per attendee OBJECT, for the per-person edges (email handle + displayName label).
function attendeePersonSources(value: unknown): CalendarParticipantSource[] {
  if (!Array.isArray(value)) return [];
  return value.map((attendee) => personSource(attendee));
}

export class CalendarConnector implements Connector {
  constructor(private readonly deps: CalendarConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: CALENDAR_CONNECTOR_ID,
      provider: CALENDAR_PROVIDER,
      reads: ["calendar.event"],
      actions: ["calendar.event.create"],
      scopes: normalizeGrantedScopes(
        this.deps.grantedScopes,
        GOOGLE_CALENDAR_CONNECTOR_SCOPES,
      ),
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "calendar.event") {
      return err({
        code: "CALENDAR_READ_KIND_UNSUPPORTED",
        message: `CalendarConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.repository || !this.deps.transport) {
      return notIntegrated("Calendar read");
    }

    const accessToken = await this.deps.repository.getAccountAccessToken({
      workspaceId: query.workspaceId,
      providerAccountId: query.providerAccountId,
    });
    if (!accessToken.ok) return accessToken;

    const calendarId = query.calendarId ?? "primary";

    // S1b: honor the sync window (after/before) AND default the upper bound forward so upcoming
    // events are ingested. Explicit timeMin/timeMax (dev-ingest) still win. See
    // effectiveCalendarTimeWindow.
    const { timeMin, timeMax } = effectiveCalendarTimeWindow(query, new Date());

    // Drain ALL pages: events.list returns nextPageToken when more events exist past this page.
    // Without looping, every event past page 1 is silently dropped. Accumulate items across pages and
    // stop when nextPageToken is absent (or the defensive page cap trips).
    const items: unknown[] = [];
    let pageToken: string | undefined;
    let page = 0;
    do {
      const response = await this.deps.transport.listEvents({
        accessToken: accessToken.data,
        calendarId,
        ...(timeMin ? { timeMin } : {}),
        ...(timeMax ? { timeMax } : {}),
        ...(pageToken ? { pageToken } : {}),
      });
      if (!response.ok) {
        return err({
          code: "CALENDAR_LIST_FAILED",
          message: `Calendar events.list returned ${response.status}`,
          statusHint: response.status === 401 ? 412 : 502,
        });
      }
      if (!response.data || typeof response.data !== "object") {
        return err({
          code: "CALENDAR_LIST_RESPONSE_MALFORMED",
          message: "Calendar events.list returned malformed data",
          statusHint: 502,
        });
      }
      const data = response.data as {
        items?: unknown;
        nextPageToken?: unknown;
      };
      if (Array.isArray(data.items)) items.push(...data.items);
      pageToken =
        typeof data.nextPageToken === "string" && data.nextPageToken.length > 0
          ? data.nextPageToken
          : undefined;
      page += 1;
    } while (pageToken && page < MAX_CALENDAR_LIST_PAGES);

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    // Resolve the owner identity ONCE (it is account-scoped, not per-event). When present, it marks
    // the organizer/attendee whose raw identifier matches as isOwnerSide. The returned address is
    // transient PII consumed only by matchesIdentity inside buildCalendarParticipantRefs below; it is
    // never placed on a LakeRecord (database rules section 2).
    const ownerIdentity = this.deps.resolveOwnerIdentity
      ? await this.deps.resolveOwnerIdentity({
          workspaceId: query.workspaceId,
          providerAccountId: query.providerAccountId,
        })
      : undefined;

    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const event = item as Record<string, unknown>;
      const eventId = stringField(event, "id");
      if (!eventId) continue;

      // With singleEvents=true the API materializes cancelled occurrences as `status: 'cancelled'`
      // tombstones (typically no summary/start). They are not real events; emitting them would
      // create ghost LakeRecords. Skip them, and skip a confirmed event with no start (malformed).
      if (stringField(event, "status") === "cancelled") continue;

      const start = eventTimestamp(event["start"]);
      const end = eventTimestamp(event["end"]);
      if (!start) continue;
      // RAW provider fields: title + description feed the synthesizer AND, under governed-raw, the
      // durable rawChunks substrate below. They never reach any NON-rawChunks field.
      const rawTitle = stringField(event, "summary");
      const rawDescription = stringField(event, "description");
      const rawAttendees = attendeeHashIdentifiers(event["attendees"]);
      // RAW + TRANSIENT: the per-person organizer / attendee SOURCES feed the activity-graph edges
      // below (hashParticipant / matchesIdentity / extractParticipantLabel) and are then discarded.
      // The raw email + displayName never reach the LakeRecord as such; only the opaque handle plus
      // the derived display label survive (the carve-out: database rules section 2). One source per
      // object so each person becomes exactly one ParticipantRef.
      const rawOrganizer = personSource(event["organizer"]);
      const rawAttendeePeople = attendeePersonSources(event["attendees"]);
      // attendeeCount is the number of ATTENDEES (objects), NOT identifiers. Each
      // attendee can contribute two identifiers (email + displayName) to rawAttendees,
      // which feed the one-way participantsHash. Counting identifiers here would both
      // overstate the headcount in the derived summary AND, load-bearing, diverge from
      // precomputeCalendarSynthesisCache (which keys on the attendee-object count via
      // calendarEventKey): a divergent key misses the cache and drops read() to the
      // body-free fallback (0 durable facts). Count the attendee objects so the key matches.
      const attendeeCount = Array.isArray(event["attendees"])
        ? event["attendees"].length
        : 0;

      const derived = synthesize({
        title: rawTitle,
        description: rawDescription,
        start,
        end,
        attendeeCount,
      });

      // GOVERNED-RAW (database rules section 2, allowed durable: chunked raw provider content). Join the
      // raw event title + description (the SAME raw fields that fed the synthesizer) into one raw text
      // and token-window it onto rawChunks via the shared windowRawText. Title and body are the recall
      // surface an owner queries ("the offsite agenda", "the wire instructions"); both belong in the raw
      // substrate. NO email stripping (raw is the durable substrate). The raw stays out of every other
      // field; emit an empty rawChunks array when the event carries neither title nor description.
      const rawEventText = [rawTitle, rawDescription]
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .join("\n\n");
      const rawChunks = windowRawText(rawEventText);

      const participantsHash = hashParticipants(rawAttendees);

      // Per-person activity-graph edges: organizer -> ORIGINATOR, each attendee -> PARTICIPANT. The
      // raw organizer / attendee identifiers feed hashParticipant / matchesIdentity inside the helper
      // and go out of scope here; only opaque handles + role + isOwnerSide reach the LakeRecord
      // (database rules section 2). Attached ONLY when non-empty (mirrors participantsHash).
      const participants = buildCalendarParticipantRefs(
        rawOrganizer,
        rawAttendeePeople,
        ownerIdentity,
      );
      const permalink = stringField(event, "htmlLink") || undefined;

      records.push({
        connectorId: CALENDAR_CONNECTOR_ID,
        kind: "calendar.event",
        derived,
        breadcrumb: {
          provider: CALENDAR_PROVIDER,
          externalId: eventId,
          ...(permalink ? { permalink } : {}),
        },
        occurredAt: start ? new Date(start) : null,
        ...(participantsHash ? { participantsHash } : {}),
        ...(participants.length > 0 ? { participants } : {}),
        rawChunks,
      });
    }

    // Calendar's incremental syncToken model (the source-agnostic cursor analogue) is wired in M6;
    // M3 returns the records with no advanced cursor (the loop re-reads a bounded date window).
    return ok({ records });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    if (action.kind !== "calendar.event.create") {
      return err({
        code: "CALENDAR_ACT_KIND_UNSUPPORTED",
        message: `CalendarConnector cannot act on kind '${action.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.repository || !this.deps.transport) {
      return notIntegrated("Calendar event create");
    }
    if (!action.summary.trim()) {
      return err({
        code: "CALENDAR_EVENT_SUMMARY_EMPTY",
        message: "A calendar event summary is required",
        statusHint: 400,
      });
    }

    // start < end (strict). A zero-length or inverted window is a caller bug; reject it before the
    // network round-trip instead of letting the API return an opaque 400.
    const startMs = Date.parse(action.start);
    const endMs = Date.parse(action.end);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      return err({
        code: "CALENDAR_EVENT_TIME_INVALID",
        message: "Event start and end must be valid ISO-8601 timestamps",
        statusHint: 400,
      });
    }
    if (startMs >= endMs) {
      return err({
        code: "CALENDAR_EVENT_TIME_RANGE_INVALID",
        message: "Event start must be strictly before end",
        statusHint: 400,
      });
    }

    // Calendar v3 rejects a wall-clock dateTime that has no UTC `Z` / numeric offset unless a
    // timeZone accompanies it. When the caller supplies a timeZone we attach it to both endpoints;
    // when they do not AND the dateTime is offset-less, we fail with a clear error rather than let
    // the API 400. An offset-bearing dateTime needs no timeZone (the offset fully resolves it).
    const startOffsetless = !hasUtcOffset(action.start);
    const endOffsetless = !hasUtcOffset(action.end);
    if (!action.timeZone && (startOffsetless || endOffsetless)) {
      return err({
        code: "CALENDAR_EVENT_TIMEZONE_REQUIRED",
        message:
          "start/end have no UTC offset; supply a timeZone (IANA, e.g. 'America/New_York') or use an offset-bearing / 'Z' dateTime",
        statusHint: 400,
      });
    }

    const accessToken = await this.deps.repository.getAccountAccessToken({
      workspaceId: action.workspaceId,
      providerAccountId: action.providerAccountId,
    });
    if (!accessToken.ok) return accessToken;

    const event: Record<string, unknown> = {
      summary: action.summary,
      start: {
        dateTime: action.start,
        ...(action.timeZone ? { timeZone: action.timeZone } : {}),
      },
      end: {
        dateTime: action.end,
        ...(action.timeZone ? { timeZone: action.timeZone } : {}),
      },
    };
    if (action.description) event["description"] = action.description;
    if (action.attendees && action.attendees.length > 0) {
      event["attendees"] = action.attendees.map((email) => ({ email }));
    }

    const response = await this.deps.transport.insertEvent({
      accessToken: accessToken.data,
      calendarId: action.calendarId ?? "primary",
      event,
    });
    if (!response.ok) {
      return ok({
        status: "FAILED",
        detail: `Calendar events.insert returned ${response.status}`,
      });
    }
    const eventId =
      response.data && typeof response.data === "object"
        ? stringField(response.data as Record<string, unknown>, "id")
        : "";
    return ok({ status: "SUBMITTED", externalId: eventId || undefined });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.refreshProbe) return notIntegrated("Calendar health check");
    return refreshProbeToStatus(this.deps.refreshProbe, "Calendar");
  }
}

// CalendarConnector: net-new Google Calendar v3 connector satisfying the generic Connector
// contract. Same DI shape as GmailConnector ({ repository, transport, ... }) so it is unit-testable
// without network. read() = events.list over a time window; act() = events.insert; healthCheck() =
// token-refresh probe.
//
// PRIVACY (database rules section 2): a calendar event's raw description / notes body and its
// attendee display names + email addresses are FORBIDDEN durable. read() synthesizes a derived
// summary (never the raw description), drops attendee PII into the one-way participantsHash, and
// returns only { provider: 'GOOGLE_CALENDAR', externalId: eventId, permalink: htmlLink }. The event
// summary (title) is also treated as raw provider text and is NOT echoed verbatim into the durable
// record; only the non-verbatim derived line survives.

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
import { hashParticipants } from "./privacy.js";
import type { CalendarTransport } from "./calendar/transport.js";

const CALENDAR_CONNECTOR_ID = "google-calendar";
const CALENDAR_PROVIDER = "GOOGLE_CALENDAR";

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

// A pluggable synthesizer over the transient raw event fields (title + description). Default emits a
// non-verbatim derived line so even the fallback path cannot leak the raw description. The real
// summarizer is wired when F6 lands.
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

// Extract attendee identifiers (emails / display names) transiently so they feed the one-way
// participantsHash and are then discarded. They are NEVER returned on the LakeRecord.
function attendeeIdentifiers(value: unknown): string[] {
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

export class CalendarConnector implements Connector {
  constructor(private readonly deps: CalendarConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: CALENDAR_CONNECTOR_ID,
      provider: CALENDAR_PROVIDER,
      reads: ["calendar.event"],
      actions: ["calendar.event.create"],
      scopes: this.deps.grantedScopes
        ? [...(typeof this.deps.grantedScopes === "string"
            ? this.deps.grantedScopes.split(/\s+/).filter(Boolean)
            : this.deps.grantedScopes)]
        : [...GOOGLE_CALENDAR_CONNECTOR_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<LakeRecord[]>> {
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
    const response = await this.deps.transport.listEvents({
      accessToken: accessToken.data,
      calendarId,
      timeMin: query.timeMin,
      timeMax: query.timeMax,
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

    const items = Array.isArray((response.data as { items?: unknown }).items)
      ? (response.data as { items: unknown[] }).items
      : [];
    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const event = item as Record<string, unknown>;
      const eventId = stringField(event, "id");
      if (!eventId) continue;

      const start = eventTimestamp(event["start"]);
      const end = eventTimestamp(event["end"]);
      // RAW provider fields: title + description are consumed only by the synthesizer here, then
      // discarded. They never reach the LakeRecord.
      const rawTitle = stringField(event, "summary");
      const rawDescription = stringField(event, "description");
      const rawAttendees = attendeeIdentifiers(event["attendees"]);

      const derived = synthesize({
        title: rawTitle,
        description: rawDescription,
        start,
        end,
        attendeeCount: rawAttendees.length,
      });
      const participantsHash = hashParticipants(rawAttendees);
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
      });
    }

    return ok(records);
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

    const accessToken = await this.deps.repository.getAccountAccessToken({
      workspaceId: action.workspaceId,
      providerAccountId: action.providerAccountId,
    });
    if (!accessToken.ok) return accessToken;

    const event: Record<string, unknown> = {
      summary: action.summary,
      start: { dateTime: action.start },
      end: { dateTime: action.end },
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
    const refreshed = await this.deps.refreshProbe();
    if (refreshed.ok) return ok({ state: "HEALTHY" });
    return ok({
      state: "ACTION_REQUIRED",
      reason: `Calendar token refresh failed (${refreshed.error.code}); re-authorize the connection.`,
    });
  }
}

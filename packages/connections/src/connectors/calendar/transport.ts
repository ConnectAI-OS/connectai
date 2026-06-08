// Google Calendar v3 transport: events.list (read) + events.insert (act). Net-new in F5 (predecessor has
// no Calendar). The DI shape mirrors the Gmail transports: a thin { ok, status, data } fetch port so
// the CalendarConnector stays unit-testable without network. No PII filtering happens here; the
// connector's read() drops attendee / description PII when it maps events to LakeRecords.

const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";

function calendarBaseUrl(): string {
  return process.env["GOOGLE_CALENDAR_API_URL"] ?? CALENDAR_API_BASE;
}

export type CalendarTransportResponse = {
  ok: boolean;
  status: number;
  data: unknown;
};

export type CalendarTransport = {
  listEvents(input: {
    accessToken: string;
    calendarId: string;
    timeMin?: string;
    timeMax?: string;
    // Opaque continuation token from a prior page's nextPageToken. Omitted on the first page; the
    // connector loops, passing this back, until the response carries no nextPageToken.
    pageToken?: string;
  }): Promise<CalendarTransportResponse>;
  insertEvent(input: {
    accessToken: string;
    calendarId: string;
    event: Record<string, unknown>;
  }): Promise<CalendarTransportResponse>;
};

async function toResponse(response: Response): Promise<CalendarTransportResponse> {
  const data = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, data };
}

// The default fetch-backed transport. Live callers inject this; tests inject a mock implementing the
// same CalendarTransport shape.
export function createCalendarTransport(
  fetcher: typeof fetch = fetch,
): CalendarTransport {
  return {
    async listEvents({ accessToken, calendarId, timeMin, timeMax, pageToken }) {
      const url = new URL(
        `${calendarBaseUrl()}/calendars/${encodeURIComponent(calendarId)}/events`,
      );
      url.searchParams.set("singleEvents", "true");
      url.searchParams.set("orderBy", "startTime");
      // Bound the per-page size explicitly (the API default is small) so the connector's pagination
      // loop fetches predictable pages instead of relying on the server default.
      url.searchParams.set("maxResults", "250");
      if (timeMin) url.searchParams.set("timeMin", timeMin);
      if (timeMax) url.searchParams.set("timeMax", timeMax);
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await fetcher(url.toString(), {
        method: "GET",
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
        },
      });
      return toResponse(response);
    },

    async insertEvent({ accessToken, calendarId, event }) {
      const url = `${calendarBaseUrl()}/calendars/${encodeURIComponent(calendarId)}/events`;
      const response = await fetcher(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(event),
      });
      return toResponse(response);
    },
  };
}

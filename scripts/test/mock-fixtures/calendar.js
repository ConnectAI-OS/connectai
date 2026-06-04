// STUB fixtures for the Google Calendar mock endpoints (WP1b fan-out seam).
//
// TODO(WP1b): fill these with canned raw Calendar v3 events so the REAL CalendarConnector
// can be driven against the mock the same way Gmail is.
//
// CONTRACT (from packages/connections/src/connectors/calendar/transport.ts):
//   GET /calendar/v3/calendars/:calendarId/events?singleEvents=true&orderBy=startTime&maxResults=250[&timeMin&timeMax&pageToken]
//     -> { items: [ { id, summary, description, htmlLink,
//                      start: { dateTime|date }, end: { dateTime|date },
//                      attendees: [ { email, displayName, responseStatus } ] } ],
//          nextPageToken? }
//   POST /calendar/v3/calendars/:calendarId/events  -> the inserted event echo (act path)
//
// Embed forbidden raw strings (event summaries/descriptions, attendee display names +
// emails) so the same privacy assertion bites for Calendar. Export KNOWN_FORBIDDEN.
//
// No em dashes (CLAUDE.md).

const KNOWN_FORBIDDEN = []; // TODO(WP1b): planted event summaries / attendee names + addresses.

// TODO(WP1b): return { items: [...], nextPageToken? } matching the contract above.
function eventsListResponse() {
  return { items: [] };
}

module.exports = {
  KNOWN_FORBIDDEN,
  eventsListResponse,
};

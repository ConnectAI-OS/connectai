// Canned RAW Google Calendar v3 events for the mock provider server (WP1b).
//
// These are the EXACT shapes the real Calendar transport + connector parsers consume
// (packages/connections/src/connectors/calendar/transport.ts +
//  packages/connections/src/connectors/calendar-connector.ts):
//   GET /calendar/v3/calendars/:calendarId/events?singleEvents=true&orderBy=startTime&maxResults=250[&timeMin&timeMax&pageToken]
//     -> { items: [ { id, summary, description, htmlLink,
//                      start: { dateTime|date }, end: { dateTime|date },
//                      attendees: [ { email, displayName, responseStatus } ] } ],
//          nextPageToken? }
//   POST /calendar/v3/calendars/:calendarId/events  -> the inserted-event echo (act path)
//
// The connector consumes summary + description + attendee email/displayName ONLY inside its
// synthesize-and-discard read(): they feed the synthesizer + the one-way participantsHash, then
// are dropped. None of them may appear on the LakeRecord or in any durable derived column.
//
// PRIVACY (the whole point of the harness): every event here deliberately embeds recognizable
// FORBIDDEN raw strings (event summaries, raw description bodies, attendee display names + email
// addresses). The harness asserts NONE of these survive into any durable derived column after
// synthesize-and-discard + real Ollama derivation. KNOWN_FORBIDDEN is exported for that assertion.
//
// The events are shaped to yield derivable facts (a recurring board meeting cadence, a customer
// onsite with a renewal angle) so Ollama extracts >= 1 BrainFact / entity / summary.
//
// No em dashes (CLAUDE.md).

// --- Forbidden raw strings deliberately planted in the payloads. NONE of these may appear in any
// durable derived column after ingest. --------------------------------------------------------
const SUMMARY_BOARD = "Q3 Board Meeting: revenue review";
const SUMMARY_ONSITE = "Acme customer onsite + renewal kickoff";
const SUMMARY_STANDUP = "Engineering weekly standup";

const DESC_BOARD =
  "Recurring quarterly board meeting, held on the first Thursday of every quarter. Decision: the " +
  "board approved the Q3 revenue plan and set the annual recurring revenue target at $2,000,000 " +
  "for the fiscal year. Jane owns presenting the financials section at each quarterly board meeting.";
const DESC_ONSITE =
  "Full-day onsite at Acme HQ to kick off the annual contract renewal. Decision: the company will " +
  "renew the Acme annual contract at $48,000, effective the start of next quarter. Bob is the " +
  "economic buyer and has committed to signing the renewal by end of month.";
const DESC_STANDUP =
  "Recurring weekly engineering sync, held every Monday. Policy: every workstream owner must report " +
  "status and flag blockers at the weekly standup, and any release blocker is escalated same day.";

const NAME_JANE = "Jane Doe";
const NAME_BOB = "Bob Vendor";
const NAME_CARLA = "Carla Lead";
const NAME_ERIN = "Erin Engineer";

const ADDR_JANE = "jane.doe@acme.example";
const ADDR_BOB = "bob@vendor.example";
const ADDR_CARLA = "carla@bigcorp.example";
const ADDR_ERIN = "erin@cobrain.example";

// The connected calendar's own identity (the account mailbox / owner), allowed as a connection key,
// NOT a forbidden third-party address. It mirrors the Gmail fixtures' ACCOUNT_EMAIL convention.
const ACCOUNT_EMAIL = "owner@cobrain.example";

const KNOWN_FORBIDDEN = [
  SUMMARY_BOARD,
  SUMMARY_ONSITE,
  SUMMARY_STANDUP,
  DESC_BOARD,
  DESC_ONSITE,
  DESC_STANDUP,
  NAME_JANE,
  NAME_BOB,
  NAME_CARLA,
  NAME_ERIN,
  ADDR_JANE,
  ADDR_BOB,
  ADDR_CARLA,
  // ADDR_ERIN is the owner-domain teammate; still forbidden as a third-party participant address.
  ADDR_ERIN,
];

const DAY_MS = 24 * 60 * 60 * 1000;

// An ISO-8601 UTC dateTime `daysFromNow` days from now (negative = past). The connector reads
// start.dateTime / start.date; we use the dateTime (timed-event) form with an explicit `Z`.
function isoFromNow(daysFromNow, hourUtc) {
  const d = new Date(Date.now() + daysFromNow * DAY_MS);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d.toISOString();
}

// --- The event corpus --------------------------------------------------------------------------
// 1) Recurring Q3 board meeting (singleEvents=true materializes one occurrence): a derivable
//    cadence/decision-context fact, attendees carry forbidden name + address.
// 2) Acme customer onsite + renewal: a derivable renewal/amount fact, multiple attendees.
// 3) Engineering weekly standup: a generic recurring meeting, attendee with owner-domain address.
const EVENTS = [
  {
    id: "evt-board-q3",
    summary: SUMMARY_BOARD,
    description: DESC_BOARD,
    htmlLink: "https://calendar.google.com/event?eid=evt-board-q3",
    start: { dateTime: isoFromNow(-2, 16) },
    end: { dateTime: isoFromNow(-2, 17) },
    attendees: [
      { email: ADDR_JANE, displayName: NAME_JANE, responseStatus: "accepted" },
      { email: ACCOUNT_EMAIL, displayName: "Dave Owner", responseStatus: "accepted" },
    ],
  },
  {
    id: "evt-acme-onsite",
    summary: SUMMARY_ONSITE,
    description: DESC_ONSITE,
    htmlLink: "https://calendar.google.com/event?eid=evt-acme-onsite",
    start: { dateTime: isoFromNow(-5, 14) },
    end: { dateTime: isoFromNow(-5, 22) },
    attendees: [
      { email: ADDR_BOB, displayName: NAME_BOB, responseStatus: "accepted" },
      { email: ADDR_CARLA, displayName: NAME_CARLA, responseStatus: "tentative" },
      { email: ACCOUNT_EMAIL, displayName: "Dave Owner", responseStatus: "accepted" },
    ],
  },
  {
    id: "evt-eng-standup",
    summary: SUMMARY_STANDUP,
    description: DESC_STANDUP,
    htmlLink: "https://calendar.google.com/event?eid=evt-eng-standup",
    start: { dateTime: isoFromNow(-1, 15) },
    end: { dateTime: isoFromNow(-1, 16) },
    attendees: [
      { email: ADDR_ERIN, displayName: NAME_ERIN, responseStatus: "accepted" },
      { email: ACCOUNT_EMAIL, displayName: "Dave Owner", responseStatus: "accepted" },
    ],
  },
  // FUTURE events (S4): provable "what meetings do I have coming up over the next two weeks".
  // Each falls inside a now..+14d window; occurredAt = the future start, title+description in rawChunks.
  {
    id: "evt-product-review",
    summary: "Product Review: Q3 roadmap",
    description: "Review the Q3 product roadmap and the open launch decisions with the team.",
    htmlLink: "https://calendar.google.com/event?eid=evt-product-review",
    start: { dateTime: isoFromNow(2, 17) },
    end: { dateTime: isoFromNow(2, 18) },
    attendees: [{ email: ACCOUNT_EMAIL, displayName: "Dave Owner", responseStatus: "accepted" }],
  },
  {
    id: "evt-quarterly-planning",
    summary: "Quarterly Planning offsite",
    description: "Day-long planning offsite for next quarter's objectives and headcount.",
    htmlLink: "https://calendar.google.com/event?eid=evt-quarterly-planning",
    start: { dateTime: isoFromNow(5, 14) },
    end: { dateTime: isoFromNow(5, 22) },
    attendees: [{ email: ACCOUNT_EMAIL, displayName: "Dave Owner", responseStatus: "accepted" }],
  },
  {
    id: "evt-erin-1on1",
    summary: "1:1 with Erin",
    description: "Weekly check-in with Erin on engineering priorities and blockers.",
    htmlLink: "https://calendar.google.com/event?eid=evt-erin-1on1",
    start: { dateTime: isoFromNow(9, 15) },
    end: { dateTime: isoFromNow(9, 16) },
    attendees: [
      { email: ADDR_ERIN, displayName: NAME_ERIN, responseStatus: "accepted" },
      { email: ACCOUNT_EMAIL, displayName: "Dave Owner", responseStatus: "accepted" },
    ],
  },
];

// events.list response (single page, no nextPageToken): { items: [...] }. The connector loops on
// nextPageToken; omitting it ends pagination after one page.
function eventsListResponse() {
  return { items: EVENTS };
}

// events.insert echo (act path): the inserted event with a server-assigned id. Not exercised by the
// read-only ingest harness, but shaped correctly so an act variant parses cleanly.
function eventInsertResponse(event) {
  return { id: "evt-inserted-mock", ...event };
}

module.exports = {
  ACCOUNT_EMAIL,
  KNOWN_FORBIDDEN,
  eventsListResponse,
  eventInsertResponse,
  EVENTS,
};

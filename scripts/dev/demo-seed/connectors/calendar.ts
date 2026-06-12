// Google Calendar demo seed: AsterOps events parsed by the REAL calendar transport/connector via a
// synthetic fetch. Carries the Acme QBR (renewal kickoff), the mobile-launch readiness review, and a
// forward-dated Orion save-call. No em dashes (CLAUDE.md).
import { ok, type AppResult } from "@connectai/result";
import { CalendarConnector } from "@connectai/connections";
import { createCalendarTransport } from "../../../../packages/connections/src/connectors/calendar/transport.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathMatches, type SyntheticRoute } from "../synthetic-fetch.js";
import { PEOPLE, ACCOUNTS, daysAgoIso } from "../fixtures/asterops.js";

interface EventSpec {
  id: string;
  startDaysAgo: number; // negative = future
  durationMin: number;
  summary: string;
  description: string;
  attendees: { name: string; email: string }[];
}

const EVENTS: EventSpec[] = [
  {
    id: "ev_acme_qbr",
    startDaysAgo: 5,
    durationMin: 60,
    summary: "Acme QBR + renewal kickoff",
    description:
      "Quarterly business review with Acme Robotics and renewal kickoff. Agenda: usage, the open enterprise SSO " +
      "issue (a hard blocker for their renewal), and the $48k renewal timeline.",
    attendees: [PEOPLE.headSales, ACCOUNTS.acme.contact],
  },
  {
    id: "ev_mobile_readiness",
    startDaysAgo: 2,
    durationMin: 45,
    summary: "Mobile launch readiness review",
    description:
      "Go/no-go review for the Q4 mobile app launch. Open blockers: the enterprise SSO bug (Ravi) and final QA. " +
      "Target a November beta.",
    attendees: [PEOPLE.cto, PEOPLE.pm, PEOPLE.eng],
  },
  {
    id: "ev_orion_save",
    startDaysAgo: -3,
    durationMin: 30,
    summary: "Orion Health save call",
    description:
      "Retention call with Orion Health after the repeated downtime incidents. Goal: a remediation plan to de-risk " +
      "the renewal and address the churn risk.",
    attendees: [PEOPLE.supportLead, ACCOUNTS.orion.contact],
  },
  {
    id: "ev_weekly_standup",
    startDaysAgo: 1,
    durationMin: 30,
    summary: "Weekly team standup",
    description: "Weekly all-hands standup: launch progress, sales pipeline, support load.",
    attendees: [PEOPLE.ceo, PEOPLE.cto, PEOPLE.pm],
  },
  {
    id: "ev_board",
    startDaysAgo: 10,
    durationMin: 90,
    summary: "Q3 board meeting",
    description: "Board meeting: revenue review, the mobile launch plan, and the Q3 sales quarter.",
    attendees: [PEOPLE.ceo, PEOPLE.finance],
  },
];

function eventItem(spec: EventSpec): unknown {
  const start = daysAgoIso(spec.startDaysAgo);
  const end = new Date(new Date(start).getTime() + spec.durationMin * 60 * 1000).toISOString();
  return {
    id: spec.id,
    summary: spec.summary,
    description: spec.description,
    htmlLink: `https://calendar.google.com/event?eid=${spec.id}`,
    start: { dateTime: start },
    end: { dateTime: end },
    attendees: spec.attendees.map((a) => ({ email: a.email, displayName: a.name, responseStatus: "accepted" })),
    organizer: { email: PEOPLE.ceo.email, displayName: PEOPLE.ceo.name },
  };
}

function routes(): SyntheticRoute[] {
  return [
    {
      match: pathMatches("GET", /^\/calendar\/v3\/calendars\/[^/]+\/events$/),
      respond: () => ({ items: EVENTS.map(eventItem) }),
    },
  ];
}

export const calendarSeed: DemoConnectorSeed = {
  connectorKey: "google_calendar",
  provider: "GOOGLE_CALENDAR",
  async read({ workspaceId, providerAccountId }) {
    const connector = new CalendarConnector({
      repository: { getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub") },
      transport: createCalendarTransport(buildSyntheticFetch(routes())),
    });
    const result = await connector.read({ kind: "calendar.event", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`calendar read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};

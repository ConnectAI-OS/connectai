// Calendly connector contract test: the golden harness plus an offline fixture client. No network.
// The fixture's event title, invitee names, emails, and question answers are listed in
// knownForbiddenStrings, so the harness proves none of them leak into any NON-rawChunks field. Under
// GOVERNED-RAW (database rules section 2) the event NAME, the invitee question/answer free text, and the
// human-readable location text legitimately persist on the durable rawChunks carrier; the harness and
// the negative whole-record check both exempt the rawChunks subtree, and a dedicated test below proves
// the event name + answer are recoverable from rawChunks while still absent from every other field.

import { describe, expect, it, vi } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import {
  CalendlyConnector,
  type CalendlyClient,
  type CalendlyScheduledEvent,
} from "../calendly-connector.js";

const RAW_EVENT_NAME = "Enterprise Demo with Globex";
const RAW_INVITEE_NAME = "Jordan Lee";
const RAW_INVITEE_EMAIL = "jordan.lee@globex.example";
const RAW_GUEST_EMAIL = "procurement@globex.example";
const RAW_HOST_URI = "https://api.calendly.com/users/AAAAAAAAAAAAAAAA";
const RAW_ANSWER = "Budget discussion for the south-region rollout.";
// A Zoom join_url carrying an access secret in the query string: the secret-bearing-URL hazard (the
// Stripe-receipt-URL analogue). It must NOT reach rawChunks or any other field.
const RAW_JOIN_URL = "https://zoom.example/j/8675309?pwd=SUPERSECRETtoken123";
const EVENT_UUID = "11111111-2222-3333-4444-555555555555";
const EVENT_URI = `https://api.calendly.com/scheduled_events/${EVENT_UUID}`;
const EVENT_START = "2026-06-20T16:00:00.000000Z";
const EVENT_END = "2026-06-20T16:30:00.000000Z";
const NEXT_CURSOR = "calendly-cursor-2026-06-20T16:00:00Z";

const fixtureEvent: CalendlyScheduledEvent = {
  uri: EVENT_URI,
  uuid: EVENT_UUID,
  name: RAW_EVENT_NAME,
  status: "active",
  start_time: EVENT_START,
  end_time: EVENT_END,
  event_type: "https://api.calendly.com/event_types/AAAAAAAAAAAAAAAA",
  event_memberships: [{ user: RAW_HOST_URI }],
  event_guests: [{ email: RAW_GUEST_EMAIL }],
  location: { type: "zoom_conference", join_url: RAW_JOIN_URL },
  invitees_counter: { total: 1, active: 1, limit: 1 },
  calendar_event: { kind: "google", external_id: "redacted-calendar-event-id" },
};

function fixtureClient(): CalendlyClient {
  return {
    async listScheduledEvents() {
      return ok({
        items: [fixtureEvent],
        nextCursor: NEXT_CURSOR,
      });
    },
    async listEventInvitees() {
      return ok({
        items: [
          {
            uri: `${EVENT_URI}/invitees/99999999-aaaa-bbbb-cccc-dddddddddddd`,
            email: RAW_INVITEE_EMAIL,
            name: RAW_INVITEE_NAME,
            status: "active",
            questions_and_answers: [
              {
                question: "What should we cover?",
                answer: RAW_ANSWER,
              },
            ],
          },
        ],
      });
    },
    async getCurrentUser() {
      return ok(RAW_HOST_URI);
    },
  };
}

const synthesize = () =>
  "Calendly meeting was scheduled for a customer demo with one active invitee.";

runConnectorContractTests({
  makeConnector: () => new CalendlyConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "calendly", reads: ["calendar.event"], actions: [] },
  reads: [
    {
      name: "scheduled events with invitee context",
      query: {
        kind: "calendar.event",
        workspaceId: "w1",
        providerAccountId: "a1",
        window: { after: new Date("2026-06-01T00:00:00.000Z"), limit: 50 },
      },
      knownForbiddenStrings: [
        RAW_EVENT_NAME,
        RAW_INVITEE_NAME,
        RAW_INVITEE_EMAIL,
        RAW_GUEST_EMAIL,
        RAW_HOST_URI,
        RAW_ANSWER,
        RAW_JOIN_URL,
      ],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "invitee email leaked into derived",
      records: [
        {
          connectorId: "calendly",
          kind: "calendar.event",
          derived: `Meeting with ${RAW_INVITEE_EMAIL} about the demo.`,
          breadcrumb: {
            provider: "CALENDLY",
            externalId: EVENT_UUID,
            permalink: EVENT_URI,
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("CalendlyConnector.read", () => {
  it("fetches invitees for each scheduled event and emits only derived calendar.event records", async () => {
    const client = fixtureClient();
    const listEventInvitees = vi.spyOn(client, "listEventInvitees");
    const connector = new CalendlyConnector({ client, synthesize });

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      timeMin: "2026-06-01T00:00:00.000Z",
      timeMax: "2026-07-01T00:00:00.000Z",
    });

    expect(listEventInvitees).toHaveBeenCalledWith({
      eventUri: EVENT_URI,
      eventUuid: EVENT_UUID,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nextCursor).toBe(NEXT_CURSOR);
    expect(result.data.records).toHaveLength(1);

    const record = result.data.records[0]!;
    expect(record.connectorId).toBe("calendly");
    expect(record.kind).toBe("calendar.event");
    expect(record.breadcrumb).toEqual({
      provider: "CALENDLY",
      externalId: EVENT_UUID,
      permalink: EVENT_URI,
    });
    expect(record.occurredAt?.toISOString()).toBe("2026-06-20T16:00:00.000Z");
    expect(record.participantsHash).toMatch(/^[a-f0-9]{64}$/);

    // GOVERNED-RAW: the event name + invitee question/answer free text persist ONLY on rawChunks.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);

    // The raw event name and the invitee answer are recoverable from the windowed rawChunks substrate.
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_EVENT_NAME);
    expect(reconstructed).toContain(RAW_ANSWER);

    // seq is contiguous from 0.
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // Negative: NO raw name / answer / email / invitee name appears in ANY non-rawChunks field. The
    // host URI is also a per-record identifier that must never leak outside rawChunks.
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RAW_EVENT_NAME);
    expect(serializedNonRaw).not.toContain(RAW_INVITEE_NAME);
    expect(serializedNonRaw).not.toContain(RAW_INVITEE_EMAIL);
    expect(serializedNonRaw).not.toContain(RAW_GUEST_EMAIL);
    expect(serializedNonRaw).not.toContain(RAW_HOST_URI);
    expect(serializedNonRaw).not.toContain(RAW_ANSWER);

    // The invitee email / name and host URI are also NOT in rawChunks (rawChunks carries event name +
    // QA free text + location text only, never participant identifiers).
    expect(reconstructed).not.toContain(RAW_INVITEE_EMAIL);
    expect(reconstructed).not.toContain(RAW_INVITEE_NAME);
    expect(reconstructed).not.toContain(RAW_GUEST_EMAIL);
    expect(reconstructed).not.toContain(RAW_HOST_URI);

    // The Zoom join_url is a bearer capability URL carrying an access secret (`?pwd=...`); it must NOT
    // appear on rawChunks NOR anywhere else on the record (the Stripe-receipt-URL exclusion).
    expect(reconstructed).not.toContain(RAW_JOIN_URL);
    expect(reconstructed).not.toContain("pwd=");
    expect(serializedNonRaw).not.toContain(RAW_JOIN_URL);
  });

  it("windows human-readable location text (physical address + additional_info) but never a join_url/data secret", async () => {
    const PHYSICAL_ADDRESS = "Globex HQ, 500 Market St, Suite 1200, San Francisco";
    const ADDITIONAL_INFO = "Park in lot B and ask reception for the demo room.";
    const SECRET_PWD = "https://meet.example/abc?authuser=0&secret=DONOTLEAK";
    const client: CalendlyClient = {
      async listScheduledEvents() {
        return ok({
          items: [
            {
              uri: EVENT_URI,
              uuid: EVENT_UUID,
              name: RAW_EVENT_NAME,
              status: "active",
              start_time: EVENT_START,
              // A custom/physical location object: human text in `location` + `additional_info` (durable),
              // but ALSO a join_url and a `data` blob with a password (must be excluded).
              location: {
                type: "physical",
                location: PHYSICAL_ADDRESS,
                additional_info: ADDITIONAL_INFO,
                join_url: SECRET_PWD,
                data: { password: "PLAINTEXTPW" },
              },
            },
          ],
        });
      },
      async listEventInvitees() {
        return ok({ items: [] });
      },
      async getCurrentUser() {
        return ok(RAW_HOST_URI);
      },
    };

    const connector = new CalendlyConnector({ client, synthesize });
    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    const reconstructed = (record.rawChunks ?? []).map((c) => c.text).join("");

    // Human-readable location free text is durable on rawChunks.
    expect(reconstructed).toContain(PHYSICAL_ADDRESS);
    expect(reconstructed).toContain(ADDITIONAL_INFO);
    expect(reconstructed).toContain(RAW_EVENT_NAME);
    // The join_url and the data-blob password are NOT on rawChunks (nor anywhere on the record).
    expect(reconstructed).not.toContain(SECRET_PWD);
    expect(reconstructed).not.toContain("secret=");
    expect(reconstructed).not.toContain("PLAINTEXTPW");
    expect(JSON.stringify(record)).not.toContain(SECRET_PWD);
    expect(JSON.stringify(record)).not.toContain("PLAINTEXTPW");
  });

  it("emits an empty rawChunks array for an event with no human-readable text", async () => {
    const client: CalendlyClient = {
      async listScheduledEvents() {
        return ok({
          items: [
            {
              // No name, only an integration location (join_url only), no QA: nothing recall-bearing.
              uri: EVENT_URI,
              uuid: EVENT_UUID,
              status: "active",
              start_time: EVENT_START,
              location: { type: "zoom_conference", join_url: RAW_JOIN_URL },
            },
          ],
        });
      },
      async listEventInvitees() {
        return ok({ items: [{ uri: `${EVENT_URI}/invitees/x`, status: "active" }] });
      },
      async getCurrentUser() {
        return ok(RAW_HOST_URI);
      },
    };

    const connector = new CalendlyConnector({ client, synthesize });
    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    // Empty-event: rawChunks is an empty array now (the key is always present), and the join_url did not sneak in.
    expect(record.rawChunks).toEqual([]);
    expect(JSON.stringify(record)).not.toContain(RAW_JOIN_URL);
  });

  it("passes the source-agnostic read window through to the Calendly client", async () => {
    const client = fixtureClient();
    const listScheduledEvents = vi.spyOn(client, "listScheduledEvents");
    const connector = new CalendlyConnector({ client, synthesize });
    const window = {
      sinceCursor: "previous-watermark",
      after: new Date("2026-06-01T00:00:00.000Z"),
      before: new Date("2026-06-30T00:00:00.000Z"),
      limit: 25,
    };

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      window,
    });

    expect(result.ok).toBe(true);
    expect(listScheduledEvents).toHaveBeenCalledWith({ window });
  });
});

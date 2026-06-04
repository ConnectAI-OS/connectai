// CalendlyConnector: read-only Calendly scheduled-event source satisfying the generic Connector
// contract. A scheduled event plus invitee context maps to the existing calendar.event read kind.
//
// PRIVACY (database rules section 2): event names, invitee names, invitee emails, event guest emails,
// question answers, and host/user identifiers are transient. read() passes them only to the
// synthesizer and participants hash, then drops them. Returned LakeRecords carry only derived text,
// a CALENDLY breadcrumb, occurredAt, and a single opaque participantsHash.

import { err, ok, type AppResult } from "@connectai/result";
import type {
  Connector,
  CapabilityDescriptor,
  LakeRecord,
  ReadResult,
  ReadWindow,
  ActionOutcome,
  ConnectionStatus,
  ReadQuery,
  ConnectorAction,
} from "@connectai/connectors-core";
import { hashParticipants } from "./privacy.js";
import { normalizeGrantedScopes } from "./connector-helpers.js";

const CALENDLY_CONNECTOR_ID = "calendly";
const CALENDLY_PROVIDER = "CALENDLY";

export const CALENDLY_CONNECTOR_SCOPES = [
  "scheduled_events:read",
  "users:read",
] as const;

export type CalendlyLocation = Record<string, unknown>;

export type CalendlyScheduledEvent = {
  uri: string;
  uuid?: string;
  name?: string;
  status?: string;
  start_time?: string;
  end_time?: string;
  event_type?: string;
  location?: CalendlyLocation | null;
  event_memberships?: Array<{
    user?: string;
    user_email?: string;
    user_name?: string;
  }>;
  event_guests?: Array<{ email?: string }>;
  invitees_counter?: {
    total?: number;
    active?: number;
    limit?: number;
  };
  calendar_event?: {
    kind?: string;
    external_id?: string;
  } | null;
};

export type CalendlyInvitee = {
  uri: string;
  email?: string;
  name?: string;
  status?: string;
  timezone?: string;
  questions_and_answers?: Array<{
    question?: string;
    answer?: string;
  }>;
};

export interface CalendlyClient {
  listScheduledEvents(args: { window?: ReadWindow }): Promise<
    AppResult<{
      items: CalendlyScheduledEvent[];
      nextCursor?: string;
      cursorReset?: boolean;
    }>
  >;
  listEventInvitees(args: {
    eventUri: string;
    eventUuid?: string;
  }): Promise<AppResult<{ items: CalendlyInvitee[] }>>;
  getCurrentUser(): Promise<AppResult<string>>;
}

export type CalendlySynthesize = (input: {
  event: {
    name: string;
    status: string;
    startTime: string | null;
    endTime: string | null;
    locationKind: string | null;
    inviteeCount: number;
    activeInviteeCount: number;
  };
  invitees: ReadonlyArray<{
    status: string;
    timezone: string | null;
    questionsAndAnswers: ReadonlyArray<{
      question: string;
      answer: string;
    }>;
  }>;
}) => string | Promise<string>;

const defaultSynthesize: CalendlySynthesize = ({ event }) => {
  const when = event.startTime ? ` starting ${event.startTime}` : "";
  const status = event.status ? ` (${event.status})` : "";
  return `Calendly scheduled event${when}${status} with ${event.activeInviteeCount} active invitee(s).`;
};

export type CalendlyConnectorDeps = {
  client?: CalendlyClient;
  grantedScopes?: string | readonly string[];
  synthesize?: CalendlySynthesize;
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "CALENDLY_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

function safeString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function firstNonEmpty(values: Array<string | undefined>): string | undefined {
  return values.find((value) => typeof value === "string" && value.length > 0);
}

function calendlyUuidFromUri(uri: string): string | undefined {
  const marker = "/scheduled_events/";
  const index = uri.indexOf(marker);
  if (index === -1) return undefined;
  const rest = uri.slice(index + marker.length);
  const [uuid] = rest.split("/");
  return uuid && uuid.length > 0 ? uuid : undefined;
}

function occurredAtFromEvent(event: CalendlyScheduledEvent): Date | null {
  if (!event.start_time) return null;
  const occurredAt = new Date(event.start_time);
  return Number.isNaN(occurredAt.getTime()) ? null : occurredAt;
}

function locationKind(location: CalendlyLocation | null | undefined): string | null {
  if (!location) return null;
  const kind = location["type"] ?? location["kind"];
  return typeof kind === "string" && kind.length > 0 ? kind : null;
}

function queryWindow(query: Extract<ReadQuery, { kind: "calendar.event" }>): ReadWindow | undefined {
  const base = query.window;
  const after =
    base?.after ??
    (query.timeMin && !Number.isNaN(Date.parse(query.timeMin))
      ? new Date(query.timeMin)
      : undefined);
  const before =
    base?.before ??
    (query.timeMax && !Number.isNaN(Date.parse(query.timeMax))
      ? new Date(query.timeMax)
      : undefined);
  if (!base && !after && !before) return undefined;
  return {
    ...(base?.sinceCursor ? { sinceCursor: base.sinceCursor } : {}),
    ...(after ? { after } : {}),
    ...(before ? { before } : {}),
    ...(base?.limit !== undefined ? { limit: base.limit } : {}),
  };
}

function participantIdentifiers(args: {
  event: CalendlyScheduledEvent;
  invitees: CalendlyInvitee[];
}): string[] {
  const identifiers: string[] = [];
  for (const membership of args.event.event_memberships ?? []) {
    if (membership.user) identifiers.push(membership.user);
    if (membership.user_email) identifiers.push(membership.user_email);
    if (membership.user_name) identifiers.push(membership.user_name);
  }
  for (const guest of args.event.event_guests ?? []) {
    if (guest.email) identifiers.push(guest.email);
  }
  for (const invitee of args.invitees) {
    if (invitee.email) identifiers.push(invitee.email);
    if (invitee.name) identifiers.push(invitee.name);
    if (invitee.uri) identifiers.push(invitee.uri);
  }
  return identifiers;
}

function inviteeSynthesisInput(invitees: CalendlyInvitee[]) {
  return invitees.map((invitee) => ({
    status: safeString(invitee.status),
    timezone: invitee.timezone ?? null,
    questionsAndAnswers: (invitee.questions_and_answers ?? []).map((qa) => ({
      question: safeString(qa.question),
      answer: safeString(qa.answer),
    })),
  }));
}

function eventSynthesisInput(
  event: CalendlyScheduledEvent,
  invitees: CalendlyInvitee[],
) {
  const activeInviteeCount = invitees.filter((invitee) => invitee.status !== "canceled").length;
  return {
    name: safeString(event.name),
    status: safeString(event.status),
    startTime: event.start_time ?? null,
    endTime: event.end_time ?? null,
    locationKind: locationKind(event.location),
    inviteeCount: invitees.length,
    activeInviteeCount,
  };
}

function healthStatusFromError(code: string): ConnectionStatus {
  const actionRequired =
    code === "CALENDLY_UNAUTHORIZED" ||
    code === "CALENDLY_FORBIDDEN" ||
    code === "CALENDLY_MISSING_SCOPE" ||
    code === "UNAUTHORIZED" ||
    code === "FORBIDDEN" ||
    code === "missing_scope";
  if (actionRequired) {
    return {
      state: "ACTION_REQUIRED",
      reason: `Calendly auth check failed (${code}); re-authorize the connection.`,
    };
  }
  return {
    state: "ERROR",
    reason: `Calendly auth check error (${code}).`,
  };
}

export class CalendlyConnector implements Connector {
  constructor(private readonly deps: CalendlyConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: CALENDLY_CONNECTOR_ID,
      provider: CALENDLY_PROVIDER,
      reads: ["calendar.event"],
      actions: [],
      scopes: normalizeGrantedScopes(
        this.deps.grantedScopes,
        CALENDLY_CONNECTOR_SCOPES,
      ),
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "calendar.event") {
      return err({
        code: "CALENDLY_READ_KIND_UNSUPPORTED",
        message: `CalendlyConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Calendly read");

    const window = queryWindow(query);
    const listed = await this.deps.client.listScheduledEvents({
      ...(window ? { window } : {}),
    });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const event of listed.data.items) {
      const externalId = firstNonEmpty([
        event.uuid,
        calendlyUuidFromUri(event.uri),
        event.uri,
      ]);
      if (!externalId || !event.uri) continue;

      const occurredAt = occurredAtFromEvent(event);
      if (!occurredAt) continue;

      const invitees = await this.deps.client.listEventInvitees({
        eventUri: event.uri,
        ...(event.uuid ? { eventUuid: event.uuid } : {}),
      });
      if (!invitees.ok) return invitees;

      const derived = await synthesize({
        event: eventSynthesisInput(event, invitees.data.items),
        invitees: inviteeSynthesisInput(invitees.data.items),
      });
      const participantsHash = hashParticipants(
        participantIdentifiers({ event, invitees: invitees.data.items }),
      );

      records.push({
        connectorId: CALENDLY_CONNECTOR_ID,
        kind: "calendar.event",
        derived,
        breadcrumb: {
          provider: CALENDLY_PROVIDER,
          externalId,
          permalink: event.uri,
        },
        occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
      });
    }

    return ok({
      records,
      ...(listed.data.nextCursor ? { nextCursor: listed.data.nextCursor } : {}),
      ...(listed.data.cursorReset ? { cursorReset: true } : {}),
    });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "CALENDLY_ACT_UNSUPPORTED",
      message: `CalendlyConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Calendly health check");
    const probe = await this.deps.client.getCurrentUser();
    if (probe.ok) return ok({ state: "HEALTHY" });
    return ok(healthStatusFromError(probe.error.code));
  }
}

// The live CalendlyClient over Calendly API v2 (https://api.calendly.com). The OAuth access token or
// PAT is injected by the live factory (read from the vault); this transport never reads the vault and
// never logs the token. It honors the window (sinceCursor / after -> min_start_time, before ->
// max_start_time, limit -> record cap) and returns the max start_time observed as nextCursor.
//
// Scope: GET /users/me discovers the user URI when the credential payload does not already include
// one. GET /scheduled_events pulls scheduled events for that user (or an explicitly configured
// organization URI), then GET /scheduled_events/{uuid}/invitees pulls invitee context per event.
//
// PRIVACY (GOVERNED-RAW, database rules section 2): this transport returns provider-shaped events and
// invitees to CalendlyConnector.read(). The connector windows the human-readable raw (event name,
// invitee question/answer free text, human-readable location text) onto the durable rawChunks carrier,
// feeds emails / names / user URIs only to the opaque participantsHash and the synthesizer, and never
// puts a join_url / per-record id / timestamp on rawChunks. The transport itself never logs the token.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type {
  CalendlyClient,
  CalendlyInvitee,
  CalendlyScheduledEvent,
} from "../calendly-connector.js";

const CALENDLY_API_BASE = "https://api.calendly.com";
const DEFAULT_PAGE_COUNT = 100;

type Fetcher = typeof fetch;

export interface CalendlyTransportOptions {
  // Prefer a user URI for ordinary OAuth installs. Organization-wide reads require owner/admin
  // permissions, so they are used only when no user URI is configured.
  userUri?: string;
  organizationUri?: string;
  // Calendly count page size. API max is 100.
  pageCount?: number;
}

type CalendlyCallResult =
  | { ok: true; status: number; data: unknown }
  | { ok: false; status: number; data: unknown; code: string; retryAfter?: number };

// Narrow an unknown JSON value to a string-keyed record for safe field access.
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

// A Calendly list endpoint returns `{ collection: [...], pagination: { next_page_token } }`. Extract the
// array and the next page token defensively from the unknown JSON body.
function collectionOf(data: unknown): unknown[] {
  const collection = asRecord(data)["collection"];
  return Array.isArray(collection) ? collection : [];
}

function nextPageTokenOf(data: unknown): string | undefined {
  return asString(asRecord(asRecord(data)["pagination"])["next_page_token"]);
}

type CurrentUser = {
  userUri?: string;
  organizationUri?: string;
};

function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, accept: "application/json" };
}

function stablePageCount(value: number | undefined): number {
  if (!value || value <= 0) return DEFAULT_PAGE_COUNT;
  return Math.min(Math.floor(value), DEFAULT_PAGE_COUNT);
}

function validDate(raw: string | undefined): Date | undefined {
  if (!raw) return undefined;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function uuidFromEventUri(eventUri: string): string | undefined {
  const marker = "/scheduled_events/";
  const index = eventUri.indexOf(marker);
  if (index === -1) return undefined;
  const rest = eventUri.slice(index + marker.length);
  const [uuid] = rest.split("/");
  return uuid && uuid.length > 0 ? uuid : undefined;
}

function classify(status: number, data: unknown): string {
  const body = asRecord(data);
  const code = asString(body["error"]) ?? asString(body["code"]) ?? asString(body["title"]) ?? "";
  const message = asString(body["message"]) ?? "";
  const combined = `${code} ${message}`.toLowerCase();
  if (status === 401) return "CALENDLY_UNAUTHORIZED";
  if (status === 403 && combined.includes("scope")) return "CALENDLY_MISSING_SCOPE";
  if (status === 403) return "CALENDLY_FORBIDDEN";
  if (status === 429) return "CALENDLY_RATE_LIMITED";
  return "CALENDLY_PROVIDER_ERROR";
}

function toError(prefix: string, res: Extract<CalendlyCallResult, { ok: false }>) {
  return err({
    code: res.code,
    message: `${prefix} failed (${res.code}; HTTP ${res.status})`,
    statusHint: res.status,
    ...(res.retryAfter !== undefined ? { details: { retryAfter: res.retryAfter } } : {}),
  });
}

export function createCalendlyTransport(args: {
  token: string;
  fetcher?: Fetcher;
  options?: CalendlyTransportOptions;
}): CalendlyClient {
  const apiBase = process.env["CALENDLY_API_URL"] ?? CALENDLY_API_BASE;
  const fetcher = args.fetcher ?? fetch;
  const pageCount = stablePageCount(args.options?.pageCount);
  let cachedCurrentUser: CurrentUser | null = null;

  async function call(
    path: string,
    params?: Record<string, string | undefined>,
  ): Promise<CalendlyCallResult> {
    const url = new URL(path, apiBase);
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined && value.length > 0) url.searchParams.set(key, value);
    }
    const response = await fetcher(url.toString(), {
      headers: authHeaders(args.token),
    });
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after") ?? "1");
      const data: unknown = await response.json().catch(() => null);
      return {
        ok: false,
        status: 429,
        data,
        code: "CALENDLY_RATE_LIMITED",
        retryAfter: Number.isFinite(retryAfter) ? retryAfter : 1,
      };
    }
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, status: response.status, data, code: classify(response.status, data) };
    }
    return { ok: true, status: response.status, data };
  }

  async function fetchCurrentUser(): Promise<AppResult<CurrentUser>> {
    if (cachedCurrentUser) return ok(cachedCurrentUser);
    const res = await call("/users/me");
    if (!res.ok) return toError("Calendly /users/me", res);
    const body = asRecord(res.data);
    const resource = asRecord(body["resource"] ?? res.data);
    const userUri = asString(resource["uri"]);
    const organizationUri = asString(resource["current_organization"]);
    cachedCurrentUser = {
      ...(userUri ? { userUri } : {}),
      ...(organizationUri ? { organizationUri } : {}),
    };
    return ok(cachedCurrentUser);
  }

  async function readScope(): Promise<AppResult<{ user?: string; organization?: string }>> {
    if (args.options?.userUri) return ok({ user: args.options.userUri });
    if (args.options?.organizationUri) return ok({ organization: args.options.organizationUri });
    const current = await fetchCurrentUser();
    if (!current.ok) return current;
    if (current.data.userUri) return ok({ user: current.data.userUri });
    if (current.data.organizationUri) return ok({ organization: current.data.organizationUri });
    return err({
      code: "CALENDLY_PROFILE_MISSING",
      message: "Calendly /users/me did not return a user or organization URI.",
      statusHint: 502,
    });
  }

  return {
    async getCurrentUser(): Promise<AppResult<string>> {
      const current = await fetchCurrentUser();
      if (!current.ok) return current;
      return ok(current.data.userUri ?? current.data.organizationUri ?? "calendly-user");
    },

    async listScheduledEvents({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: CalendlyScheduledEvent[]; nextCursor?: string }>> {
      const scope = await readScope();
      if (!scope.ok) return scope;

      const lowerBound = validDate(window?.sinceCursor) ?? window?.after;
      const upperBound = window?.before;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const items: CalendlyScheduledEvent[] = [];
      let pageToken: string | undefined;
      let watermark: Date | undefined = lowerBound;

      for (;;) {
        const remaining = cap ? Math.max(0, cap - items.length) : undefined;
        if (remaining === 0) break;
        const count = remaining ? Math.min(pageCount, remaining) : pageCount;
        const res = await call("/scheduled_events", {
          ...(scope.data.user ? { user: scope.data.user } : {}),
          ...(scope.data.organization ? { organization: scope.data.organization } : {}),
          ...(lowerBound ? { min_start_time: lowerBound.toISOString() } : {}),
          ...(upperBound ? { max_start_time: upperBound.toISOString() } : {}),
          count: String(count),
          ...(pageToken ? { page_token: pageToken } : {}),
        });
        if (!res.ok) return toError("Calendly scheduled_events", res);

        for (const event of collectionOf(res.data)) {
          items.push(event as CalendlyScheduledEvent);
          const eventStart = validDate(asString(asRecord(event)["start_time"]));
          if (eventStart && (!watermark || eventStart.getTime() > watermark.getTime())) {
            watermark = eventStart;
          }
          if (cap && items.length >= cap) break;
        }

        if (cap && items.length >= cap) break;
        const nextPageToken = nextPageTokenOf(res.data);
        if (!nextPageToken) break;
        pageToken = nextPageToken;
      }

      const nextCursor = watermark ? watermark.toISOString() : undefined;
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },

    async listEventInvitees({
      eventUri,
      eventUuid,
    }: {
      eventUri: string;
      eventUuid?: string;
    }): Promise<AppResult<{ items: CalendlyInvitee[] }>> {
      const uuid = eventUuid ?? uuidFromEventUri(eventUri);
      if (!uuid) {
        return err({
          code: "CALENDLY_EVENT_UUID_MISSING",
          message: "Calendly event URI did not contain a scheduled event uuid.",
          statusHint: 400,
        });
      }

      const items: CalendlyInvitee[] = [];
      let pageToken: string | undefined;
      for (;;) {
        const res = await call(`/scheduled_events/${encodeURIComponent(uuid)}/invitees`, {
          count: String(pageCount),
          ...(pageToken ? { page_token: pageToken } : {}),
        });
        if (!res.ok) return toError("Calendly scheduled_event invitees", res);

        for (const invitee of collectionOf(res.data)) items.push(invitee as CalendlyInvitee);

        const nextPageToken = nextPageTokenOf(res.data);
        if (!nextPageToken) break;
        pageToken = nextPageToken;
      }
      return ok({ items });
    },
  };
}

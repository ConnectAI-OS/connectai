// The live CalendlyClient over Calendly API v2 (https://api.calendly.com). The OAuth access token or
// PAT is injected by the live factory (read from the vault); this transport never reads the vault and
// never logs the token. It honors the window (sinceCursor / after -> min_start_time, before ->
// max_start_time, limit -> record cap) and returns the max start_time observed as nextCursor.
//
// Scope: GET /users/me discovers the user URI when the credential payload does not already include
// one. GET /scheduled_events pulls scheduled events for that user (or an explicitly configured
// organization URI), then GET /scheduled_events/{uuid}/invitees pulls invitee context per event.
//
// PRIVACY: this transport returns provider-shaped events and invitees to CalendlyConnector.read().
// The connector synthesizes-and-discards raw event names, emails, question answers, and user IDs
// before returning LakeRecords.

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
type JsonRecord = Record<string, unknown>;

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

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function stringField(value: unknown, key: string): string | undefined {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === "string" && field.length > 0 ? field : undefined;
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
  const code =
    stringField(data, "error") ??
    stringField(data, "code") ??
    stringField(data, "title") ??
    "";
  const message = stringField(data, "message") ?? "";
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
    const responseRecord = asRecord(res.data);
    const resource = asRecord(responseRecord?.["resource"]) ?? responseRecord;
    const userUri = stringField(resource, "uri");
    const organizationUri = stringField(resource, "current_organization");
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

        const data = asRecord(res.data);
        const collection: unknown[] = Array.isArray(data?.["collection"]) ? data["collection"] : [];
        for (const event of collection) {
          items.push(event as CalendlyScheduledEvent);
          const eventStart = validDate(stringField(event, "start_time"));
          if (eventStart && (!watermark || eventStart.getTime() > watermark.getTime())) {
            watermark = eventStart;
          }
          if (cap && items.length >= cap) break;
        }

        if (cap && items.length >= cap) break;
        const pagination = asRecord(data?.["pagination"]);
        const nextPageToken = stringField(pagination, "next_page_token");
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

        const data = asRecord(res.data);
        const collection: unknown[] = Array.isArray(data?.["collection"]) ? data["collection"] : [];
        for (const invitee of collection) items.push(invitee as CalendlyInvitee);

        const pagination = asRecord(data?.["pagination"]);
        const nextPageToken = stringField(pagination, "next_page_token");
        if (!nextPageToken) break;
        pageToken = nextPageToken;
      }
      return ok({ items });
    },
  };
}

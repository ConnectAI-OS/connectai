// Live HubSpot CRM transport over the sanctioned HubSpot REST APIs. It searches deal records by
// hs_lastmodifieddate, fetches association IDs for each deal, and returns only reduced CRM signal
// objects. Raw deal names, contact/company names, emails, notes, descriptions, and exact amounts are
// not returned by this module.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type {
  HubSpotAmountClass,
  HubSpotClient,
  HubSpotCloseTiming,
  HubSpotDeal,
  HubSpotEngagementSignal,
} from "../hubspot-connector.js";

const HUBSPOT_API_BASE = "https://api.hubapi.com";
const PAGE_SIZE = 100;

const DEAL_PROPERTIES = [
  "hs_object_id",
  "hs_lastmodifieddate",
  "dealstage",
  "pipeline",
  "amount",
  "closedate",
  "hubspot_owner_id",
  "notes_last_updated",
  "notes_last_contacted",
  "num_contacted_notes",
  "num_notes",
  "hs_last_activity_date",
  "engagements_last_meeting_booked",
] as const;

type Fetcher = typeof fetch;

interface HubSpotCallResult {
  ok: boolean;
  status: number;
  data: any;
  code?: string;
  retryAfter?: number;
}

export interface HubSpotTransportOptions {
  hubId?: string;
}

export function createHubSpotTransport(args: {
  accessToken: string;
  fetcher?: Fetcher;
  options?: HubSpotTransportOptions;
}): HubSpotClient {
  const apiBase = process.env["HUBSPOT_API_URL"] ?? HUBSPOT_API_BASE;
  const fetcher = args.fetcher ?? fetch;
  const hubId = args.options?.hubId;

  async function call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<HubSpotCallResult> {
    const response = await fetcher(`${apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${args.accessToken}`,
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after") ?? "1");
      return { ok: false, status: 429, data: null, code: "rate_limited", retryAfter };
    }

    const data = (await response.json().catch(() => null)) as any;
    const code =
      typeof data?.category === "string"
        ? data.category
        : typeof data?.status === "string"
          ? data.status
          : typeof data?.error === "string"
            ? data.error
            : undefined;
    return { ok: response.ok, status: response.status, data, code };
  }

  function classify(status: number): string {
    if (status === 401) return "HUBSPOT_AUTH_REQUIRED";
    if (status === 403) return "HUBSPOT_FORBIDDEN";
    if (status === 429) return "HUBSPOT_RATE_LIMITED";
    return "HUBSPOT_PROVIDER_ERROR";
  }

  function readProp(properties: any, key: string): string | null {
    const value = properties?.[key];
    return typeof value === "string" && value.length > 0 ? value : null;
  }

  function parseDate(value: string | null): Date | null {
    if (!value) return null;
    const asNumber = Number(value);
    const date = Number.isFinite(asNumber) && value.trim() !== ""
      ? new Date(asNumber)
      : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function amountClass(value: string | null): HubSpotAmountClass {
    if (value === null || value.trim() === "") return "none";
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return "unknown";
    if (parsed === 0) return "none";
    if (parsed < 10_000) return "small";
    if (parsed < 50_000) return "medium";
    if (parsed < 250_000) return "large";
    return "enterprise";
  }

  function closeTiming(closeDate: Date | null, stage: string | null): HubSpotCloseTiming {
    if (!closeDate) return "unknown";
    const normalizedStage = (stage ?? "").toLowerCase();
    if (normalizedStage.includes("closed") || normalizedStage.includes("won") || normalizedStage.includes("lost")) {
      return "closed_or_unknown";
    }
    const now = Date.now();
    const days = Math.ceil((closeDate.getTime() - now) / 86_400_000);
    if (days < 0) return "overdue";
    if (days <= 30) return "next_30_days";
    if (days <= 90) return "next_90_days";
    return "future";
  }

  function engagementSignal(properties: any): HubSpotEngagementSignal {
    const candidates = [
      parseDate(readProp(properties, "hs_last_activity_date")),
      parseDate(readProp(properties, "notes_last_contacted")),
      parseDate(readProp(properties, "notes_last_updated")),
      parseDate(readProp(properties, "engagements_last_meeting_booked")),
    ].filter((value): value is Date => Boolean(value));

    if (candidates.length === 0) {
      const contacted = parseInteger(readProp(properties, "num_contacted_notes"));
      const notes = parseInteger(readProp(properties, "num_notes"));
      if ((contacted ?? 0) > 0 || (notes ?? 0) > 0) return "stale";
      return "none";
    }

    const mostRecent = candidates.reduce((latest, value) =>
      value.getTime() > latest.getTime() ? value : latest,
    );
    const days = (Date.now() - mostRecent.getTime()) / 86_400_000;
    return days <= 30 ? "recent" : "stale";
  }

  function parseInteger(value: string | null): number | null {
    if (value === null || value.trim() === "") return null;
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function associationIds(dealObject: any, key: "companies" | "contacts"): string[] {
    const results = dealObject?.associations?.[key]?.results;
    if (!Array.isArray(results)) return [];
    return results
      .map((entry: any) => (typeof entry?.id === "string" ? entry.id : ""))
      .filter((id: string) => id.length > 0);
  }

  function buildPermalink(dealObject: any, dealId: string): string | undefined {
    if (typeof dealObject?.url === "string" && dealObject.url) return dealObject.url;
    if (!hubId) return undefined;
    return `https://app.hubspot.com/contacts/${encodeURIComponent(hubId)}/record/0-3/${encodeURIComponent(dealId)}`;
  }

  function toDeal(dealObject: any): HubSpotDeal | null {
    const externalId = typeof dealObject?.id === "string" ? dealObject.id : "";
    if (!externalId) return null;
    const properties = dealObject?.properties ?? {};
    const updatedAt =
      parseDate(readProp(properties, "hs_lastmodifieddate")) ??
      parseDate(typeof dealObject?.updatedAt === "string" ? dealObject.updatedAt : null);
    const stage = readProp(properties, "dealstage");
    const pipeline = readProp(properties, "pipeline");
    const closeDate = parseDate(readProp(properties, "closedate"));
    const ownerId = readProp(properties, "hubspot_owner_id");
    const companyIds = associationIds(dealObject, "companies");
    const contactIds = associationIds(dealObject, "contacts");
    const salesActivityCount = parseInteger(readProp(properties, "num_notes"));
    const contactedCount = parseInteger(readProp(properties, "num_contacted_notes"));
    const recentEngagementSignal = engagementSignal(properties);
    const close = closeTiming(closeDate, stage);
    const stalled =
      recentEngagementSignal !== "recent" &&
      (close === "overdue" || close === "next_30_days") &&
      stage !== null;

    return {
      externalId,
      occurredAt: updatedAt,
      signal: {
        stage,
        pipeline,
        amountClass: amountClass(readProp(properties, "amount")),
        closeTiming: close,
        ownerAssigned: Boolean(ownerId),
        companyAssociationCount: companyIds.length,
        contactAssociationCount: contactIds.length,
        recentEngagementSignal,
        salesActivityCount,
        contactedCount,
        stalled,
        updatedAt,
      },
      participantHandles: [
        ...(ownerId ? [`owner:${ownerId}`] : []),
        ...companyIds.map((id) => `company:${id}`),
        ...contactIds.map((id) => `contact:${id}`),
      ],
      ...(buildPermalink(dealObject, externalId) ? { permalink: buildPermalink(dealObject, externalId) } : {}),
    };
  }

  async function getDeal(dealId: string): Promise<AppResult<HubSpotDeal | null>> {
    const params = new URLSearchParams({
      properties: DEAL_PROPERTIES.join(","),
      associations: "contacts,companies",
    });
    const res = await call("GET", `/crm/objects/2026-03/deals/${encodeURIComponent(dealId)}?${params.toString()}`);
    if (!res.ok) {
      return err({
        code: classify(res.status),
        message: `HubSpot deal retrieve failed (${res.code ?? `HTTP ${res.status}`})`,
        statusHint: res.status,
      });
    }
    return ok(toDeal(res.data));
  }

  return {
    async ping(): Promise<AppResult<string>> {
      const params = new URLSearchParams({
        limit: "1",
        properties: "hs_object_id",
      });
      const res = await call("GET", `/crm/objects/2026-03/deals?${params.toString()}`);
      if (!res.ok) {
        return err({
          code: classify(res.status),
          message: `HubSpot deals ping failed (${res.code ?? `HTTP ${res.status}`})`,
          statusHint: res.status,
        });
      }
      return ok("hubspot");
    },

    async listDeals({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: HubSpotDeal[]; nextCursor?: string }>> {
      const lowerBound = window?.sinceCursor
        ? new Date(window.sinceCursor)
        : window?.after
          ? window.after
          : undefined;
      const upperBound = window?.before;
      const isBackfillWindow = Boolean(upperBound && !lowerBound);
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const filters: Array<Record<string, string>> = [];
      if (lowerBound && !Number.isNaN(lowerBound.getTime())) {
        filters.push({
          propertyName: "hs_lastmodifieddate",
          operator: "GT",
          value: String(lowerBound.getTime()),
        });
      }
      if (upperBound && !Number.isNaN(upperBound.getTime())) {
        filters.push({
          propertyName: "hs_lastmodifieddate",
          operator: "LT",
          value: String(upperBound.getTime()),
        });
      }

      const items: HubSpotDeal[] = [];
      let pagingCursor: string | undefined;
      let backfillTieBoundaryMs: number | undefined;
      let stopBackfillTieDrain = false;
      let watermark: Date | undefined =
        !isBackfillWindow && lowerBound && !Number.isNaN(lowerBound.getTime())
          ? lowerBound
          : undefined;

      for (;;) {
        const remaining = cap ? Math.max(cap - items.length, 0) : PAGE_SIZE;
        if (cap && remaining <= 0 && !isBackfillWindow) break;
        const body: Record<string, unknown> = {
          limit: Math.min(
            PAGE_SIZE,
            isBackfillWindow && backfillTieBoundaryMs !== undefined
              ? PAGE_SIZE
              : remaining || PAGE_SIZE,
          ),
          properties: [...DEAL_PROPERTIES],
          sorts: [
            {
              propertyName: "hs_lastmodifieddate",
              direction: isBackfillWindow ? "DESCENDING" : "ASCENDING",
            },
          ],
        };
        if (pagingCursor) body["after"] = pagingCursor;
        if (filters.length > 0) body["filterGroups"] = [{ filters }];

        const res = await call("POST", "/crm/objects/2026-03/deals/search", body);
        if (!res.ok) {
          return err({
            code: classify(res.status),
            message: `HubSpot deals search failed (${res.code ?? `HTTP ${res.status}`})`,
            statusHint: res.status,
          });
        }

        const results: any[] = Array.isArray(res.data?.results) ? res.data.results : [];
        for (const row of results) {
          const dealId = typeof row?.id === "string" ? row.id : "";
          if (!dealId) continue;
          const fetched = await getDeal(dealId);
          if (!fetched.ok) return fetched;
          if (!fetched.data) continue;
          const updated = fetched.data.signal.updatedAt;
          const updatedMs = updated?.getTime();
          if (
            isBackfillWindow &&
            cap &&
            backfillTieBoundaryMs !== undefined &&
            (updatedMs === undefined || updatedMs < backfillTieBoundaryMs)
          ) {
            stopBackfillTieDrain = true;
            break;
          }
          items.push(fetched.data);
          if (!isBackfillWindow && updated && (!watermark || updated.getTime() > watermark.getTime())) {
            watermark = updated;
          }
          if (
            isBackfillWindow &&
            cap &&
            items.length === cap &&
            updatedMs !== undefined
          ) {
            backfillTieBoundaryMs = updatedMs;
          }
          if (!isBackfillWindow && cap && items.length >= cap) break;
        }

        if (stopBackfillTieDrain) break;
        if (!isBackfillWindow && cap && items.length >= cap) break;
        const next = typeof res.data?.paging?.next?.after === "string"
          ? res.data.paging.next.after
          : undefined;
        if (!next) break;
        pagingCursor = next;
      }

      const nextCursor = !isBackfillWindow && watermark ? watermark.toISOString() : undefined;
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}

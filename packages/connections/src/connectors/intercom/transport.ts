// Live Intercom REST client. The OAuth bearer token is injected by the server factory after it reads
// the per-workspace vault credential. This transport never reads the vault and never logs the token.
//
// It honors the read window by searching conversations updated after the cursor/date lower bound and
// before the optional upper bound, then fetching each conversation to get the complete source and
// conversation parts. The assembled raw text (subject + body + part bodies) and the participant ids are
// returned only to IntercomConnector.read(): under GOVERNED-RAW (database rules section 2) read() windows
// that raw onto the durable LakeRecord.rawChunks substrate and hashes the ids into an opaque
// participantsHash. Raw provider text reaches no other LakeRecord field.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type {
  IntercomClient,
  IntercomConversation,
} from "../intercom-connector.js";

const INTERCOM_API_BASE = "https://api.intercom.io";
export const DEFAULT_INTERCOM_VERSION = "2.15";
const PAGE_SIZE = 150;

type Fetcher = typeof fetch;
type JsonObject = Record<string, unknown>;

interface IntercomCallResult {
  ok: boolean;
  status: number;
  data: unknown;
  code?: string;
}

export interface IntercomTransportOptions {
  intercomVersion?: string;
}

type IntercomCursor = {
  lowerBound?: string;
  pageCursor?: string;
  watermark?: string;
};

function toUnixSeconds(value: Date): number {
  return Math.floor(value.getTime() / 1000);
}

function parseDateCursor(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 0) {
    return new Date(asNumber * 1000);
  }
  const asDate = new Date(value);
  return Number.isNaN(asDate.getTime()) ? undefined : asDate;
}

function parseCursor(value: string | undefined): {
  lowerBound?: Date;
  pageCursor?: string;
  watermark?: Date;
} {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as IntercomCursor;
    const lowerBound = parseDateCursor(parsed.lowerBound);
    const watermark = parseDateCursor(parsed.watermark);
    return {
      ...(lowerBound ? { lowerBound } : {}),
      ...(typeof parsed.pageCursor === "string" && parsed.pageCursor
        ? { pageCursor: parsed.pageCursor }
        : {}),
      ...(watermark ? { watermark } : {}),
    };
  } catch {
    const legacy = parseDateCursor(value);
    return legacy ? { lowerBound: legacy, watermark: legacy } : {};
  }
}

function serializeCursor(args: {
  lowerBound?: Date;
  pageCursor?: string;
  watermark?: Date;
}): string | undefined {
  if (args.pageCursor) {
    return JSON.stringify({
      ...(args.lowerBound ? { lowerBound: args.lowerBound.toISOString() } : {}),
      pageCursor: args.pageCursor,
      ...(args.watermark ? { watermark: args.watermark.toISOString() } : {}),
    });
  }
  return args.watermark?.toISOString();
}

function unixToDate(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return new Date(value * 1000);
}

function addIfString(values: Set<string>, value: unknown): void {
  if (typeof value === "string" && value.length > 0) values.add(value);
}

function textFrom(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function statusFrom(value: unknown): IntercomConversation["status"] {
  return value === "open" || value === "closed" || value === "snoozed" ? value : "unknown";
}

function priorityFrom(value: unknown): IntercomConversation["priority"] | undefined {
  return value === "priority" || value === "not_priority" ? value : undefined;
}

// slaStatus / aiResolutionState / salesOutcome flow VERBATIM into the synthesized durable `derived`
// field. Like status/priority they must be whitelisted to a known provider vocabulary so a future
// provider change (a renamed/new enum, or an unexpected free-text value) can never push arbitrary text
// into derived. Any value outside the set is dropped (returns undefined), mirroring statusFrom/
// priorityFrom. This is bounding, not parsing: it does not affect rawChunks (the raw substrate is
// unchanged), only what non-rawChunks derived text the synthesizer may emit. Sets per Intercom REST
// (conversation `sla_applied.sla_status`, `ai_agent.resolution_state`, `sales_agent.outcome`).
const SLA_STATUS_VALUES = new Set(["hit", "missed", "cancelled", "active"]);
const AI_RESOLUTION_STATE_VALUES = new Set([
  "assumed_resolution",
  "confirmed_resolution",
  "routed_to_team",
  "abandoned",
]);
const SALES_OUTCOME_VALUES = new Set([
  "qualified",
  "disqualified",
  "escalated_to_support",
  "routed_to_team",
  "no_response",
]);

function slaStatusFrom(value: unknown): string | undefined {
  return typeof value === "string" && SLA_STATUS_VALUES.has(value) ? value : undefined;
}

function aiResolutionStateFrom(value: unknown): string | undefined {
  return typeof value === "string" && AI_RESOLUTION_STATE_VALUES.has(value) ? value : undefined;
}

function salesOutcomeFrom(value: unknown): string | undefined {
  return typeof value === "string" && SALES_OUTCOME_VALUES.has(value) ? value : undefined;
}

function authHeaders(token: string, version: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/json",
    "content-type": "application/json",
    "intercom-version": version,
  };
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function firstErrorCode(data: unknown): string | undefined {
  const root = asObject(data);
  const errors = asArray(root["errors"]);
  if (errors.length > 0) {
    const first = asObject(errors[0]);
    const code = first["code"];
    return typeof code === "string" ? code : undefined;
  }
  const code = root["code"];
  return typeof code === "string" ? code : undefined;
}

export function createIntercomTransport(args: {
  token: string;
  fetcher?: Fetcher;
  options?: IntercomTransportOptions;
}): IntercomClient {
  const apiBase = process.env["INTERCOM_API_URL"] ?? INTERCOM_API_BASE;
  const fetcher = args.fetcher ?? fetch;
  const intercomVersion = args.options?.intercomVersion ?? DEFAULT_INTERCOM_VERSION;

  async function call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<IntercomCallResult> {
    const response = await fetcher(`${apiBase}${path}`, {
      method,
      headers: authHeaders(args.token, intercomVersion),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data: unknown = await response.json().catch(() => null);
    return {
      ok: response.ok,
      status: response.status,
      data,
      code: firstErrorCode(data),
    };
  }

  function classify(status: number, code: string | undefined): string {
    if (status === 401) return "INTERCOM_UNAUTHORIZED";
    if (status === 403) {
      return code === "missing_scope" ? "INTERCOM_MISSING_SCOPE" : "INTERCOM_FORBIDDEN";
    }
    if (status === 429) return "INTERCOM_RATE_LIMITED";
    return "INTERCOM_PROVIDER_ERROR";
  }

  function buildSearchBody(
    lowerBound: Date | undefined,
    upperBound: Date | undefined,
    cursor: string | undefined,
    perPage: number,
  ): Record<string, unknown> {
    const filters: Array<Record<string, unknown>> = [];
    if (lowerBound) {
      filters.push({
        field: "updated_at",
        operator: ">",
        value: toUnixSeconds(lowerBound),
      });
    }
    if (upperBound) {
      filters.push({
        field: "updated_at",
        operator: "<",
        value: toUnixSeconds(upperBound),
      });
    }
    const query =
      filters.length === 0
        ? { field: "updated_at", operator: ">", value: 0 }
        : filters.length === 1
          ? filters[0]!
          : { operator: "AND", value: filters };
    return {
      query,
      sort: { field: "updated_at", order: "ascending" },
      pagination: {
        per_page: perPage,
        ...(cursor ? { starting_after: cursor } : {}),
      },
    };
  }

  async function retrieveConversation(id: string): Promise<AppResult<IntercomConversation>> {
    const params = new URLSearchParams({
      display_as: "plaintext",
      include_email_history: "false",
    });
    const res = await call("GET", `/conversations/${encodeURIComponent(id)}?${params.toString()}`);
    if (!res.ok) {
      return err({
        code: classify(res.status, res.code),
        message: `Intercom retrieve conversation failed (${res.code ?? `HTTP ${res.status}`})`,
        statusHint: res.status,
      });
    }
    return ok(toConversation(res.data, id));
  }

  function toConversation(raw: unknown, fallbackId: string): IntercomConversation {
    const root = asObject(raw);
    const id = typeof root["id"] === "string" && root["id"] ? root["id"] : fallbackId;
    const rawTextParts: string[] = [];
    const participants = new Set<string>();

    const source = asObject(root["source"]);
    const sourceText = [textFrom(source["subject"]), textFrom(source["body"])]
      .filter(Boolean)
      .join("\n");
    if (sourceText) rawTextParts.push(sourceText);
    const sourceAuthor = asObject(source["author"]);
    addIfString(participants, sourceAuthor["id"]);

    const contacts = asArray(asObject(root["contacts"])["contacts"]);
    for (const contactValue of contacts) {
      const contact = asObject(contactValue);
      addIfString(participants, contact["id"]);
    }

    const teammatesRoot = asObject(root["teammates"]);
    const admins = asArray(teammatesRoot["admins"]);
    const teammates = admins.length > 0 ? admins : asArray(teammatesRoot["teammates"]);
    for (const teammateValue of teammates) {
      const teammate = asObject(teammateValue);
      addIfString(participants, teammate["id"]);
    }

    const parts = asArray(asObject(root["conversation_parts"])["conversation_parts"]);
    for (const partValue of parts) {
      const part = asObject(partValue);
      const body = textFrom(part["body"]);
      if (body) rawTextParts.push(body);
      const author = asObject(part["author"]);
      addIfString(participants, author["id"]);
    }

    const updatedAt = unixToDate(root["updated_at"]);
    const createdAt = unixToDate(root["created_at"]);
    const slaStatus = slaStatusFrom(asObject(root["sla_applied"])["sla_status"]);
    const aiResolutionState = aiResolutionStateFrom(asObject(root["ai_agent"])["resolution_state"]);
    const salesOutcome = salesOutcomeFrom(asObject(root["sales_agent"])["outcome"]);

    return {
      externalId: id,
      occurredAt: updatedAt ?? createdAt,
      rawText: rawTextParts.join("\n"),
      participantHandles: Array.from(participants),
      status: statusFrom(root["state"]),
      ...(priorityFrom(root["priority"]) ? { priority: priorityFrom(root["priority"]) } : {}),
      ...(slaStatus ? { slaStatus } : {}),
      ...(aiResolutionState ? { aiResolutionState } : {}),
      ...(salesOutcome ? { salesOutcome } : {}),
    };
  }

  return {
    async identify(): Promise<AppResult<string>> {
      const res = await call("GET", "/me");
      if (!res.ok) {
        return err({
          code: classify(res.status, res.code),
          message: `Intercom /me failed (${res.code ?? `HTTP ${res.status}`})`,
          statusHint: res.status,
        });
      }
      const app = asObject(asObject(res.data)["app"]);
      const appId = typeof app["id_code"] === "string" ? app["id_code"] : "";
      return ok(appId || "intercom");
    },

    async listConversations({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: IntercomConversation[]; nextCursor?: string }>> {
      const parsedCursor = parseCursor(window?.sinceCursor);
      const lowerBound = parsedCursor.lowerBound ?? window?.after;
      const upperBound = window?.before;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;
      const perPage = cap ? Math.min(PAGE_SIZE, cap) : PAGE_SIZE;
      const items: IntercomConversation[] = [];
      let pageCursor = parsedCursor.pageCursor;
      let watermark = parsedCursor.watermark ?? lowerBound;

      for (;;) {
        const res = await call(
          "POST",
          "/conversations/search",
          buildSearchBody(lowerBound, upperBound, pageCursor, perPage),
        );
        if (!res.ok) {
          return err({
            code: classify(res.status, res.code),
            message: `Intercom conversations search failed (${res.code ?? `HTTP ${res.status}`})`,
            statusHint: res.status,
          });
        }

        const body = asObject(res.data);
        const conversations = asArray(body["conversations"]);
        const nextObject = asObject(asObject(body["pages"])["next"]);
        const next =
          typeof nextObject["starting_after"] === "string"
            ? nextObject["starting_after"]
            : undefined;

        for (const summaryValue of conversations) {
          const summary = asObject(summaryValue);
          const id = typeof summary["id"] === "string" ? summary["id"] : "";
          if (!id) continue;
          const full = await retrieveConversation(id);
          if (!full.ok) return full;
          items.push(full.data);
          if (
            full.data.occurredAt &&
            (!watermark || full.data.occurredAt.getTime() > watermark.getTime())
          ) {
            watermark = full.data.occurredAt;
          }
          if (cap && items.length >= cap) {
            const nextCursor = serializeCursor({
              ...(lowerBound ? { lowerBound } : {}),
              ...(next ? { pageCursor: next } : {}),
              ...(watermark ? { watermark } : {}),
            });
            return ok({
              items,
              ...(nextCursor ? { nextCursor } : {}),
            });
          }
        }

        if (!next) break;
        pageCursor = next;
      }

      const nextCursor = serializeCursor({
        ...(watermark ? { watermark } : {}),
      });
      return ok({
        items,
        ...(nextCursor ? { nextCursor } : {}),
      });
    },
  };
}

// Live AttioClient over Attio's REST API. The OAuth access token is injected by the live factory,
// which reads it from the vault. This transport never reads the vault and never logs the token.
//
// GOVERNED-RAW (database rules section 2): the transport returns the record's human-readable rawText
// (assembled by collectRawText, pure ids / slugs / timestamps excluded) plus safe counts and opaque
// ids. It never writes durable data and never decides storage; the connector windows rawText onto the
// durable LakeRecord.rawChunks substrate and synthesizes the derived line.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type {
  AttioClient,
  AttioCrmRecord,
  AttioTokenIntrospection,
} from "../attio-connector.js";

const ATTIO_API_BASE = "https://api.attio.com";
const ATTIO_APP_BASE = "https://app.attio.com";
const DEFAULT_PAGE_LIMIT = 100;
const DEFAULT_OBJECTS = ["deals", "companies", "people"] as const;

type Fetcher = typeof fetch;

export interface AttioTransportOptions {
  objects?: readonly string[];
  pageLimit?: number;
}

function authHeaders(accessToken: string): Record<string, string> {
  return {
    authorization: `Bearer ${accessToken}`,
    accept: "application/json",
    "content-type": "application/json",
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

// A UUID-shaped token: an Attio record/object/attribute/actor/status id, never human-readable content.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A bare ISO-8601 date / timestamp token (date-only "2026-06-02" or full "2026-06-02T17:12:00.000Z",
// optional offset). Attio date/timestamp attribute VALUES land under the generic `value` key (so they
// cannot be excluded by key name alone), and a standalone timestamp is machine metadata, not human
// content, so it is skipped from the durable raw substrate (matches "skip pure ids / slugs / timestamps"
// in collectRawText's contract). Anchored, so a note BODY that merely mentions a date is unaffected: only
// a string that is ENTIRELY an ISO token is dropped.
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

// Keys whose VALUES are pure identifiers / system slugs, never free text the recall layer should index.
// These name an entity rather than carry its content, so they are skipped from the durable raw substrate.
// Includes the actor/reference TYPE slugs ("workspace-member", "people", "record-reference") that every
// Attio value entry echoes under created_by_actor.type / target_object / referenced_actor_type: pure
// system slugs, not the record's content.
const ID_ONLY_KEYS = new Set<string>([
  "id",
  "record_id",
  "object_id",
  "attribute_id",
  "status_id",
  "list_id",
  "entry_id",
  "target_record_id",
  "referenced_record_id",
  "referenced_actor_id",
  "target_object_id",
  "target_object",
  "referenced_actor_type",
  "workspace_id",
  "type",
  "actor_type",
  "attribute_type",
  "active_from",
  "active_until",
  "created_at",
  "web_url",
]);

// GOVERNED-RAW (database rules section 2): assemble the HUMAN-READABLE free text out of an Attio record's
// `values` tree, so it can be token-windowed onto LakeRecord.rawChunks. We walk the value tree and keep
// genuine text content (names, notes, email addresses, titles, statuses) while skipping pure id / slug /
// timestamp fields (ID_ONLY_KEYS) and UUID-shaped strings: ids name an entity, they are not its content,
// and indexing them only adds noise to lexical recall. Exact emails / invoice numbers / SKUs are KEPT
// (no email stripping; the windower cleans the text downstream). De-duplicates repeated values (Attio
// echoes the same value across attribute history) so the substrate stays compact.
function collectRawText(values: unknown): string {
  const seen = new Set<string>();
  const parts: string[] = [];

  const consider = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    if (UUID_RE.test(trimmed)) return;
    if (ISO_DATE_RE.test(trimmed)) return;
    if (seen.has(trimmed)) return;
    seen.add(trimmed);
    parts.push(trimmed);
  };

  const visit = (node: unknown, keyOfNode?: string): void => {
    if (typeof node === "string") {
      if (keyOfNode && ID_ONLY_KEYS.has(keyOfNode)) return;
      consider(node);
      return;
    }
    if (typeof node === "number" || typeof node === "boolean") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, keyOfNode);
      return;
    }
    const rec = asRecord(node);
    for (const [childKey, childValue] of Object.entries(rec)) {
      if (ID_ONLY_KEYS.has(childKey)) continue;
      visit(childValue, childKey);
    }
  };

  visit(values);
  return parts.join("\n\n");
}

function classify(status: number, code: string | undefined): string {
  if (status === 401 || code === "unauthorized") return "ATTIO_UNAUTHORIZED";
  if (status === 403 || code === "forbidden" || code === "missing_scope") {
    return "ATTIO_UNAUTHORIZED";
  }
  if (status === 429 || code === "rate_limit_exceeded") return "ATTIO_RATE_LIMITED";
  return "ATTIO_PROVIDER_ERROR";
}

function collectValueFacts(
  value: unknown,
  handles: Set<string>,
): {
  statusValueCount: number;
  relationshipValueCount: number;
  timestampValueCount: number;
  newest: Date | null;
} {
  let statusValueCount = 0;
  let relationshipValueCount = 0;
  let timestampValueCount = 0;
  let newest: Date | null = null;

  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const rec = asRecord(node);
    if (Object.keys(rec).length === 0) return;

    const activeFrom = parseDate(rec["active_from"]);
    newest = maxDate(newest, activeFrom);
    const rawValueDate = parseDate(rec["value"]);
    if (rawValueDate) {
      timestampValueCount += 1;
      newest = maxDate(newest, rawValueDate);
    }

    const actor = asRecord(rec["created_by_actor"]);
    const actorId = stringValue(actor["id"]);
    if (actorId) handles.add(actorId);

    const attributeType = stringValue(rec["attribute_type"]);
    if (attributeType === "status") statusValueCount += 1;
    if (attributeType === "record-reference") relationshipValueCount += 1;
    if (attributeType === "timestamp") timestampValueCount += 1;

    const targetRecordId = stringValue(rec["target_record_id"]);
    if (targetRecordId) handles.add(targetRecordId);
    const referencedRecordId = stringValue(rec["referenced_record_id"]);
    if (referencedRecordId) handles.add(referencedRecordId);
    const referencedActorId = stringValue(rec["referenced_actor_id"]);
    if (referencedActorId) handles.add(referencedActorId);

    for (const child of Object.values(rec)) {
      if (child && typeof child === "object") visit(child);
    }
  };

  visit(value);
  return { statusValueCount, relationshipValueCount, timestampValueCount, newest };
}

function recordExternalId(objectSlug: string, recordId: string): string {
  return `${objectSlug}:${recordId}`;
}

export function createAttioTransport(args: {
  accessToken: string;
  fetcher?: Fetcher;
  options?: AttioTransportOptions;
}): AttioClient {
  const apiBase = process.env["ATTIO_API_URL"] ?? ATTIO_API_BASE;
  const appBase = process.env["ATTIO_APP_URL"] ?? ATTIO_APP_BASE;
  const fetcher = args.fetcher ?? fetch;
  const objects =
    args.options?.objects && args.options.objects.length > 0
      ? [...args.options.objects]
      : [...DEFAULT_OBJECTS];
  const pageLimit =
    args.options?.pageLimit && args.options.pageLimit > 0
      ? Math.min(args.options.pageLimit, 500)
      : DEFAULT_PAGE_LIMIT;

  async function call(
    method: "GET" | "POST",
    url: string,
    body?: unknown,
  ): Promise<{ ok: boolean; status: number; data: unknown; code?: string }> {
    const response = await fetcher(url, {
      method,
      headers: authHeaders(args.accessToken),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data: unknown = await response.json().catch(() => null);
    const dataRecord = asRecord(data);
    return {
      ok: response.ok,
      status: response.status,
      data,
      code: stringValue(dataRecord["code"]),
    };
  }

  async function listRecordEntries(
    objectSlug: string,
    recordId: string,
  ): Promise<AppResult<{ count: number; newest: Date | null; handles: string[] }>> {
    let offset = 0;
    let count = 0;
    let newest: Date | null = null;
    const handles = new Set<string>();

    for (;;) {
      const params = new URLSearchParams({
        limit: "100",
        offset: String(offset),
      });
      const res = await call(
        "GET",
        `${apiBase}/v2/objects/${encodeURIComponent(objectSlug)}/records/${encodeURIComponent(recordId)}/entries?${params.toString()}`,
      );
      if (!res.ok) {
        if (res.status === 404) return ok({ count, newest, handles: Array.from(handles) });
        return err({
          code: classify(res.status, res.code),
          message: `Attio list record entries failed (${res.code ?? `HTTP ${res.status}`})`,
          statusHint: res.status,
        });
      }

      const data = asRecord(res.data);
      const entries = asArray(data["data"]);
      for (const entry of entries) {
        const rec = asRecord(entry);
        count += 1;
        newest = maxDate(newest, parseDate(rec["created_at"]));
        const entryId = stringValue(rec["entry_id"]);
        if (entryId) handles.add(entryId);
        const listId = stringValue(rec["list_id"]);
        if (listId) handles.add(listId);
      }

      if (entries.length < 100) break;
      offset += 100;
    }

    return ok({ count, newest, handles: Array.from(handles) });
  }

  function materializeRecord(args: {
    objectSlug: string;
    record: unknown;
    entryCount: number;
    entryNewest: Date | null;
    entryHandles: string[];
  }): AttioCrmRecord | null {
    const record = asRecord(args.record);
    const id = asRecord(record["id"]);
    const recordId = stringValue(id["record_id"]);
    if (!recordId) return null;

    const objectId = stringValue(id["object_id"]);
    const handles = new Set<string>(args.entryHandles);
    handles.add(recordId);
    if (objectId) handles.add(objectId);

    const values = asRecord(record["values"]);
    const facts = collectValueFacts(values, handles);
    const createdAt = parseDate(record["created_at"]);
    const occurredAt = maxDate(maxDate(createdAt, facts.newest), args.entryNewest);
    const permalink = stringValue(record["web_url"]) ?? "";

    return {
      externalId: recordExternalId(args.objectSlug, recordId),
      objectSlug: args.objectSlug,
      ...(objectId ? { objectId } : {}),
      recordId,
      occurredAt,
      // GOVERNED-RAW: the human-readable free text of the record values (names, notes, emails, titles,
      // statuses), skipping pure ids / slugs / timestamps. The connector windows this onto rawChunks.
      rawText: collectRawText(values),
      participantHandles: Array.from(handles),
      permalink,
      statusValueCount: facts.statusValueCount,
      relationshipValueCount: facts.relationshipValueCount,
      listEntryCount: args.entryCount,
      timestampValueCount: facts.timestampValueCount,
    };
  }

  return {
    async introspect(): Promise<AppResult<AttioTokenIntrospection>> {
      const res = await call("POST", `${appBase}/oauth/introspect`);
      if (!res.ok) {
        return err({
          code: classify(res.status, res.code),
          message: `Attio token introspection failed (${res.code ?? `HTTP ${res.status}`})`,
          statusHint: res.status,
        });
      }
      const data = asRecord(res.data);
      if (data["active"] !== true) {
        return err({
          code: "ATTIO_INACTIVE_TOKEN",
          message: "Attio token introspection returned inactive.",
          statusHint: 401,
        });
      }
      const workspaceId = stringValue(data["workspace_id"]) ?? "attio-workspace";
      const scope = stringValue(data["scope"]) ?? "";
      const scopes = scope.split(/\s+/).filter(Boolean);
      return ok({ workspaceId, scopes });
    },

    async listCrmRecords({
      window,
    }: {
      workspaceId: string;
      providerAccountId: string;
      window?: ReadWindow;
    }): Promise<AppResult<{ items: AttioCrmRecord[]; nextCursor?: string }>> {
      const lowerBound = window?.sinceCursor
        ? parseDate(window.sinceCursor) ?? undefined
        : window?.after;
      const upperBound = window?.before;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const items: AttioCrmRecord[] = [];
      let watermark: Date | null = lowerBound ?? null;

      for (const objectSlug of objects) {
        let offset = 0;
        for (;;) {
          const remaining = cap ? Math.max(cap - items.length, 0) : pageLimit;
          if (remaining === 0) break;
          const limit = Math.min(pageLimit, remaining);
          const res = await call(
            "POST",
            `${apiBase}/v2/objects/${encodeURIComponent(objectSlug)}/records/query`,
            { limit, offset },
          );
          if (!res.ok) {
            if (res.status === 404) break;
            return err({
              code: classify(res.status, res.code),
              message: `Attio list records failed (${res.code ?? `HTTP ${res.status}`})`,
              statusHint: res.status,
            });
          }

          const data = asRecord(res.data);
          const rows = asArray(data["data"]);
          for (const row of rows) {
            const id = asRecord(asRecord(row)["id"]);
            const recordId = stringValue(id["record_id"]);
            if (!recordId) continue;
            const entries = await listRecordEntries(objectSlug, recordId);
            if (!entries.ok) return entries;

            const materialized = materializeRecord({
              objectSlug,
              record: row,
              entryCount: entries.data.count,
              entryNewest: entries.data.newest,
              entryHandles: entries.data.handles,
            });
            if (!materialized) continue;

            const occurredAt = materialized.occurredAt;
            if (occurredAt && lowerBound && occurredAt.getTime() <= lowerBound.getTime()) continue;
            if (occurredAt && upperBound && occurredAt.getTime() > upperBound.getTime()) continue;

            items.push(materialized);
            watermark = maxDate(watermark, occurredAt);
            if (cap && items.length >= cap) break;
          }

          if (cap && items.length >= cap) break;
          if (rows.length < limit) break;
          offset += limit;
        }
        if (cap && items.length >= cap) break;
      }

      return ok({ items, nextCursor: watermark ? watermark.toISOString() : undefined });
    },
  };
}

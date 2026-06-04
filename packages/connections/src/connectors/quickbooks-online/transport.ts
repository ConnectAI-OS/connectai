import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type {
  QuickBooksOnlineClient,
  QuickBooksOnlineTransaction,
  QuickBooksOnlineTransactionType,
} from "../quickbooks-online-connector.js";

const QUICKBOOKS_ONLINE_API_BASE = "https://quickbooks.api.intuit.com";
const QUERY_PAGE_SIZE = 1000;
const TRANSACTION_ENTITIES = [
  "Invoice",
  "Bill",
  "Payment",
  "BillPayment",
  "Purchase",
  "SalesReceipt",
  "RefundReceipt",
  "CreditMemo",
] as const;

type TransactionEntity = (typeof TRANSACTION_ENTITIES)[number];
type Fetcher = typeof fetch;
type JsonObject = Record<string, unknown>;

export interface QuickBooksOnlineTransportOptions {
  pageSize?: number;
}

export function createQuickBooksOnlineTransport(args: {
  accessToken: string;
  realmId: string;
  fetcher?: Fetcher;
  options?: QuickBooksOnlineTransportOptions;
}): QuickBooksOnlineClient {
  const apiBase = process.env["QUICKBOOKS_ONLINE_API_URL"] ?? QUICKBOOKS_ONLINE_API_BASE;
  const fetcher = args.fetcher ?? fetch;
  const pageSize =
    args.options?.pageSize && args.options.pageSize > 0
      ? Math.min(args.options.pageSize, QUERY_PAGE_SIZE)
      : QUERY_PAGE_SIZE;

  async function call(path: string): Promise<{
    ok: boolean;
    status: number;
    data: unknown;
    text: string;
  }> {
    const response = await fetcher(`${apiBase}${path}`, {
      headers: {
        authorization: `Bearer ${args.accessToken}`,
        accept: "application/json",
      },
    });
    const text = await response.text().catch(() => "");
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { ok: response.ok, status: response.status, data, text };
  }

  function classify(status: number): string {
    if (status === 401) return "QUICKBOOKS_ONLINE_UNAUTHORIZED";
    if (status === 403) return "QUICKBOOKS_ONLINE_FORBIDDEN";
    if (status === 429) return "QUICKBOOKS_ONLINE_RATE_LIMITED";
    return "QUICKBOOKS_ONLINE_PROVIDER_ERROR";
  }

  function companyPath(path: string): string {
    return `/v3/company/${encodeURIComponent(args.realmId)}${path}`;
  }

  async function readByQuery(window: ReadWindow | undefined): Promise<
    AppResult<{ items: QuickBooksOnlineTransaction[]; nextCursor?: string }>
  > {
    const items: QuickBooksOnlineTransaction[] = [];
    let newest: Date | undefined = cursorDate(window?.sinceCursor) ?? window?.after;
    const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

    for (const entity of TRANSACTION_ENTITIES) {
      let startPosition = 1;
      for (;;) {
        const query = buildQuery(entity, window, startPosition, pageSize);
        const params = new URLSearchParams({ query });
        const res = await call(companyPath(`/query?${params.toString()}`));
        if (!res.ok) {
          return err({
            code: classify(res.status),
            message: `QuickBooks Online query failed for ${entity} (HTTP ${res.status})`,
            statusHint: res.status,
          });
        }
        const data = asObject(res.data);
        const response = asObject(data?.["QueryResponse"]);
        const rows = arrayField(response, entity);
        for (const row of rows) {
          const parsed = parseTransaction(entity, row);
          if (!parsed) continue;
          items.push(parsed);
          const updated = parsed.updatedAt ?? parsed.occurredAt;
          if (updated && (!newest || updated.getTime() > newest.getTime())) newest = updated;
          if (cap && items.length >= cap) {
            return ok({ items, ...(newest ? { nextCursor: newest.toISOString() } : {}) });
          }
        }
        const maxResults =
          typeof response?.["maxResults"] === "number"
            ? response["maxResults"]
            : rows.length;
        const totalCount =
          typeof response?.["totalCount"] === "number"
            ? response["totalCount"]
            : undefined;
        if (rows.length === 0 || maxResults < pageSize) break;
        if (totalCount !== undefined && startPosition + rows.length > totalCount) break;
        startPosition += rows.length;
      }
    }

    return ok({ items, ...(newest ? { nextCursor: newest.toISOString() } : {}) });
  }

  async function readByCdc(sinceCursor: string): Promise<
    AppResult<{ items: QuickBooksOnlineTransaction[]; nextCursor?: string; cursorReset?: boolean }>
  > {
    const since = cursorDate(sinceCursor);
    if (!since || Date.now() - since.getTime() > 30 * 24 * 60 * 60 * 1000) {
      const fallback = await readByQuery({ after: since ?? undefined });
      if (!fallback.ok) return fallback;
      return ok({ ...fallback.data, cursorReset: true });
    }

    const params = new URLSearchParams({
      entities: TRANSACTION_ENTITIES.join(","),
      changedSince: sinceCursor,
    });
    const res = await call(companyPath(`/cdc?${params.toString()}`));
    if (!res.ok) {
      return err({
        code: classify(res.status),
        message: `QuickBooks Online CDC failed (HTTP ${res.status})`,
        statusHint: res.status,
      });
    }

    const items: QuickBooksOnlineTransaction[] = [];
    for (const row of cdcRows(res.data)) {
      const parsed = parseTransaction(row.entity, row.value);
      if (parsed) items.push(parsed);
    }
    const serverTime =
      typeof asObject(res.data)?.["time"] === "string" && asObject(res.data)?.["time"]
        ? new Date(asObject(res.data)!["time"] as string).toISOString()
        : new Date().toISOString();
    return ok({ items, nextCursor: serverTime });
  }

  return {
    async listTransactions({ window }: { window?: ReadWindow }) {
      if (window?.sinceCursor && !window.after && !window.before) {
        return readByCdc(window.sinceCursor);
      }
      return readByQuery(window);
    },

    async ping(): Promise<AppResult<string>> {
      const res = await call(
        companyPath(`/companyinfo/${encodeURIComponent(args.realmId)}`),
      );
      if (!res.ok) {
        return err({
          code: classify(res.status),
          message: `QuickBooks Online companyinfo failed (HTTP ${res.status})`,
          statusHint: res.status,
        });
      }
      return ok(args.realmId);
    },
  };
}

function buildQuery(
  entity: TransactionEntity,
  window: ReadWindow | undefined,
  startPosition: number,
  pageSize: number,
): string {
  const filters: string[] = [];
  const lower = cursorDate(window?.sinceCursor) ?? window?.after;
  const upper = window?.before;
  if (lower) filters.push(`MetaData.LastUpdatedTime >= '${lower.toISOString()}'`);
  if (upper) filters.push(`MetaData.LastUpdatedTime <= '${upper.toISOString()}'`);
  const where = filters.length ? ` WHERE ${filters.join(" AND ")}` : "";
  return `SELECT * FROM ${entity}${where} ORDERBY MetaData.LastUpdatedTime STARTPOSITION ${startPosition} MAXRESULTS ${pageSize}`;
}

function* cdcRows(data: unknown): Generator<{ entity: TransactionEntity; value: unknown }> {
  const root = asObject(data);
  const responses = arrayField(root, "CDCResponse");
  for (const response of responses) {
    const queryResponses = arrayField(asObject(response), "QueryResponse");
    for (const queryResponse of queryResponses) {
      const queryObject = asObject(queryResponse);
      for (const entity of TRANSACTION_ENTITIES) {
        const rows = arrayField(queryObject, entity);
        for (const value of rows) yield { entity, value };
      }
    }
  }
}

function parseTransaction(
  entity: TransactionEntity,
  raw: unknown,
): QuickBooksOnlineTransaction | null {
  const object = asObject(raw);
  const id = typeof object?.["Id"] === "string" ? object["Id"] : "";
  if (!id) return null;
  const metaData = asObject(object?.["MetaData"]);
  const status = object?.["status"] === "Deleted" ? "DELETED" : inferStatus(entity, object);
  const totalAmount = numberField(object?.["TotalAmt"] ?? object?.["Amount"]);
  const balance = numberField(object?.["Balance"]);
  const currency = refValue(object?.["CurrencyRef"]);
  const occurredAt =
    dateField(object?.["TxnDate"]) ?? dateField(metaData?.["CreateTime"]);
  const updatedAt = dateField(metaData?.["LastUpdatedTime"]);
  return {
    externalId: `${entity}:${id}`,
    transactionType: entity as QuickBooksOnlineTransactionType,
    status,
    ...(totalAmount !== undefined ? { amount: totalAmount } : {}),
    ...(balance !== undefined ? { balance } : {}),
    ...(currency ? { currency } : {}),
    occurredAt,
    ...(updatedAt ? { updatedAt } : {}),
    participantHandles: participantRefs(object),
    rawText: collectRawText(object).join("\n"),
  };
}

function inferStatus(entity: TransactionEntity, raw: JsonObject | null): string {
  const explicit =
    stringField(raw?.["TxnStatus"]) ??
    stringField(raw?.["PrintStatus"]) ??
    stringField(raw?.["EmailStatus"]);
  if (explicit) return sanitizeStatus(explicit);
  const balance = numberField(raw?.["Balance"]);
  if ((entity === "Invoice" || entity === "Bill") && balance !== undefined) {
    return balance > 0 ? "OPEN" : "PAID";
  }
  return "POSTED";
}

function sanitizeStatus(value: string): string {
  return value.replace(/[^A-Za-z0-9_ -]/g, "").trim().toUpperCase().replace(/\s+/g, "_");
}

function participantRefs(raw: JsonObject | null): string[] {
  const refs = [
    refValue(raw?.["CustomerRef"]),
    refValue(raw?.["VendorRef"]),
    refValue(raw?.["EntityRef"]),
  ].filter((value): value is string => Boolean(value));
  return Array.from(new Set(refs));
}

// GOVERNED-RAW (database rules section 2, allowed durable: chunked raw provider content):
// gather the human-readable text fields a QuickBooks transaction carries (memo / private note /
// customer memo, line-item descriptions, customer / vendor / payment-method names, billing /
// shipping address lines, the document number). These become the durable rawChunks substrate.
// Pure numeric amounts, balances, account ledger codes, and provider ids are intentionally NOT
// collected here (database rules section 2: window the human-readable text, skip ledger numbers).
function collectRawText(raw: JsonObject | null): string[] {
  const out: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === "string" && value.trim()) out.push(value.trim());
  };
  collect(raw?.["DocNumber"]);
  collect(raw?.["PrivateNote"]);
  collect(asObject(raw?.["CustomerMemo"])?.["value"]);
  for (const ref of [
    raw?.["CustomerRef"],
    raw?.["VendorRef"],
    raw?.["EntityRef"],
    raw?.["PaymentMethodRef"],
  ]) {
    collect(asObject(ref)?.["name"]);
  }
  for (const address of [raw?.["BillAddr"], raw?.["ShipAddr"], raw?.["VendorAddr"]]) {
    const addressObject = asObject(address);
    collect(addressObject?.["Line1"]);
    collect(addressObject?.["Line2"]);
    collect(addressObject?.["Line3"]);
    collect(addressObject?.["City"]);
    collect(addressObject?.["PostalCode"]);
  }
  const lines = arrayField(raw, "Line");
  for (const line of lines) {
    const lineObject = asObject(line);
    const salesItem = asObject(lineObject?.["SalesItemLineDetail"]);
    const expenseLine = asObject(lineObject?.["AccountBasedExpenseLineDetail"]);
    collect(lineObject?.["Description"]);
    collect(lineObject?.["DetailType"]);
    collect(asObject(salesItem?.["ItemRef"])?.["name"]);
    collect(asObject(expenseLine?.["AccountRef"])?.["name"]);
  }
  return out;
}

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function arrayField(object: JsonObject | null, key: string): unknown[] {
  const value = object?.[key];
  return Array.isArray(value) ? value : [];
}

function refValue(ref: unknown): string | undefined {
  const object = asObject(ref);
  const value = object?.["value"];
  return typeof value === "string" && value ? value : undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function numberField(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function dateField(value: unknown): Date | null {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function cursorDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

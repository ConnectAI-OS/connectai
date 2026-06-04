// structured_query tool body (agent-data-access Stage 1c). The count /
// aggregate / group / rank / time-bucket path over the connected company data.
//
// It wires the pure DSL->SQL compiler (compile-structured-query.ts) to a real
// GUC-scoped run: the model emits a typed SqSpec, the compiler turns it into
// PARAMETERIZED SQL over the curated read-only q_* views, and this body runs it
// inside a single transaction that sets the workspace GUC + the query together
// (the q_* views are fail-closed on `app.workspace_id`, so the GUC and the
// query MUST share the transaction).
//
// Scope is read from ctx.workspaceId (NEVER a model arg, SR-1). The spec is
// redacted to a sentinel before any ledger hash (a filter value can be owner
// text). On any compile failure the body returns a TYPED decline (never the
// compiler's raw error text, which could leak the offending model string).

import { ok } from "@connectai/result";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import {
  compileStructuredQuery,
  type SqSpec,
} from "./compile-structured-query.js";
import { structuredQuerySchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

/** A typed decline reason class the router can give texture (result-types.ts). */
const NO_GROUNDING = "no-grounding" as const;

// A STRICT ISO date / datetime pattern: YYYY-MM-DD, optionally with a time and
// zone. The compiler binds date bounds (timeRange / ordered date comparisons)
// as plain strings, but Postgres will not implicitly cast a TEXT parameter to a
// timestamp in `"occurredAt" >= $n` (operator resolution happens before the
// cast). So the runner converts a param that is unambiguously an ISO date into
// a Date, which the pg driver sends as a timestamp type. The pattern is strict
// enough that a short code filter value (e.g. "GMAIL") is never misread as a
// date; non-date strings, numbers, booleans, and arrays are bound unchanged.
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function bindParam(p: unknown): unknown {
  if (typeof p === "string" && ISO_DATE_RE.test(p)) {
    const d = new Date(p);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return p;
}

/** Coerce a pg value (incl. BigInt from count(*)) into a JSON/compose-safe primitive. */
function safeValue(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") {
    // Prefer a Number when it is exactly representable, else a string.
    return v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(v)
      : v.toString();
  }
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "string") {
    return v;
  }
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

/** Render one result row's SAFE columns (all q_* columns are safe) compactly. */
function renderRow(row: Record<string, unknown>): string {
  return Object.entries(row)
    .map(([k, v]) => `${k}=${String(safeValue(v))}`)
    .join(", ");
}

export const structuredQueryToolBody: ToolMetadata = defineTool({
  name: "structured_query",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Count, aggregate, group, rank, or time-bucket over the connected company data (how many, how often, who most). Returns numeric/grouped results with a freshness stamp.",
  inputSchema: structuredQuerySchema,
  audit: QUERY_AUDIT,
  persistence: {
    // Redact the whole spec to a sentinel before any ledger hash (a filter
    // value can be owner text). A fresh allow-listed object, no spread.
    input: () => ({ spec: "[REDACTED:structured-query]" }),
  },
  requiresApproval: false,
  execute: async (input, ctx) => {
    const client = getQueryPrisma();

    // 1. Compile (pure, parameterized, allowlisted). A compile failure is a
    //    TYPED decline; NEVER surface compiled.error (it can echo the model's
    //    offending string).
    const compiled = compileStructuredQuery(input as SqSpec);
    if ("error" in compiled) {
      const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);
      return ok({
        citations: [] as ToolCitation[],
        declined: true,
        reason: NO_GROUNDING,
        detail: "I could not turn that into a supported query.",
        freshness,
      });
    }

    // 2. Run GUC-scoped: the SET LOCAL + set_config GUC + the query MUST share
    //    one transaction (the q_* views are fail-closed on app.workspace_id).
    const rows = await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '3000ms'");
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.workspace_id', $1, true)",
        ctx.workspaceId,
      );
      return tx.$queryRawUnsafe<Record<string, unknown>[]>(
        compiled.sql,
        ...compiled.params.map(bindParam),
      );
    });

    const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);

    // 3. Empty result -> typed decline.
    if (rows.length === 0) {
      return ok({
        citations: [] as ToolCitation[],
        declined: true,
        reason: NO_GROUNDING,
        detail: "No matching data in your connected sources.",
        freshness,
      });
    }

    const spec = input as SqSpec;
    const isBareAggregate =
      spec.aggregate != null &&
      (!spec.groupBy || spec.groupBy.length === 0) &&
      !spec.timeBucket;

    let citations: ToolCitation[];
    if (isBareAggregate) {
      // Exactly one row, one aggregate column aliased "agg". One citation.
      const row = rows[0] ?? {};
      const aggValue = safeValue((row as Record<string, unknown>)["agg"]);
      const label = `${spec.source} ${spec.aggregate!.fn}`;
      citations = [
        {
          id: "sq_agg",
          statement: `${label}: ${String(aggValue)}`,
          breadcrumb: null,
        },
      ];
    } else {
      // Grouped / rows: one citation per row, capped to the requested limit.
      const cap = spec.limit ?? 100;
      citations = rows.slice(0, cap).map((row, i) => ({
        id: `sq_row_${i}`,
        statement: renderRow(row as Record<string, unknown>),
        breadcrumb: null,
      }));
    }

    // Return a compact, BigInt-safe rendering of the rows alongside citations.
    const compactRows = rows.map((row) => {
      const out: Record<string, string | number | boolean | null> = {};
      for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
        out[k] = safeValue(v);
      }
      return out;
    });

    return ok({ rows: compactRows, citations, freshness });
  },
});

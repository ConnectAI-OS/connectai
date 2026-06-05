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
import { getQueryPrisma, getReadOnlyQueryPrisma } from "./runtime-deps.js";
import {
  compileStructuredQuery,
  type SqSpec,
  type SqOp,
  type SqFilter,
} from "./compile-structured-query.js";
import { structuredQuerySchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

/** A typed decline reason class the router can give texture (result-types.ts). */
const NO_GROUNDING = "no-grounding" as const;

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

// A bare aggregate or grouped count is meaningless to the compose model without the
// QUERY CONTEXT: "[sq_agg] episodes count: 12" reads as cryptic and a local model
// abstains or hedges. Folding the filters + timeRange into the citation statement
// ("count of episodes where provider = GMAIL, occurredAt on or after 2026-01-01: 12")
// lets the model map a precomputed result to the owner's question (provider=GMAIL ->
// emails) and answer consistently. It stays SOURCE-AGNOSTIC (no hardcoded email/sender
// vocabulary) and PII-SAFE: every value is an allowlisted q_* column (providers, kinds,
// enums, confidences, opaque participant handles, dates), never a name/address/body.
// OP_TEXT is the HUMAN-READABLE op map for citation text. It is deliberately distinct
// from the compiler's SCALAR_OP_SQL (compile-structured-query.ts), which maps ops to SQL
// operators (e.g. neq -> "<>"): this one is reader-facing prose, that one is SQL. The key
// domains also differ: OP_TEXT is Record<SqOp, string> (covers every op, incl. `in`),
// while SCALAR_OP_SQL is Record<Exclude<SqOp, "in">, string> because the compiler handles
// `in` on a separate ANY(...) path. A new SCALAR op is therefore a compile error in BOTH
// maps; a new non-scalar (in-like) op needs wiring in the compiler's special path and here.
const OP_TEXT: Record<SqOp, string> = {
  eq: "=",
  neq: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  in: "in",
};

// The render helpers below require an aggregate; this alias puts that precondition in the
// TYPE (no non-null assertion), so an aggregate-less spec is a compile error at every call
// site rather than a runtime throw in the citation path (which is outside the SQL try/catch).
type AggregateSpec = SqSpec & { aggregate: NonNullable<SqSpec["aggregate"]> };

/** Type-guard: narrows a spec to AggregateSpec so the render helpers need no assertion. */
function isAggregateSpec(spec: SqSpec): spec is AggregateSpec {
  return spec.aggregate != null;
}

function describeFilter(f: SqFilter): string {
  const v = Array.isArray(f.value) ? `(${f.value.join(", ")})` : String(f.value);
  return `${f.field} ${OP_TEXT[f.op]} ${v}`;
}

/** The WHERE context (filters + timeRange) as a readable, leading-space clause, or "". */
function describeContext(spec: SqSpec): string {
  const parts: string[] = [];
  for (const f of spec.filters ?? []) parts.push(describeFilter(f));
  if (spec.timeRange?.from) {
    parts.push(`${spec.timeRange.field} on or after ${spec.timeRange.from}`);
  }
  if (spec.timeRange?.to) {
    parts.push(`${spec.timeRange.field} on or before ${spec.timeRange.to}`);
  }
  return parts.length > 0 ? ` where ${parts.join(", ")}` : "";
}

/** "count of episodes" / "sum of messageCount over episodes" / "count of distinct ...". */
function aggregateHead(spec: AggregateSpec): string {
  const a = spec.aggregate;
  const distinct = a.distinct ? "distinct " : "";
  return a.field
    ? `${a.fn} of ${distinct}${a.field} over ${spec.source}`
    : `${a.fn} of ${distinct}${spec.source}`;
}

/**
 * A bare aggregate's citation statement: the aggregate head + WHERE context + value,
 * e.g. "count of episodes where provider = GMAIL, occurredAt on or after 2026-01-01: 12".
 * Module-private; exposed for tests via __renderAggregateStatement_FOR_TESTS below.
 */
function renderAggregateStatement(spec: AggregateSpec, aggValue: unknown): string {
  return `${aggregateHead(spec)}${describeContext(spec)}: ${String(safeValue(aggValue))}`;
}

/**
 * A grouped or time-bucketed row's citation statement: the groupBy values AND the time
 * bucket (when present) + the aggregate, with the shared WHERE context, e.g.
 * "participants where role = ORIGINATOR, grouped by participantHandle = abc: count 6" or
 * "episodes where provider = GMAIL, in month 2026-03-01: count 4". The bucket label is
 * load-bearing: without it every time-bucket row would render as indistinguishable text.
 * Module-private; exposed for tests via __renderGroupedRow_FOR_TESTS below.
 */
function renderGroupedRow(spec: AggregateSpec, row: Record<string, unknown>): string {
  const segments: string[] = [];
  const groupParts = (spec.groupBy ?? []).map(
    (g) => `${g} = ${String(safeValue(row[g]))}`,
  );
  if (groupParts.length > 0) segments.push(`grouped by ${groupParts.join(", ")}`);
  if (spec.timeBucket && row["bucket"] !== undefined) {
    segments.push(`in ${spec.timeBucket.unit} ${String(safeValue(row["bucket"]))}`);
  }
  const aggVal = String(safeValue(row["agg"]));
  const tail = segments.length > 0 ? `, ${segments.join(", ")}` : "";
  return `${spec.source}${describeContext(spec)}${tail}: ${spec.aggregate.fn} ${aggVal}`;
}

/**
 * The participant-handle ranking's citation statement, rendered LABEL-FIRST. The label is a
 * REPRESENTATIVE value per group (looked up separately), never a group dimension: grouping by
 * label would split a person whose name renders differently across emails, so we group by the
 * opaque handle and render the representative label here. When a label exists the statement reads
 * "<label>: <count>" (e.g. "Jane Doe: 6", or a bare email when that is the only label); with NO
 * label it falls back to a SHORT handle form "<first 8 chars>...: <count>". The aggregate fn is
 * dropped from the prose here because a person-ranking row reads naturally as "name: count"; the
 * cited id (sq_row_N) is kept UNCHANGED by the caller so the router faithfulness gate still holds.
 * Module-private; exposed for tests via __renderRankedParticipantRow_FOR_TESTS below.
 *
 * TODO(identity-labels): bulk-sender suppression is a separate decision
 */
function renderRankedParticipantRow(
  row: Record<string, unknown>,
  label: string | null,
): string {
  const count = String(safeValue(row["agg"]));
  if (label != null && label.trim().length > 0) return `${label}: ${count}`;
  const handle = String(safeValue(row["participantHandle"]));
  const shortHandle = handle.length > 8 ? `${handle.slice(0, 8)}...` : handle;
  return `${shortHandle}: ${count}`;
}

// Test-only handles (the router uses the same __NAME_FOR_TESTS idiom). These are the only
// consumers outside this module; the tool body calls the functions internally.
export const __renderAggregateStatement_FOR_TESTS = renderAggregateStatement;
export const __renderGroupedRow_FOR_TESTS = renderGroupedRow;
export const __renderRankedParticipantRow_FOR_TESTS = renderRankedParticipantRow;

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
    // The GUC-scoped query runs on the READ-ONLY client (the least-privilege
    // connectai_query role when QUERY_DATABASE_URL is set, else the default
    // client). This is the defense-in-depth path: base-table RLS + SELECT-only
    // bind the actual query. loadFreshness is a benign metadata read and stays
    // on the default client.
    const client = getQueryPrisma();
    const readClient = getReadOnlyQueryPrisma();

    // Load freshness up front so EVERY return path (compile decline, run-time
    // failure decline, empty result, success) carries a freshness stamp. This
    // runs OUTSIDE the query transaction.
    const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);

    // 1. Compile (pure, parameterized, allowlisted). A compile failure is a
    //    TYPED decline; NEVER surface compiled.error (it can echo the model's
    //    offending string).
    const compiled = compileStructuredQuery(input as SqSpec);
    if ("error" in compiled) {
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
    //    The compiled params are bound DIRECTLY (date columns carry an in-SQL
    //    `::timestamptz` cast, so no runner-side date coercion is needed).
    //    Defense in depth: ANY thrown error here (an unexpected DB failure) is
    //    caught and turned into the SAME generic typed decline, so a raw PG
    //    error string (e.g. "operator does not exist: ...") can NEVER reach
    //    compose. The runner fails closed, leak-free.
    let rows: Record<string, unknown>[];
    try {
      rows = await readClient.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '3000ms'");
        await tx.$executeRawUnsafe(
          "SELECT set_config('app.workspace_id', $1, true)",
          ctx.workspaceId,
        );
        return tx.$queryRawUnsafe<Record<string, unknown>[]>(
          compiled.sql,
          ...compiled.params,
        );
      });
    } catch {
      return ok({
        citations: [] as ToolCitation[],
        declined: true,
        reason: NO_GROUNDING,
        detail: "I could not run that query.",
        freshness,
      });
    }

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
    if (isBareAggregate && isAggregateSpec(spec)) {
      // Exactly one row, one aggregate column aliased "agg". One citation, with the
      // query context folded in so the compose model can map it to the question.
      const row = rows[0] ?? {};
      const aggValue = (row as Record<string, unknown>)["agg"];
      citations = [
        {
          id: "sq_agg",
          statement: renderAggregateStatement(spec, aggValue),
          breadcrumb: null,
        },
      ];
    } else {
      // Grouped / rows: one citation per row, capped to the requested limit. Grouped
      // aggregates (groupBy / timeBucket) get the context-rich rendering; a plain row
      // SELECT (no aggregate) falls back to the compact column dump.
      const cap = spec.limit ?? 100;
      const cappedRows = rows.slice(0, cap);

      // A person-ranking ("who emails me most") groups participants by the OPAQUE
      // participantHandle. Rendering the raw handle is unusable to the owner, so when the
      // grouping is by participantHandle we look up a REPRESENTATIVE label per result handle
      // (over the GUC-scoped q_participants view) and render label-first. The label is NOT a
      // group dimension (grouping by label would split one person whose name renders
      // differently across emails); it stays a per-group representative value.
      const isParticipantHandleRanking =
        spec.source === "participants" &&
        Array.isArray(spec.groupBy) &&
        spec.groupBy.includes("participantHandle") &&
        isAggregateSpec(spec);

      let labelByHandle: Map<string, string> | null = null;
      if (isParticipantHandleRanking) {
        const handles = cappedRows
          .map((r) => safeValue((r as Record<string, unknown>)["participantHandle"]))
          .filter((h): h is string => typeof h === "string");
        if (handles.length > 0) {
          // Representative-label SQL: coalesce(max(label) FILTER (WHERE label NOT LIKE '%@%'),
          // max(label)) PREFERS a real name (no '@') over a bare-email label, falling back to
          // the email. Bind the result handles as $1. Runs inside the SAME GUC-scoped
          // transaction pattern as the ranking (the q_* views are fail-closed on the GUC).
          try {
            const labelRows = await readClient.$transaction(async (tx) => {
              await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '3000ms'");
              await tx.$executeRawUnsafe(
                "SELECT set_config('app.workspace_id', $1, true)",
                ctx.workspaceId,
              );
              return tx.$queryRawUnsafe<{ participantHandle: string; label: string | null }[]>(
                `SELECT "participantHandle", coalesce(max("label") FILTER (WHERE "label" NOT LIKE '%@%'), max("label")) AS label FROM q_participants WHERE "participantHandle" = ANY($1) GROUP BY "participantHandle"`,
                handles,
              );
            });
            labelByHandle = new Map(
              labelRows
                .filter((r) => r.label != null)
                .map((r) => [r.participantHandle, r.label as string]),
            );
          } catch {
            // A label-lookup failure must NOT fail the ranking: fall back to the handle render.
            labelByHandle = null;
          }
        }
      }

      citations = cappedRows.map((row, i) => {
        const r = row as Record<string, unknown>;
        let statement: string;
        if (isParticipantHandleRanking) {
          const handle = safeValue(r["participantHandle"]);
          const label =
            labelByHandle && typeof handle === "string"
              ? labelByHandle.get(handle) ?? null
              : null;
          statement = renderRankedParticipantRow(r, label);
        } else if (isAggregateSpec(spec)) {
          statement = renderGroupedRow(spec, r);
        } else {
          statement = renderRow(r);
        }
        // The cited id is kept UNCHANGED (sq_row_N) so the router faithfulness gate holds.
        return { id: `sq_row_${i}`, statement, breadcrumb: null };
      });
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

// The structured_query DSL -> SQL compiler (allowlisted, parameterized).
//
// SECURITY CONTRACT (the whole point of this module):
//
// The agent emits a typed `SqSpec`. The server compiles it to PARAMETERIZED SQL
// over the curated read-only q_* views (which exclude every forbidden column per
// .claude/rules/database.md and are workspace-fail-closed via a GUC at run time).
// This file is the pure compiler ONLY: no DB, no tool registration.
//
// Two invariants make SQL injection and forbidden-column access STRUCTURALLY
// impossible here:
//
//   1. IDENTIFIERS (view names, column names) are emitted ONLY by quoting a
//      hardcoded allowlist CONSTANT. A model-supplied string is used only to
//      LOOK UP the matching allowlisted constant; the string that reaches the
//      SQL is always the constant we already trusted, never the model's bytes.
//      A miss is a typed { error }, never a fallthrough.
//   2. VALUES are ALWAYS bound params ($n). The one exception, LIMIT (which many
//      drivers will not parameterize), is a clamped, Number.isInteger-guarded
//      literal, so no arbitrary string can reach it either.
//
// On any validation failure the compiler RETURNS a typed { error } object
// (never throws, never leaks the offending string into a half-built SQL).

// ---------------------------------------------------------------------------
// Spec type (input to the compiler).
// ---------------------------------------------------------------------------

export type SqOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in";

export type SqSource =
  | "episodes"
  | "participants"
  | "facts"
  | "entities"
  | "entity_edges"
  | "summaries"
  | "insights"
  | "policies";

export interface SqFilter {
  field: string;
  op: SqOp;
  value: string | number | boolean | (string | number)[];
}

export interface SqSpec {
  source: SqSource;
  filters?: SqFilter[];
  timeRange?: { field: string; from?: string; to?: string };
  groupBy?: string[];
  aggregate?: { fn: "count" | "sum" | "avg" | "min" | "max"; field?: string };
  timeBucket?: { field: string; unit: "day" | "week" | "month" | "year" };
  orderBy?: { key: string; dir: "asc" | "desc" }[];
  limit?: number;
}

export interface CompiledQuery {
  sql: string;
  params: unknown[];
}

export interface CompileError {
  error: string;
}

// ---------------------------------------------------------------------------
// Allowlists. These are the ONLY trusted identifier strings. Everything emitted
// into SQL as an identifier is a value FROM these constants, never the model's.
// ---------------------------------------------------------------------------

const SOURCE_VIEW: Readonly<Record<SqSource, string>> = {
  episodes: "q_episodes",
  participants: "q_participants",
  facts: "q_facts",
  entities: "q_entities",
  entity_edges: "q_entity_edges",
  summaries: "q_summaries",
  insights: "q_insights",
  policies: "q_policies",
};

// Ordered column lists per source (order is the projection order for the
// non-aggregate SELECT). These map exactly to the q_* view columns.
const COLUMNS: Readonly<Record<SqSource, readonly string[]>> = {
  episodes: [
    "workspaceId",
    "id",
    "provider",
    "kind",
    "occurredAt",
    "coverageState",
    "lastMessageDirection",
    "messageCount",
    "createdAt",
  ],
  participants: [
    "workspaceId",
    "id",
    "episodeId",
    "participantHandle",
    "participantEntityId",
    "role",
    "isOwnerSide",
    "rawRoleTag",
    "provider",
    "occurredAt",
    "createdAt",
  ],
  facts: [
    "workspaceId",
    "id",
    "factKey",
    "kind",
    "statement",
    "confidence",
    "validFrom",
    "validTo",
    "ingestedAt",
    "expiredAt",
    "status",
    "derivedEntityId",
    "episodeId",
  ],
  entities: ["workspaceId", "id", "entityKey", "kind", "status", "createdAt"],
  entity_edges: [
    "workspaceId",
    "id",
    "fromEntityId",
    "toEntityId",
    "kind",
    "createdAt",
  ],
  summaries: [
    "workspaceId",
    "id",
    "granularity",
    "episodeId",
    "derivedEntityId",
    "summaryText",
    "createdAt",
  ],
  insights: [
    "workspaceId",
    "id",
    "observation",
    "rationale",
    "confidence",
    "insightType",
    "relatedEntityId",
    "dismissedAt",
    "createdAt",
  ],
  policies: [
    "workspaceId",
    "id",
    "procedureKey",
    "title",
    "statement",
    "isCurrent",
    "status",
    "validFrom",
    "validTo",
    "createdAt",
  ],
};

// Numeric columns that may be the target of sum/avg/min/max, keyed "source.col".
const NUMERIC_COLUMNS: ReadonlySet<string> = new Set([
  "episodes.messageCount",
  "facts.confidence",
  "insights.confidence",
]);

// Columns that may serve as a timeRange / timeBucket field, intersected per
// source with that source's COLUMNS below.
const DATE_COLUMN_NAMES: ReadonlySet<string> = new Set([
  "occurredAt",
  "createdAt",
  "validFrom",
  "validTo",
  "ingestedAt",
  "expiredAt",
  "dismissedAt",
]);

// Closed enums (any value outside these is rejected before it can be emitted).
const AGG_FNS: ReadonlySet<string> = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
]);
const BUCKET_UNITS: ReadonlySet<string> = new Set([
  "day",
  "week",
  "month",
  "year",
]);

// op -> SQL operator. `in` is handled separately (= ANY($n)).
const SCALAR_OP_SQL: Readonly<Record<Exclude<SqOp, "in">, string>> = {
  eq: "=",
  neq: "<>",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
};

const ORDERED_OPS: ReadonlySet<SqOp> = new Set(["gt", "gte", "lt", "lte"]);

const AGG_ALIAS = "agg";

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

function err(message: string): CompileError {
  return { error: message };
}

/**
 * Resolve a model-supplied column name to the TRUSTED allowlisted constant for
 * `source`. Returns the constant string (which is what callers must emit) or
 * undefined on a miss. The returned value is a member of COLUMNS[source], so it
 * is one of our own literals, never the model's bytes (even though they are
 * byte-equal on a hit, we deliberately return OUR copy).
 */
function resolveColumn(source: SqSource, name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  return COLUMNS[source].find((c) => c === name);
}

/** Quote an already-trusted identifier for SQL. */
function quoteIdent(trusted: string): string {
  return `"${trusted}"`;
}

function isIsoDateString(value: unknown): boolean {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

/**
 * True when `col` (an already-resolved, allowlisted column for `source`) is a
 * DATE column. Postgres will not implicitly cast a TEXT bind param to a
 * timestamp in `"occurredAt" >= $n`, so date-column comparisons MUST emit an
 * explicit `$n::timestamptz` cast. Non-date columns stay `$n` (text = text), so
 * a date-shaped string filter on a TEXT column never triggers a
 * `operator does not exist: text = timestamptz` throw.
 */
function isDateColumn(source: SqSource, col: string): boolean {
  return DATE_COLUMN_NAMES.has(col) && COLUMNS[source].includes(col);
}

/**
 * Build the bound-placeholder text for a comparison. For a DATE column it is
 * `$n::timestamptz` (so a date-shaped string binds as a timestamp); otherwise a
 * bare `$n`. The cast lives in SQL only; the param is pushed unchanged.
 */
function placeholder(source: SqSource, col: string, n: number): string {
  return isDateColumn(source, col) ? `$${n}::timestamptz` : `$${n}`;
}

// ---------------------------------------------------------------------------
// Compiler.
// ---------------------------------------------------------------------------

export function compileStructuredQuery(
  spec: SqSpec,
): CompiledQuery | CompileError {
  // --- source -> view (the ONLY place a view name is chosen) -------------
  if (
    !spec ||
    typeof spec !== "object" ||
    !Object.prototype.hasOwnProperty.call(SOURCE_VIEW, spec.source)
  ) {
    return err(`unknown source: not in the allowlist`);
  }
  const source = spec.source;
  const view = SOURCE_VIEW[source];

  const params: unknown[] = [];

  // --- aggregate -------------------------------------------------------
  const hasAggregate = spec.aggregate != null;
  let aggExpr: string | undefined;
  if (hasAggregate) {
    const agg = spec.aggregate!;
    if (!AGG_FNS.has(agg.fn)) {
      return err(`unknown aggregate fn`);
    }
    if (agg.fn === "count") {
      aggExpr = `count(*) as "${AGG_ALIAS}"`;
    } else {
      // sum/avg/min/max require a NUMERIC allowlisted column.
      const col = resolveColumn(source, agg.field);
      if (col === undefined) {
        return err(`aggregate field not in the allowlist for this source`);
      }
      if (!NUMERIC_COLUMNS.has(`${source}.${col}`)) {
        return err(`aggregate field is not a numeric column`);
      }
      aggExpr = `${agg.fn}(${quoteIdent(col)}) as "${AGG_ALIAS}"`;
    }
  }

  // --- groupBy ---------------------------------------------------------
  const groupByCols: string[] = [];
  if (spec.groupBy && spec.groupBy.length > 0) {
    for (const g of spec.groupBy) {
      const col = resolveColumn(source, g);
      if (col === undefined) {
        return err(`groupBy field not in the allowlist for this source`);
      }
      groupByCols.push(col);
    }
  }

  // --- timeBucket ------------------------------------------------------
  let bucketExpr: string | undefined;
  if (spec.timeBucket) {
    const tb = spec.timeBucket;
    if (!BUCKET_UNITS.has(tb.unit)) {
      return err(`unknown timeBucket unit`);
    }
    const col = resolveColumn(source, tb.field);
    if (col === undefined) {
      return err(`timeBucket field not in the allowlist for this source`);
    }
    if (!DATE_COLUMN_NAMES.has(col)) {
      return err(`timeBucket field is not a date column`);
    }
    // unit comes from the closed BUCKET_UNITS set, col from the allowlist.
    bucketExpr = `date_trunc('${tb.unit}', ${quoteIdent(col)}) as bucket`;
  }

  // group/bucket require an aggregate (a bare GROUP BY makes no sense here).
  if ((groupByCols.length > 0 || bucketExpr) && !hasAggregate) {
    return err(`groupBy / timeBucket requires an aggregate`);
  }

  // --- SELECT ----------------------------------------------------------
  let selectClause: string;
  let groupByClause = "";
  if (hasAggregate) {
    const selectParts: string[] = [];
    const groupParts: string[] = [];
    for (const col of groupByCols) {
      selectParts.push(quoteIdent(col));
      groupParts.push(quoteIdent(col));
    }
    if (bucketExpr) {
      selectParts.push(bucketExpr);
      groupParts.push("bucket");
    }
    selectParts.push(aggExpr!);
    selectClause = selectParts.join(", ");
    // GROUP BY must include every non-aggregate selected column.
    if (groupParts.length > 0) {
      groupByClause = ` GROUP BY ${groupParts.join(", ")}`;
    }
  } else {
    // No aggregate: project the full allowlisted column list (never *).
    selectClause = COLUMNS[source].map(quoteIdent).join(", ");
  }

  // --- WHERE: filters --------------------------------------------------
  const whereParts: string[] = [];
  if (spec.filters && spec.filters.length > 0) {
    for (const f of spec.filters) {
      const col = resolveColumn(source, f.field);
      if (col === undefined) {
        return err(`filter field not in the allowlist for this source`);
      }
      if (f.op === "in") {
        // Require a NON-EMPTY array of scalars. An empty array or a malformed
        // element (object, nested array, boolean, null) would otherwise reach
        // the pg driver and throw at bind time; reject it as a typed error.
        if (!Array.isArray(f.value) || f.value.length === 0) {
          return err(`'in' filter value must be a non-empty array`);
        }
        if (
          !f.value.every(
            (el) => typeof el === "string" || typeof el === "number",
          )
        ) {
          return err(`'in' filter elements must be strings or numbers`);
        }
        params.push(f.value);
        // A DATE column needs the array bound as timestamptz[] (else Postgres
        // gets a text[] param and throws `operator does not exist: timestamptz
        // = text`). Non-date columns stay `= ANY($n)` (text[] = text). The cast
        // lives in SQL only; the string-array param is pushed unchanged, exactly
        // like the scalar path's `placeholder` cast.
        const arrayPlaceholder = isDateColumn(source, col)
          ? `$${params.length}::timestamptz[]`
          : `$${params.length}`;
        whereParts.push(`${quoteIdent(col)} = ANY(${arrayPlaceholder})`);
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(SCALAR_OP_SQL, f.op)) {
        return err(`unknown filter op`);
      }
      // Type sanity: ordered comparisons need a number or ISO-date string;
      // eq/neq need a scalar (string | number | boolean), never an array.
      if (ORDERED_OPS.has(f.op)) {
        if (typeof f.value !== "number" && !isIsoDateString(f.value)) {
          return err(`${f.op} filter requires a number or ISO-date value`);
        }
      } else {
        // eq / neq
        if (
          Array.isArray(f.value) ||
          (typeof f.value !== "string" &&
            typeof f.value !== "number" &&
            typeof f.value !== "boolean")
        ) {
          return err(`${f.op} filter requires a scalar value`);
        }
      }
      params.push(f.value);
      whereParts.push(
        `${quoteIdent(col)} ${SCALAR_OP_SQL[f.op]} ${placeholder(source, col, params.length)}`,
      );
    }
  }

  // --- WHERE: timeRange ------------------------------------------------
  if (spec.timeRange) {
    const tr = spec.timeRange;
    const col = resolveColumn(source, tr.field);
    if (col === undefined) {
      return err(`timeRange field not in the allowlist for this source`);
    }
    if (!DATE_COLUMN_NAMES.has(col)) {
      return err(`timeRange field is not a date column`);
    }
    if (tr.from === undefined && tr.to === undefined) {
      return err(`timeRange requires at least one of from / to`);
    }
    if (tr.from !== undefined) {
      if (!isIsoDateString(tr.from)) {
        return err(`timeRange.from must be an ISO-date value`);
      }
      params.push(tr.from);
      whereParts.push(
        `${quoteIdent(col)} >= ${placeholder(source, col, params.length)}`,
      );
    }
    if (tr.to !== undefined) {
      if (!isIsoDateString(tr.to)) {
        return err(`timeRange.to must be an ISO-date value`);
      }
      params.push(tr.to);
      whereParts.push(
        `${quoteIdent(col)} <= ${placeholder(source, col, params.length)}`,
      );
    }
  }

  const whereClause =
    whereParts.length > 0 ? ` WHERE ${whereParts.join(" AND ")}` : "";

  // --- ORDER BY --------------------------------------------------------
  let orderClause = "";
  if (spec.orderBy && spec.orderBy.length > 0) {
    const orderParts: string[] = [];
    for (const o of spec.orderBy) {
      const dir = o.dir === "asc" ? "ASC" : o.dir === "desc" ? "DESC" : undefined;
      if (dir === undefined) {
        return err(`orderBy dir must be 'asc' or 'desc'`);
      }
      let key: string;
      if (hasAggregate) {
        // Under GROUP BY, an ORDER BY key is valid ONLY if it is the aggregate
        // alias, a grouped column, or the time bucket. Any other allowlisted
        // column would be a non-grouped, non-aggregated reference that Postgres
        // rejects, so reject it here with a typed error (never half-built SQL).
        if (o.key === AGG_ALIAS) {
          key = `"${AGG_ALIAS}"`;
        } else if (bucketExpr && o.key === "bucket") {
          key = "bucket";
        } else {
          const col = resolveColumn(source, o.key);
          if (col === undefined || !groupByCols.includes(col)) {
            return err(
              `orderBy key must be the aggregate, a groupBy column, or the bucket`,
            );
          }
          key = quoteIdent(col);
        }
      } else {
        const col = resolveColumn(source, o.key);
        if (col === undefined) {
          return err(`orderBy key not in the allowlist for this source`);
        }
        key = quoteIdent(col);
      }
      orderParts.push(`${key} ${dir}`);
    }
    orderClause = ` ORDER BY ${orderParts.join(", ")}`;
  }

  // --- LIMIT (clamped literal, not a param) ----------------------------
  const requested = spec.limit ?? 100;
  if (!Number.isInteger(requested)) {
    return err(`limit must be an integer`);
  }
  if (requested < 0) {
    return err(`limit must be non-negative`);
  }
  const limit = Math.min(requested, 500);
  const limitClause = ` LIMIT ${limit}`;

  const sql = `SELECT ${selectClause} FROM ${view}${whereClause}${groupByClause}${orderClause}${limitClause}`;

  return { sql, params };
}

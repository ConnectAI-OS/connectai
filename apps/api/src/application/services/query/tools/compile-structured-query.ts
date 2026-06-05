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

// Pre-modeled cross-source join relationships. The model NAMES the relationship
// (an SqJoinKey); the compiler picks the right view + join columns from the
// JOINS constant. The model NEVER supplies a view, a column, or a join key text
// that reaches SQL: only a lookup into this hardcoded allowlist.
export type SqJoinKey =
  | "participants_also_in"
  | "participant_episode"
  | "fact_entity";

export interface SqJoin {
  on: SqJoinKey;
  filters?: SqFilter[];
}

export interface SqSpec {
  source: SqSource;
  filters?: SqFilter[];
  timeRange?: { field: string; from?: string; to?: string };
  groupBy?: string[];
  aggregate?: {
    fn: "count" | "sum" | "avg" | "min" | "max";
    field?: string;
    // `distinct` is valid ONLY with fn=count AND a `field`: it emits
    // count(DISTINCT <field>). Any other combination is a typed error.
    distinct?: boolean;
  };
  timeBucket?: { field: string; unit: "day" | "week" | "month" | "year" };
  orderBy?: { key: string; dir: "asc" | "desc" }[];
  limit?: number;
  // An optional pre-modeled cross-source join. When present, the source view is
  // aliased `l`, the right view `r`, every left identifier is qualified `l.` and
  // the right-filter identifiers `r.`. When absent the emission is unqualified
  // (byte-identical to the single-source path).
  join?: SqJoin;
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

// Exported for the structural JOINS-invariant unit test (so a future JOINS edit
// referencing a renamed / typo'd / forbidden column fails CI). These are our own
// trusted literals; exporting them does not widen the security surface.
export const SOURCE_VIEW: Readonly<Record<SqSource, string>> = {
  episodes: "q_episodes",
  participants: "q_participants",
  facts: "q_facts",
  entities: "q_entities",
  entity_edges: "q_entity_edges",
  summaries: "q_summaries",
  insights: "q_insights",
  policies: "q_policies",
};

// Pre-modeled cross-source joins (the ONLY join shapes the compiler can emit).
// Each entry names left + right SOURCES (resolved to q_* views via SOURCE_VIEW)
// and the join columns. leftCol/rightCol are emitted ONLY from this constant,
// never from model text. Both sides are GUC-fail-closed + RLS-covered views, so
// any join here is workspace-scoped by construction (ED-18). The leftCol /
// rightCol must each be members of COLUMNS[left] / COLUMNS[right] respectively
// (mechanically asserted by the "structural JOINS invariant" unit test in
// __tests__/compile-structured-query.test.ts); they are our own literals
// regardless.
export const JOINS: Readonly<
  Record<
    SqJoinKey,
    { left: SqSource; right: SqSource; leftCol: string; rightCol: string }
  >
> = {
  // Same person across providers / roles (self-join on the opaque handle).
  participants_also_in: {
    left: "participants",
    right: "participants",
    leftCol: "participantHandle",
    rightCol: "participantHandle",
  },
  // A participant row to its owning episode.
  participant_episode: {
    left: "participants",
    right: "episodes",
    leftCol: "episodeId",
    rightCol: "id",
  },
  // A fact to the entity it is about.
  fact_entity: {
    left: "facts",
    right: "entities",
    leftCol: "derivedEntityId",
    rightCol: "id",
  },
};

// Ordered column lists per source (order is the projection order for the
// non-aggregate SELECT). These map exactly to the q_* view columns.
export const COLUMNS: Readonly<Record<SqSource, readonly string[]>> = {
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
    // The DENORMALIZED person-merge key + bulk flag (FOLLOWUP Phase 2): "who emails me most" GROUPS
    // BY personKey (merging a person's addresses) and FILTERS isBulk=false (excluding no-reply
    // senders). "label" stays OUT of COLUMNS (it is a per-group representative looked up separately,
    // never a group dimension).
    "personKey",
    "isBulk",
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

// Postgres ENUM columns, keyed "source.col" -> the Postgres enum TYPE NAME
// (the name Prisma creates for the model's enum, quoted "EpisodeKind" etc.).
// A bound $n param is text, and Postgres will NOT implicitly cast text to an
// enum in `"role" = $n`, so it throws `operator does not exist: <enum> = text`.
// Enum-column comparisons therefore MUST emit an explicit `$n::"<EnumType>"`
// cast (the analogue of the date `::timestamptz` cast). The TYPE NAME here is a
// hardcoded CONSTANT, never model text, so the security invariant holds: the
// only thing that reaches SQL as an identifier is one of our own literals.
//
// NOTE: insights.insightType and entity_edges.kind are String/text (NOT enums),
// so they are deliberately absent here and stay bare `$n`.
const ENUM_COLUMNS: Readonly<Record<string, string>> = {
  "participants.role": "EpisodeParticipantRole",
  "episodes.kind": "EpisodeKind",
  "episodes.coverageState": "CoverageState",
  "episodes.lastMessageDirection": "EpisodeDirection",
  "facts.kind": "BrainFactKind",
  "facts.status": "BrainStatus",
  "entities.kind": "DerivedEntityKind",
  "entities.status": "BrainStatus",
  "summaries.granularity": "SummaryGranularity",
  "policies.status": "BrainStatus",
};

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

/** Quote an already-trusted identifier for SQL, optionally alias-qualified. */
function quoteIdent(trusted: string, qualifier = ""): string {
  return `${qualifier}"${trusted}"`;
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
 * The Postgres enum TYPE NAME for an (already-resolved, allowlisted) column, or
 * undefined when the column is not an enum. The returned type name is a CONSTANT
 * from ENUM_COLUMNS, never model text. A column is either a date col or an enum
 * col or neither (the maps are disjoint by construction).
 */
function enumTypeFor(source: SqSource, col: string): string | undefined {
  return ENUM_COLUMNS[`${source}.${col}`];
}

/**
 * Build the bound-placeholder text for a comparison. For a DATE column it is
 * `$n::timestamptz` (so a date-shaped string binds as a timestamp); for an ENUM
 * column it is `$n::"<EnumType>"` (so a text param binds as the enum, else
 * Postgres throws `operator does not exist: <enum> = text`); otherwise a bare
 * `$n`. The cast lives in SQL only; the param is pushed unchanged as a string.
 */
function placeholder(source: SqSource, col: string, n: number): string {
  if (isDateColumn(source, col)) return `$${n}::timestamptz`;
  const enumType = enumTypeFor(source, col);
  if (enumType !== undefined) return `$${n}::"${enumType}"`;
  return `$${n}`;
}

/**
 * Emit one filter list against `source`, qualifying every column with
 * `qualifier` (e.g. `l.` / `r.` under a join, "" single-source). Values are
 * ALWAYS pushed onto the shared `params` array and emitted as $n. Identifiers
 * come ONLY from the resolved allowlisted column. Returns the WHERE fragments or
 * a typed error (which the caller surfaces verbatim, with no half-built SQL).
 *
 * This is the single filter-emit path reused by the left source's `filters` and
 * the right source's `join.filters`, so the date-cast / in->ANY / type-guard /
 * allowlist rules are IDENTICAL on both sides.
 */
function emitFilters(
  filters: readonly SqFilter[],
  source: SqSource,
  qualifier: string,
  params: unknown[],
): { parts: string[] } | CompileError {
  const parts: string[] = [];
  for (const f of filters) {
    const col = resolveColumn(source, f.field);
    if (col === undefined) {
      return err(`filter field not in the allowlist for this source`);
    }
    const ident = quoteIdent(col, qualifier);
    if (f.op === "in") {
      if (!Array.isArray(f.value) || f.value.length === 0) {
        return err(`'in' filter value must be a non-empty array`);
      }
      if (
        !f.value.every((el) => typeof el === "string" || typeof el === "number")
      ) {
        return err(`'in' filter elements must be strings or numbers`);
      }
      params.push(f.value);
      const enumType = enumTypeFor(source, col);
      const arrayPlaceholder = isDateColumn(source, col)
        ? `$${params.length}::timestamptz[]`
        : enumType !== undefined
          ? `$${params.length}::"${enumType}"[]`
          : `$${params.length}`;
      parts.push(`${ident} = ANY(${arrayPlaceholder})`);
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(SCALAR_OP_SQL, f.op)) {
      return err(`unknown filter op`);
    }
    if (ORDERED_OPS.has(f.op)) {
      if (typeof f.value !== "number" && !isIsoDateString(f.value)) {
        return err(`${f.op} filter requires a number or ISO-date value`);
      }
    } else {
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
    parts.push(
      `${ident} ${SCALAR_OP_SQL[f.op]} ${placeholder(source, col, params.length)}`,
    );
  }
  return { parts };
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

  // --- join (pre-modeled, allowlisted) ---------------------------------
  // Resolve the join FIRST so the column qualifier (`l.` left / `r.` right) is
  // known before any identifier is emitted. With no join, qualifiers are "" and
  // the emission is byte-identical to the single-source path.
  let joinModel:
    | { left: SqSource; right: SqSource; leftCol: string; rightCol: string }
    | undefined;
  let leftQ = "";
  let rightQ = "";
  if (spec.join != null) {
    const onKey = spec.join.on;
    if (
      typeof onKey !== "string" ||
      !Object.prototype.hasOwnProperty.call(JOINS, onKey)
    ) {
      return err(`unknown join: not in the allowlist`);
    }
    const j = JOINS[onKey as SqJoinKey];
    // The relationship must be rooted at THIS source (left side), else the model
    // is trying to bolt an unrelated join onto the wrong base view.
    if (j.left !== source) {
      return err(`join is not valid for this source`);
    }
    joinModel = j;
    leftQ = "l.";
    rightQ = "r.";
  }

  // --- aggregate -------------------------------------------------------
  const hasAggregate = spec.aggregate != null;
  let aggExpr: string | undefined;
  if (hasAggregate) {
    const agg = spec.aggregate!;
    if (!AGG_FNS.has(agg.fn)) {
      return err(`unknown aggregate fn`);
    }
    if (agg.fn === "count") {
      if (agg.distinct === true) {
        // DISTINCT count needs an explicit LEFT-source allowlisted field; we
        // count distinct values of that column on the source view.
        const col = resolveColumn(source, agg.field);
        if (col === undefined) {
          return err(
            `distinct count requires an aggregate field in the allowlist for this source`,
          );
        }
        aggExpr = `count(DISTINCT ${quoteIdent(col, leftQ)}) as "${AGG_ALIAS}"`;
      } else {
        aggExpr = `count(*) as "${AGG_ALIAS}"`;
      }
    } else {
      // distinct is only valid with count.
      if (agg.distinct === true) {
        return err(`distinct is only valid with the count aggregate`);
      }
      // sum/avg/min/max require a NUMERIC allowlisted column.
      const col = resolveColumn(source, agg.field);
      if (col === undefined) {
        return err(`aggregate field not in the allowlist for this source`);
      }
      if (!NUMERIC_COLUMNS.has(`${source}.${col}`)) {
        return err(`aggregate field is not a numeric column`);
      }
      aggExpr = `${agg.fn}(${quoteIdent(col, leftQ)}) as "${AGG_ALIAS}"`;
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
    bucketExpr = `date_trunc('${tb.unit}', ${quoteIdent(col, leftQ)}) as bucket`;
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
      selectParts.push(quoteIdent(col, leftQ));
      groupParts.push(quoteIdent(col, leftQ));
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
    selectClause = COLUMNS[source].map((c) => quoteIdent(c, leftQ)).join(", ");
  }

  // --- WHERE: filters (LEFT source, qualified l. under a join) ---------
  const whereParts: string[] = [];
  if (spec.filters && spec.filters.length > 0) {
    const emitted = emitFilters(spec.filters, source, leftQ, params);
    if ("error" in emitted) return emitted;
    whereParts.push(...emitted.parts);
  }

  // --- WHERE: timeRange (LEFT source, qualified l. under a join) -------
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
        `${quoteIdent(col, leftQ)} >= ${placeholder(source, col, params.length)}`,
      );
    }
    if (tr.to !== undefined) {
      if (!isIsoDateString(tr.to)) {
        return err(`timeRange.to must be an ISO-date value`);
      }
      params.push(tr.to);
      whereParts.push(
        `${quoteIdent(col, leftQ)} <= ${placeholder(source, col, params.length)}`,
      );
    }
  }

  // --- WHERE: right-side join filters (RIGHT source, qualified r.) -----
  // The RIGHT side allows ONLY join.filters, resolved against the RIGHT source's
  // COLUMNS allowlist, qualified r., values bound $n (date-cast via isDateColumn
  // on the RIGHT source). Same single emit path as the left, so the rules match.
  if (joinModel && spec.join?.filters && spec.join.filters.length > 0) {
    const emitted = emitFilters(
      spec.join.filters,
      joinModel.right,
      rightQ,
      params,
    );
    if ("error" in emitted) return emitted;
    whereParts.push(...emitted.parts);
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
          key = quoteIdent(col, leftQ);
        }
      } else {
        const col = resolveColumn(source, o.key);
        if (col === undefined) {
          return err(`orderBy key not in the allowlist for this source`);
        }
        key = quoteIdent(col, leftQ);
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

  // --- FROM (single-source, or l/r aliased pre-modeled join) -----------
  // The join's view names + join columns come ONLY from the JOINS constant via
  // SOURCE_VIEW / quoteIdent: never from model text. Both sides are GUC-fail-
  // closed + RLS-covered, so the join is workspace-scoped by construction.
  let fromClause: string;
  if (joinModel) {
    const rightView = SOURCE_VIEW[joinModel.right];
    fromClause =
      `${view} l JOIN ${rightView} r ` +
      `ON ${quoteIdent(joinModel.leftCol, "l.")} = ${quoteIdent(joinModel.rightCol, "r.")}`;
  } else {
    fromClause = view;
  }

  const sql = `SELECT ${selectClause} FROM ${fromClause}${whereClause}${groupByClause}${orderClause}${limitClause}`;

  return { sql, params };
}
